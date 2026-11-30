// Pasos 8–9: montaje y renderizado real con FFmpeg (H.264 + AAC, MP4).
//
// 1. Cada escena se convierte en un clip con movimiento de cámara suave (zoom/paneo
//    tipo Ken Burns) y transición de fundido, con la duración exacta de su narración.
// 2. Los clips se concatenan en orden.
// 3. La narración de cada escena se ajusta a la duración de su escena y se concatena,
//    de modo que cada frase suena mientras se ve su imagen.
// 4. La música se repite si hace falta, se baja automáticamente cuando habla la voz
//    (ducking por sidechain) y se desvanece al final.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runFfmpeg, probeDuration } from '../media.js';
import { LIMITS } from './limiter.js';

export const RESOLUTIONS = {
  '16:9': { '1080p': [1920, 1080], '720p': [1280, 720] },
  '9:16': { '1080p': [1080, 1920], '720p': [720, 1280] },
  '1:1': { '1080p': [1080, 1080], '720p': [720, 720] },
};

export function frameSize(aspect = '16:9', resolution = '1080p') {
  return (RESOLUTIONS[aspect] || RESOLUTIONS['16:9'])[resolution] || [1920, 1080];
}

const fileId = f => { try { const st = fs.statSync(f); return `${f}|${st.size}|${Math.round(st.mtimeMs)}`; } catch { return null; } };

/** Huella de un clip: si no cambia la imagen/animación, la duración, la cámara ni el formato, el clip ya hecho sirve. */
export function clipKey({ image, video, duration, camera }, { W, H, fps, transition, motion }) {
  return crypto.createHash('sha1').update(JSON.stringify([fileId(image), video ? fileId(video) : null, Number(duration).toFixed(3), camera || '', W, H, fps, transition, !!motion, 2])).digest('hex');
}

export const clipPath = (workDir, i) => path.join(workDir, 'render', `clip_${String(i).padStart(4, '0')}.mp4`);

/**
 * Clip de una escena con caché: se renderiza en cuanto la escena tiene imagen y duración (mientras otras imágenes
 * aún se generan) y el render final lo reutiliza. Si algo de la escena cambia, la huella cambia y se rehace.
 */
export async function ensureSceneClip({ scene, index, workDir, W, H, fps, transition, motion, signal }) {
  const out = clipPath(workDir, index);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const key = clipKey(scene, { W, H, fps, transition, motion });
  if (fs.existsSync(out) && fs.existsSync(out + '.key') && fs.readFileSync(out + '.key', 'utf8') === key) return { out, cached: true };
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  await renderSceneClip({ image: scene.image, video: scene.video, out: tmp, duration: scene.duration, camera: scene.camera, W, H, fps, transition, motion, signal });
  fs.renameSync(tmp, out);
  fs.writeFileSync(out + '.key', key);
  return { out, cached: false };
}

function motionExpr(camera, frames, enabled) {
  const N = Math.max(1, frames - 1);
  const t = `(on/${N})`;
  const Z = 1.12; // zoom máximo: sutil, sin perder la composición
  if (!enabled || camera === 'static') return { z: '1.0', x: '0', y: '0' };
  const cx = 'iw/2-(iw/zoom/2)', cy = 'ih/2-(ih/zoom/2)';
  switch (camera) {
    case 'zoom_out': return { z: `${Z}-${Z - 1}*${t}`, x: cx, y: cy };
    case 'pan_left': return { z: `${Z}`, x: `(iw-iw/zoom)*(1-${t})`, y: cy };
    case 'pan_right': return { z: `${Z}`, x: `(iw-iw/zoom)*${t}`, y: cy };
    case 'pan_up': return { z: `${Z}`, x: cx, y: `(ih-ih/zoom)*(1-${t})` };
    case 'pan_down': return { z: `${Z}`, x: cx, y: `(ih-ih/zoom)*${t}` };
    case 'zoom_in':
    default: return { z: `1+${Z - 1}*${t}`, x: cx, y: cy };
  }
}

/** Clip a partir de un video animado (Veo): se ajusta al encuadre y a la duración de la escena. */
async function renderVideoSceneClip({ video, out, duration, W, H, fps, transition, signal }) {
  const frames = Math.max(2, Math.round(duration * fps));
  const fadeD = Math.min(0.35, duration / 4);
  const vf = [
    `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${W}:${H}`, `fps=${fps}`,
    // si el clip es más corto que la narración, se mantiene el último fotograma
    `tpad=stop_mode=clone:stop_duration=${Math.ceil(duration + 1)}`, `trim=duration=${duration.toFixed(3)}`, 'setpts=PTS-STARTPTS',
    transition === 'fade' ? `fade=t=in:st=0:d=${fadeD.toFixed(3)},fade=t=out:st=${(duration - fadeD).toFixed(3)}:d=${fadeD.toFixed(3)}` : null,
    'format=yuv420p',
  ].filter(Boolean).join(',');
  await runFfmpeg(['-y', '-i', video, '-vf', vf, '-frames:v', String(frames), '-r', String(fps), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-an', out], { signal });
  return out;
}

/** Clip de video (sin audio) para una escena. */
export async function renderSceneClip({ image, video, out, duration, camera, W, H, fps, transition, motion, signal }) {
  if (video) return renderVideoSceneClip({ video, out, duration, W, H, fps, transition, signal });
  const frames = Math.max(2, Math.round(duration * fps));
  const m = motionExpr(camera, frames, motion);
  // Se trabaja a 1,5x para que el zoom/paneo sea suave (zoompan redondea a píxeles enteros)
  // sin el coste de 2x.
  const even = v => Math.round(v / 2) * 2;
  const W2 = even(W * 1.5), H2 = even(H * 1.5);
  const fadeD = Math.min(0.35, duration / 4);
  const filters = [
    `scale=${W2}:${H2}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${W2}:${H2}`,
    `zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${frames}:s=${W}x${H}:fps=${fps}`,
    transition === 'fade' ? `fade=t=in:st=0:d=${fadeD.toFixed(3)},fade=t=out:st=${(duration - fadeD).toFixed(3)}:d=${fadeD.toFixed(3)}` : null,
    'format=yuv420p',
  ].filter(Boolean).join(',');
  await runFfmpeg(['-y', '-i', image, '-vf', filters, '-frames:v', String(frames), '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-an', out], { signal });
  return out;
}

/** Audio de una escena con la duración exacta de la escena (voz + silencio de respiro). */
export async function renderSceneAudio({ audio, out, duration, signal }) {
  const lead = 0.12;
  const args = audio
    ? ['-y', '-i', audio, '-af', `aresample=44100,aformat=channel_layouts=stereo,adelay=${Math.round(lead * 1000)}:all=1,apad,atrim=0:${duration.toFixed(3)}`, '-c:a', 'pcm_s16le', out]
    : ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', duration.toFixed(3), '-c:a', 'pcm_s16le', out];
  await runFfmpeg(args, { signal });
  return out;
}

function writeConcatList(file, items) {
  // Barras normales: FFmpeg las acepta también en Windows y evitan problemas de escape.
  fs.writeFileSync(file, items.map(p => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
}

/**
 * Pista de audio final (AAC): narración de cada escena ajustada a su duración + música con fundidos y «ducking».
 * No depende de las imágenes, así que el motor la prepara mientras se generan; el render final la reutiliza (caché).
 * scenes: [{ audio, duration }]
 */
export async function mixAudioTrack({ workDir, scenes, music = null, musicVolume = 0.18, ducking = true, signal, owner = workDir }) {
  const dir = path.join(workDir, 'render');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'mix.m4a'), narration = path.join(dir, 'narration.wav');
  const key = crypto.createHash('sha1').update(JSON.stringify([scenes.map(s => [s.audio ? fileId(s.audio) : null, Number(s.duration).toFixed(3)]), music ? fileId(music) : null, Number(musicVolume).toFixed(3), !!ducking, 1])).digest('hex');
  if (fs.existsSync(out) && fs.existsSync(narration) && fs.existsSync(out + '.key') && fs.readFileSync(out + '.key', 'utf8') === key) return { path: out, narration, cached: true };
  const auds = scenes.map((_, i) => path.join(dir, `aud_${String(i).padStart(4, '0')}.wav`));
  await Promise.all(scenes.map((s, i) => LIMITS.cpu.run(owner, () => renderSceneAudio({ audio: s.audio, out: auds[i], duration: s.duration, signal }), signal)));
  const alist = path.join(dir, 'audio.txt');
  writeConcatList(alist, auds);
  await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', alist, '-c', 'copy', narration], { signal });
  const total = scenes.reduce((a, s) => a + s.duration, 0);
  const args = ['-y', '-i', narration];
  if (music) {
    args.push('-stream_loop', '-1', '-i', music);
    const fadeStart = Math.max(0, total - 2.5);
    const fc = [`[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=${Number(musicVolume).toFixed(3)},atrim=0:${total.toFixed(3)},afade=t=in:d=1.5,afade=t=out:st=${fadeStart.toFixed(3)}:d=2.5[mus]`];
    if (ducking) {
      fc.push('[0:a]asplit=2[nar][sc]');
      fc.push('[mus][sc]sidechaincompress=threshold=0.03:ratio=6:attack=15:release=450:makeup=1[duck]');
      fc.push('[nar][duck]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[aout]');
    } else fc.push('[0:a][mus]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[aout]');
    args.push('-filter_complex', fc.join(';'), '-map', '[aout]');
  } else args.push('-map', '0:a');
  const tmp = path.join(dir, 'mix.part.m4a');
  args.push('-c:a', 'aac', '-b:a', '192k', '-t', total.toFixed(3), tmp);
  await runFfmpeg(args, { signal });
  fs.renameSync(tmp, out);
  fs.writeFileSync(out + '.key', key);
  return { path: out, narration, cached: false };
}

/**
 * Renderiza el video final. scenes: [{ image, audio, duration, camera }]
 * Devuelve { path, duration }.
 */
export async function renderVideo({ workDir, scenes, outPath, aspect = '16:9', resolution = '1080p', fps = 30, transition = 'fade', motion = true,
  music = null, musicVolume = 0.18, ducking = true, avatar = null, onClip, onRenderProgress, signal, owner = workDir }) {
  const [W, H] = frameSize(aspect, resolution);
  const dir = path.join(workDir, 'render');
  fs.mkdirSync(dir, { recursive: true });

  // 1–3. Clips de video y audio por escena (orden estricto de la narración). Los clips que ya se
  // prepararon durante la generación de imágenes se reutilizan; el resto se hace con los trabajadores
  // de FFmpeg compartidos (varias escenas a la vez, repartidas entre los videos en producción).
  const clips = scenes.map((_, i) => clipPath(workDir, i));
  let done = 0;
  await Promise.all(scenes.map((s, i) => LIMITS.cpu.run(owner, async () => {
    await ensureSceneClip({ scene: s, index: i, workDir, W, H, fps, transition, motion, signal });
    onClip?.(++done, scenes.length);
  }, signal)));
  const vlist = path.join(dir, 'video.txt');
  writeConcatList(vlist, clips);
  const videoOnly = path.join(dir, 'video.mp4');
  await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', vlist, '-c', 'copy', videoOnly], { signal });
  const total = scenes.reduce((a, s) => a + s.duration, 0);

  // 4. Audio final (narración + música): normalmente ya se mezcló mientras se generaban las imágenes (caché).
  const mix = await mixAudioTrack({ workDir, scenes, music, musicVolume, ducking, signal, owner });

  // 5. Unión final: video y audio se copian sin recodificar (salvo con avatar, que se superpone).
  const args = ['-y', '-i', videoOnly, '-i', mix.path];
  if (avatar) {
    args.push('-loop', '1', '-i', avatar);
    const size = Math.round(Math.min(W, H) * 0.22), margin = Math.round(Math.min(W, H) * 0.04);
    args.push('-filter_complex', `[2:v]scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size},format=rgba,` +
      `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-${size / 2},Y-${size / 2}),${size / 2 - 1}),255,0)'[av];` +
      `[0:v][av]overlay=W-w-${margin}:H-h-${margin}:shortest=1,format=yuv420p[vout]`);
    args.push('-map', '[vout]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20');
  } else args.push('-map', '0:v', '-map', '1:a', '-c:v', 'copy');
  args.push('-c:a', 'copy', '-t', total.toFixed(3), '-movflags', '+faststart', outPath);
  await runFfmpeg(args, { signal, onProgress: sec => onRenderProgress?.(Math.min(1, sec / total)) });

  const duration = await probeDuration(outPath);
  return { path: outPath, duration, narration: mix.narration };
}

export async function makeThumbnail(image, out) {
  await runFfmpeg(['-y', '-i', image, '-vf', 'scale=640:-2', '-frames:v', '1', '-q:v', '4', out]);
  return out;
}
