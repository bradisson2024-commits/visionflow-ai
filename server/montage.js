import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, probeDuration } from './ffmpeg.js';
import { cfg } from './config.js';

export const RES = { '16:9': [1920, 1080], '9:16': [1080, 1920] };

const MOTIONS = [
  f => ({ z: `1+0.10*on/${f}`, x: '(iw-iw/zoom)/2', y: '(ih-ih/zoom)/2' }),          // acercar al centro
  f => ({ z: '1.10', x: `(iw-iw/zoom)*on/${f}`, y: '(ih-ih/zoom)/2' }),               // paneo izq → der
  f => ({ z: `1.10-0.10*on/${f}`, x: '(iw-iw/zoom)/2', y: '(ih-ih/zoom)/2' }),       // alejar
  f => ({ z: '1.10', x: `(iw-iw/zoom)*(1-on/${f})`, y: '(ih-ih/zoom)/2' }),           // paneo der → izq
  f => ({ z: `1+0.10*on/${f}`, x: '(iw-iw/zoom)/2', y: `(ih-ih/zoom)*0.25` }),       // acercar arriba
];

/** Miniatura ligera para la interfaz. */
export async function makeThumb(src, out, width = 384) {
  await ffmpeg(['-i', src, '-vf', `scale=${width}:-2`, '-q:v', '4', '-frames:v', '1', out]);
}

/** Clip de una escena con movimiento Ken Burns y fundidos (transición). */
async function renderClip({ image, frames, out, W, H, motion, fadeIn, fadeOut }) {
  const fps = cfg.fps, dur = frames / fps;
  const m = MOTIONS[motion % MOTIONS.length](frames);
  const SW = Math.round(W * 1.5 / 2) * 2, SH = Math.round(H * 1.5 / 2) * 2;
  const vf = [
    `scale=${SW}:${SH}:force_original_aspect_ratio=increase`, `crop=${SW}:${SH}`, 'setsar=1',
    `zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${frames}:s=${W}x${H}:fps=${fps}`,
    `fade=t=in:st=0:d=${fadeIn}`, `fade=t=out:st=${Math.max(0, dur - fadeOut).toFixed(3)}:d=${fadeOut}`,
    'format=yuv420p',
  ].join(',');
  await ffmpeg(['-i', image, '-vf', vf, '-frames:v', String(frames), '-r', String(fps), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-an', out]);
}

/** Parámetros exactos del clip de la escena i (dependen solo de sus tiempos, su imagen y el formato). */
export function clipSpec({ scenes, i, total, aspect, image }) {
  const [W, H] = RES[aspect] || RES['16:9'];
  const fps = cfg.fps, s = scenes[i];
  const startF = Math.round(s.start * fps);
  const endF = i === scenes.length - 1 ? Math.round(total * fps) : Math.round(s.end * fps);
  return { image, frames: Math.max(2, endF - startF), W, H, motion: i, fadeIn: i === 0 ? 0.6 : 0.25, fadeOut: i === scenes.length - 1 ? 1.0 : 0.25, v: 1 };
}

const clipPath = (workDir, i) => path.join(workDir, `clip-${String(i + 1).padStart(4, '0')}.mp4`);
const keyOf = (spec, imageStamp) => JSON.stringify({ ...spec, imageStamp });
const stampOf = f => { try { const st = fs.statSync(f); return `${st.size}:${Math.round(st.mtimeMs)}`; } catch { return null; } };

/**
 * Renderiza (o reutiliza si ya existe idéntico) el clip de una escena.
 * Se usa durante la generación de imágenes para adelantar el montaje en segundo plano.
 */
export async function renderSceneClip({ scenes, i, total, aspect, image, workDir }) {
  fs.mkdirSync(workDir, { recursive: true });
  const spec = clipSpec({ scenes, i, total, aspect, image });
  const out = clipPath(workDir, i), keyFile = out + '.key', key = keyOf(spec, stampOf(image));
  if (fs.existsSync(out) && fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key) return { out, reused: true };
  fs.rmSync(keyFile, { force: true });
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  await renderClip({ ...spec, out: tmp });
  fs.renameSync(tmp, out);
  fs.writeFileSync(keyFile, key);
  return { out, reused: false };
}

/**
 * Monta el vídeo final: escenas en orden con sus tiempos exactos, narración y música opcional.
 * scenes: [{start,end,image}] — narration: mp3 — music: {file, volume} | null
 * Los clips ya renderizados durante la generación se reutilizan si coinciden exactamente.
 */
export async function assemble({ scenes, narration, music, aspect, workDir, out, onProgress = () => {}, concurrency = 2 }) {
  const [W, H] = RES[aspect] || RES['16:9'];
  const total = await probeDuration(narration);
  fs.mkdirSync(workDir, { recursive: true });
  const clips = [];
  let done = 0, reused = 0;
  const jobs = scenes.map((s, i) => async () => {
    const r = await renderSceneClip({ scenes, i, total, aspect, image: s.image, workDir });
    clips[i] = r.out; if (r.reused) reused++;
    done++;
    onProgress(0.9 * done / scenes.length, `Montando escena ${done} de ${scenes.length}${reused ? ` · ${reused} ya preparadas` : ''}`);
  });
  const queue = [...jobs];
  await Promise.all(Array.from({ length: concurrency }, async () => { while (queue.length) await queue.shift()(); }));

  const list = path.join(workDir, 'clips.txt');
  fs.writeFileSync(list, clips.map(c => `file '${c.replace(/'/g, "'\\''")}'`).join('\n'));
  const video = path.join(workDir, 'video.mp4');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', video]);
  onProgress(0.93, 'Añadiendo narración y audio');

  const args = ['-i', video, '-i', narration];
  let filter, map;
  if (music?.file && fs.existsSync(music.file)) {
    args.push('-stream_loop', '-1', '-i', music.file);
    const vol = Math.min(1, Math.max(0, music.volume ?? 0.12));
    filter = `[2:a]volume=${vol},afade=t=out:st=${Math.max(0, total - 3).toFixed(2)}:d=3[m];[1:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`;
    map = ['-map', '0:v', '-map', '[a]'];
  } else map = ['-map', '0:v', '-map', '1:a'];
  await ffmpeg([...args, ...(filter ? ['-filter_complex', filter] : []), ...map, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-t', total.toFixed(3), '-movflags', '+faststart', out]);
  onProgress(1, 'Vídeo renderizado');
  // Los clips se conservan: si luego se regenera una escena, solo se vuelve a renderizar la suya.
  fs.rmSync(video, { force: true });
  return { file: out, duration: await probeDuration(out), width: W, height: H, reusedClips: reused };
}
