"""Radar Viral: paste a video link, get short vertical viral clips.

Pipeline: yt-dlp download -> faster-whisper transcript (word timestamps)
-> Claude picks the most viral moments -> ffmpeg cuts 9:16 clips with
burned-in subtitles.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import uuid
from pathlib import Path

import anthropic
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE = Path(__file__).parent
WORK = BASE / "jobs"
WORK.mkdir(exist_ok=True)

MODEL = os.getenv("RADAR_MODEL", "claude-opus-5-5")
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "small")
MAX_VIDEO_MINUTES = int(os.getenv("MAX_VIDEO_MINUTES", "90"))

app = FastAPI(title="Radar Viral")
JOBS: dict[str, dict] = {}
_whisper = None
_whisper_lock = threading.Lock()


class ScanRequest(BaseModel):
    url: str
    clips: int = Field(5, ge=1, le=10)
    min_seconds: int = Field(20, ge=5, le=120)
    max_seconds: int = Field(60, ge=10, le=180)
    focus: str = Field("", max_length=500)
    subtitles: bool = True


def _update(job_id: str, **kw):
    JOBS[job_id].update(kw)


# ---------- 1. download ----------
def download(url: str, out_dir: Path) -> tuple[Path, str, float, list]:
    import yt_dlp

    opts = {
        "format": "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080]/b",
        "merge_output_format": "mp4",
        "outtmpl": str(out_dir / "source.%(ext)s"),
        "quiet": True,
        "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
        duration = float(info.get("duration") or 0)
        if duration and duration > MAX_VIDEO_MINUTES * 60:
            raise ValueError(f"El video dura más de {MAX_VIDEO_MINUTES} minutos.")
        ydl.download([url])
    files = list(out_dir.glob("source.*"))
    if not files:
        raise RuntimeError("No se pudo descargar el video.")
    return files[0], info.get("title") or "video", duration, info.get("heatmap") or []


# ---------- 2. transcribe ----------
def load_audio(video: Path, sr: int):
    """Decode audio with ffmpeg to mono float32 (avoids PyAV version clashes)."""
    import numpy as np

    raw = subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-i", str(video), "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768


def transcribe(video: Path) -> tuple[list[dict], list[dict], str]:
    global _whisper
    from faster_whisper import WhisperModel

    with _whisper_lock:
        if _whisper is None:
            _whisper = WhisperModel(WHISPER_MODEL, device="auto", compute_type="int8")
        segments, info = _whisper.transcribe(load_audio(video, 16000), word_timestamps=True, vad_filter=True)
        segs, words = [], []
        for s in segments:
            segs.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()})
            for w in s.words or []:
                words.append({"start": w.start, "end": w.end, "word": w.word})
    return segs, words, info.language


# ---------- 3. find viral moments with Claude ----------
MOMENT_SCHEMA = {
    "type": "object",
    "properties": {
        "clips": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "start": {"type": "number"},
                    "end": {"type": "number"},
                    "title": {"type": "string"},
                    "hook": {"type": "string"},
                    "viral_score": {"type": "integer"},
                    "why": {"type": "string"},
                    "caption": {"type": "string"},
                    "hashtags": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["start", "end", "title", "hook", "viral_score", "why", "caption", "hashtags"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["clips"],
    "additionalProperties": False,
}

SYSTEM = """You are a short-form video editor who finds the moments in long videos most likely to go viral on TikTok, Reels and YouTube Shorts.

A strong clip: opens with a hook in its first 3 seconds (a bold claim, question, surprise, conflict or emotional peak); stands alone without the rest of the video; has a clear payoff; starts and ends on sentence boundaries, never mid-word.

Use only timestamps that appear in the transcript. Clips must not overlap. viral_score is 0-100. Write title, hook, why and caption in the same language as the transcript; hashtags without the # sign."""


def find_moments(title: str, segs: list[dict], req: ScanRequest) -> list[dict]:
    transcript = "\n".join(f"[{s['start']:.1f}-{s['end']:.1f}] {s['text']}" for s in segs)
    focus = f"\nExtra instructions from the creator: {req.focus}" if req.focus.strip() else ""
    prompt = (
        f"Video title: {title}\n"
        f"Find the {req.clips} best clips, each between {req.min_seconds} and {req.max_seconds} seconds, "
        f"ordered from highest to lowest viral_score.{focus}\n\n<transcript>\n{transcript}\n</transcript>"
    )
    client = anthropic.Anthropic()
    with client.beta.messages.stream(
        model=MODEL,
        max_tokens=64000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        thinking={"type": "adaptive"},
        output_config={"effort": "high", "format": {"type": "json_schema", "schema": MOMENT_SCHEMA}},
        system=SYSTEM,
        messages=[{"role": "user", "content": prompt}],
    ) as stream:
        msg = stream.get_final_message()
    if msg.stop_reason == "refusal":
        raise RuntimeError("El modelo no pudo analizar este video.")
    text = "".join(b.text for b in msg.content if b.type == "text")
    clips = json.loads(text)["clips"]
    clips = snap_to_segments(clips, segs, req)
    return sorted(clips, key=lambda c: -c["viral_score"])[: req.clips]


def snap_to_segments(clips: list[dict], segs: list[dict], req: ScanRequest) -> list[dict]:
    """Align clip edges to real sentence boundaries and enforce duration limits."""
    if not segs:
        return clips
    starts = [s["start"] for s in segs]
    ends = [s["end"] for s in segs]
    out = []
    for c in clips:
        s = min(starts, key=lambda t: abs(t - c["start"]))
        e = min(ends, key=lambda t: abs(t - c["end"]))
        if e - s > req.max_seconds:
            e = s + req.max_seconds
        if e - s < 3:
            continue
        c["start"], c["end"] = round(max(0, s - 0.15), 2), round(e + 0.25, 2)
        out.append(c)
    return out


# ---------- 3b. free mode (no API key): heatmap + audio energy ----------
STOPWORDS = set("""que de la el en y a los las un una por con para no se lo es su al del como mas más pero sus le ya o este esta si porque muy sin sobre también me hay donde quien desde todo nos durante uno les ni contra otros ese eso ante ellos e esto mí antes algunos qué unos yo otro otras otra él tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo nosotros mi mis tú te ti tu tus ellas nosotras vosotros os mío mía tuyo suyo the and to of a in is it you that he was for on are with as i his they be at one have this from or had by but not what all were we when your can said there use an each which she do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first been call who its now find long down day did get come made may part going just really know think yeah okay ok""".split())


def audio_energy(video: Path) -> list[float]:
    """Loudness per second, 0..1."""
    import numpy as np

    sr = 8000
    try:
        audio = load_audio(video, sr)
    except subprocess.CalledProcessError:
        return []
    n = len(audio) // sr
    if n == 0:
        return []
    rms = np.sqrt((audio[: n * sr].reshape(n, sr) ** 2).mean(axis=1))
    lo, hi = np.percentile(rms, 5), np.percentile(rms, 98)
    return list(np.clip((rms - lo) / max(hi - lo, 1e-6), 0, 1))


def free_moments(segs, heatmap, energy, req: ScanRequest) -> list[dict]:
    def heat_at(t):
        for h in heatmap:
            if h["start_time"] <= t < h["end_time"]:
                return h["value"]
        return 0.0

    def seg_score(s):
        dur = max(s["end"] - s["start"], 0.5)
        secs = range(int(s["start"]), max(int(s["end"]), int(s["start"]) + 1))
        en = sum(energy[i] for i in secs if i < len(energy)) / max(len(secs), 1) if energy else 0
        pace = min(len(s["text"].split()) / dur / 3.5, 1.0)
        punch = 0.3 if re.search(r"[!?¡¿]", s["text"]) else 0
        base = 0.45 * en + 0.35 * pace + 0.2 * punch
        if heatmap:
            base = 0.7 * heat_at((s["start"] + s["end"]) / 2) + 0.3 * base
        return base

    scores = [seg_score(s) for s in segs]
    cands = []
    for i in range(len(segs)):
        j, total = i, 0.0
        while j < len(segs) and segs[j]["end"] - segs[i]["start"] <= req.max_seconds:
            total += scores[j] * (segs[j]["end"] - segs[j]["start"])
            dur = segs[j]["end"] - segs[i]["start"]
            if dur >= req.min_seconds:
                hook = 0.15 if re.search(r"[!?¡¿]", segs[i]["text"]) else 0
                cands.append((total / dur + hook + scores[i] * 0.3, segs[i]["start"], segs[j]["end"], i, j))
            j += 1
    cands.sort(reverse=True)
    chosen = []
    for c in cands:
        if all(c[2] <= o[1] or c[1] >= o[2] for o in chosen):
            chosen.append(c)
        if len(chosen) == req.clips:
            break
    if not chosen:
        return []
    top = chosen[0][0] or 1
    all_words = re.findall(r"[a-záéíóúñü]{5,}", " ".join(s["text"] for s in segs).lower())
    freq = {}
    for w in all_words:
        if w not in STOPWORDS:
            freq[w] = freq.get(w, 0) + 1
    topic = [w for w, _ in sorted(freq.items(), key=lambda x: -x[1])[:3]]
    clips = []
    for sc, start, end, i, j in chosen:
        first = segs[i]["text"]
        words = first.split()
        clips.append({
            "start": round(max(0, start - 0.15), 2),
            "end": round(end + 0.25, 2),
            "title": " ".join(words[:8]) + ("…" if len(words) > 8 else ""),
            "hook": first,
            "viral_score": int(min(97, 60 + 37 * sc / top)),
            "why": "Una de las partes que más repiten los espectadores." if heatmap
                   else "Pico de energía y ritmo en el audio.",
            "caption": first,
            "hashtags": topic + ["viral", "parati", "shorts"],
        })
    return sorted(clips, key=lambda c: -c["viral_score"])


# ---------- 4. cut vertical clips ----------
def _ass_time(t: float) -> str:
    t = max(t, 0)
    h, rem = divmod(t, 3600)
    m, s = divmod(rem, 60)
    return f"{int(h)}:{int(m):02d}:{s:05.2f}"


def write_ass(words: list[dict], start: float, end: float, path: Path):
    """Karaoke-style captions, 3 words at a time, current word highlighted."""
    ws = [w for w in words if w["start"] >= start and w["end"] <= end]
    header = (
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n"
        "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
        "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, "
        "Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Main,Arial Black,78,&H00FFFFFF,&H0000FFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,2,2,60,60,520,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    lines = []
    for i in range(0, len(ws), 3):
        group = ws[i : i + 3]
        for j, cur in enumerate(group):
            g_end = group[j + 1]["start"] if j + 1 < len(group) else cur["end"]
            parts = []
            for k, w in enumerate(group):
                txt = re.sub(r"[{}\\]", "", w["word"].strip().upper())
                parts.append(r"{\c&H00E5FF&}" + txt + r"{\c&HFFFFFF&}" if k == j else txt)
            lines.append(
                f"Dialogue: 0,{_ass_time(cur['start'] - start)},{_ass_time(g_end - start)},Main,,0,0,0,,{' '.join(parts)}"
            )
    path.write_text(header + "\n".join(lines), encoding="utf-8")


def cut_clip(src: Path, words: list[dict], c: dict, out: Path, subtitles: bool):
    dur = c["end"] - c["start"]
    vf = (
        "[0:v]split=2[a][b];"
        "[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bg];"
        "[b]scale=1080:1920:force_original_aspect_ratio=decrease[fg];"
        "[bg][fg]overlay=(W-w)/2:(H-h)/2"
    )
    if subtitles and words:
        ass = out.with_suffix(".ass")
        write_ass(words, c["start"], c["end"], ass)
        vf += f",ass='{ass.as_posix()}'"
    vf += "[v]"
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-ss", f"{c['start']:.2f}", "-i", str(src), "-t", f"{dur:.2f}",
        "-filter_complex", vf, "-map", "[v]", "-map", "0:a?",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(out),
    ]
    subprocess.run(cmd, check=True)


# ---------- job runner ----------
def run_job(job_id: str, req: ScanRequest):
    d = WORK / job_id
    d.mkdir(exist_ok=True)
    try:
        _update(job_id, status="downloading", message="Descargando video…")
        src, title, _, heatmap = download(req.url, d)
        _update(job_id, title=title, status="transcribing", message="Transcribiendo audio…")
        segs, words, lang = transcribe(src)
        if not segs:
            raise RuntimeError("No se detectó voz en el video.")
        _update(job_id, status="analyzing", message="Buscando los momentos más virales…")
        clips, mode = None, "gratis"
        if os.getenv("ANTHROPIC_API_KEY", "").startswith("sk-ant-"):
            try:
                clips, mode = find_moments(title, segs, req), "claude"
            except Exception:
                clips = None  # no credit / bad key: use the free mode
        if not clips:
            clips = free_moments(segs, heatmap, audio_energy(src), req)
        if not clips:
            raise RuntimeError("No encontré partes con la duración pedida. Prueba con otra duración.")
        _update(job_id, mode=mode)
        results = []
        for i, c in enumerate(clips, 1):
            _update(job_id, status="cutting", message=f"Cortando clip {i} de {len(clips)}…")
            name = f"clip_{i}.mp4"
            cut_clip(src, words, c, d / name, req.subtitles)
            c["file"] = f"/api/jobs/{job_id}/{name}"
            results.append(c)
            _update(job_id, clips=list(results))
        src.unlink(missing_ok=True)
        _update(job_id, status="done", message="¡Listo!", language=lang)
    except Exception as e:  # surface any failure to the UI
        _update(job_id, status="error", message=str(e))


# ---------- API ----------
@app.post("/api/scan")
def scan(req: ScanRequest):
    if not re.match(r"^https?://", req.url):
        raise HTTPException(400, "Pega un link válido (http/https).")
    if req.min_seconds > req.max_seconds:
        raise HTTPException(400, "La duración mínima no puede ser mayor que la máxima.")
    job_id = uuid.uuid4().hex[:12]
    JOBS[job_id] = {"id": job_id, "status": "queued", "message": "En cola…", "clips": [], "url": req.url}
    threading.Thread(target=run_job, args=(job_id, req), daemon=True).start()
    return {"id": job_id}


@app.get("/api/jobs/{job_id}")
def job(job_id: str):
    if job_id not in JOBS:
        raise HTTPException(404, "Trabajo no encontrado")
    return JOBS[job_id]


@app.get("/api/jobs/{job_id}/{name}")
def clip_file(job_id: str, name: str):
    if not re.fullmatch(r"[0-9a-f]{12}", job_id) or not re.fullmatch(r"clip_\d+\.mp4", name):
        raise HTTPException(404)
    path = WORK / job_id / name
    if not path.exists():
        raise HTTPException(404)
    return FileResponse(path, media_type="video/mp4", filename=name)


app.mount("/", StaticFiles(directory=BASE / "static", html=True), name="static")
