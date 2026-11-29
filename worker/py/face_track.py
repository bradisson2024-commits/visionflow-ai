#!/usr/bin/env python3
"""
Detección de rostros para el reencuadre inteligente (OpenCV YuNet).

Uso: face_track.py <video> <start_sec> <end_sec> <sample_fps> <yunet_model> [ffmpeg]
Salida (stdout): JSON {"width","height","samples":[{"t": seg_relativo, "faces": [[cx, cy, w, h, score], ...]}]}
Las coordenadas están en píxeles del video original.

Rendimiento: FFmpeg decodifica sólo el tramo del clip y entrega directamente
`sample_fps` imágenes por segundo reducidas a 640 px de ancho, en lugar de
decodificar en Python todos los fotogramas a resolución completa. La calidad
del clip exportado no cambia: esto sólo sirve para localizar la cara.
"""
import json
import subprocess
import sys

import cv2
import numpy as np

ANALYSIS_WIDTH = 640


def probe_size(path):
    cap = cv2.VideoCapture(path)
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    cap.release()
    return w, h


def detect(det, frame, scale):
    _, faces = det.detect(frame)
    out = []
    if faces is not None:
        for f in faces:
            x, y, w, h, score = float(f[0]), float(f[1]), float(f[2]), float(f[3]), float(f[14])
            out.append([round((x + w / 2) / scale, 1), round((y + h / 2) / scale, 1), round(w / scale, 1), round(h / scale, 1), round(score, 3)])
    return out


def with_ffmpeg(path, start, end, fps, W, H, det, ffmpeg):
    scale = min(1.0, ANALYSIS_WIDTH / max(W, 1))
    sw, sh = max(2, int(W * scale) // 2 * 2), max(2, int(H * scale) // 2 * 2)
    det.setInputSize((sw, sh))
    cmd = [ffmpeg, "-v", "error", "-ss", f"{start:.3f}", "-t", f"{end - start:.3f}", "-i", path,
           "-an", "-vf", f"fps={fps},scale={sw}:{sh}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    size = sw * sh * 3
    samples, i = [], 0
    while True:
        buf = proc.stdout.read(size)
        if len(buf) < size:
            break
        frame = np.frombuffer(buf, dtype=np.uint8).reshape((sh, sw, 3))
        samples.append({"t": round(i / fps, 3), "faces": detect(det, frame, sw / W)})
        i += 1
    proc.wait()
    if proc.returncode != 0 and not samples:
        raise RuntimeError("ffmpeg no pudo decodificar el tramo")
    return samples


def with_opencv(path, start, end, fps, W, H, det):
    """Alternativa si FFmpeg no está disponible (más lenta)."""
    scale = min(1.0, ANALYSIS_WIDTH / max(W, 1))
    sw, sh = max(1, int(W * scale)), max(1, int(H * scale))
    det.setInputSize((sw, sh))
    cap = cv2.VideoCapture(path)
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    samples, next_t = [], start
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
        if t > end:
            break
        if t + 1e-3 < next_t:
            continue
        next_t += 1.0 / fps
        small = cv2.resize(frame, (sw, sh)) if scale < 1 else frame
        samples.append({"t": round(t - start, 3), "faces": detect(det, small, scale)})
    return samples


def main():
    path, start, end, fps, model = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
    ffmpeg = sys.argv[6] if len(sys.argv) > 6 else "ffmpeg"
    W, H = probe_size(path)
    if not W or not H:
        raise SystemExit("No se pudo abrir el video para detectar rostros")
    det = cv2.FaceDetectorYN.create(model, "", (W, H), 0.6, 0.3, 50)
    try:
        samples = with_ffmpeg(path, start, end, fps, W, H, det, ffmpeg)
    except (OSError, RuntimeError):
        samples = with_opencv(path, start, end, fps, W, H, det)
    json.dump({"width": W, "height": H, "samples": samples}, sys.stdout)


if __name__ == "__main__":
    main()
