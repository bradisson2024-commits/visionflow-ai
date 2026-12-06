import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { ffmpeg, ffmpegLow, wavInfo, wavHeader } from './providers/media.js';

export const FPS = config.fps;
export const SR = 24000;                // Kokoro
const SPF = SR / FPS;                   // 960 muestras de audio por fotograma: sincronía exacta
export const LEAD = 0.12, TAIL = 0.33;  // silencio antes y después de cada frase (s)
export const TRANS_FRAMES = 12;         // 0,48 s de transición

export const MOTIONS = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'];
export const DEFAULT_MONTAGE = { transition: 'crossfade', motion: 'auto', music: 'none', musicVolume: 0.12, quality: 'fast' };

/** Fotogramas de una escena: duración de la voz + silencios, con mínimo opcional fijado por el usuario. */
export function sceneFrames(scene) {
  const speech = (scene.audio_samples || 0) / SR;
  return Math.max(Math.ceil((speech + LEAD + TAIL) * FPS), Math.ceil((scene.min_seconds || 0) * FPS), FPS);
}

function motionOf(montage, idx) {
  if (montage.motion === 'none') return 'none';
  if (MOTIONS.includes(montage.motion)) return montage.motion;
  return MOTIONS[idx % MOTIONS.length];
}

/** Expresiones de zoompan basadas en tiempo absoluto: la imagen siguiente continúa sin saltos tras la transición. */
function motionFilter(motion, W, H, offFrames) {
  const t = `((on+${offFrames})/${FPS})`;
  const p = `min(1,${t}/10)`;
  const cx = `iw/2-(iw/zoom/2)`, cy = `ih/2-(ih/zoom/2)`;
  const m = {
    'zoom-in': [`1+0.16*${p}`, cx, cy],
    'zoom-out': [`1.16-0.16*${p}`, cx, cy],
    'pan-right': ['1.14', `(iw-iw/zoom)*${p}`, cy],
    'pan-left': ['1.14', `(iw-iw/zoom)*(1-${p})`, cy],
    none: ['1', '0', '0'],
  }[motion];
  return `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},` +
    `zoompan=z='${m[0]}':x='${m[1]}':y='${m[2]}':d=1:s=${W}x${H}:fps=${FPS},setsar=1,format=yuv420p`;
}

const encodeArgs = quality => ['-c:v', 'libx264', '-preset', quality === 'high' ? 'medium' : 'veryfast', '-crf', quality === 'high' ? '19' : '21',
  '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 2), '-threads', '2'];

/**
 * Renderiza el segmento de vídeo de una escena (sin audio). Se puede ejecutar en cuanto existen
 * su imagen, su audio y (para el fundido encadenado) la imagen de la escena siguiente.
 */
export async function renderSegment({ scene, next, idx, isFirst, isLast, montage, fmt, out }) {
  const { w: W, h: H } = fmt;
  const F = sceneFrames(scene);
  const cross = montage.transition === 'crossfade' && next && !isLast;
  const off = montage.transition === 'crossfade' && !isFirst ? TRANS_FRAMES : 0;
  const args = ['-loop', '1', '-framerate', String(FPS), '-t', ((F + 2) / FPS).toFixed(3), '-i', scene.image_path];
  let fc = `[0:v]${motionFilter(motionOf(montage, idx), W, H, off)},trim=end_frame=${F},setpts=PTS-STARTPTS[a]`;
  let last = 'a';
  if (cross) {
    args.push('-loop', '1', '-framerate', String(FPS), '-t', ((TRANS_FRAMES + 2) / FPS).toFixed(3), '-i', next.image_path);
    fc += `;[1:v]${motionFilter(motionOf(montage, idx + 1), W, H, 0)},trim=end_frame=${TRANS_FRAMES},setpts=PTS-STARTPTS[b]`;
    fc += `;[a][b]xfade=transition=fade:duration=${(TRANS_FRAMES / FPS).toFixed(3)}:offset=${((F - TRANS_FRAMES) / FPS).toFixed(3)}[x]`;
    last = 'x';
  }
  const fades = [];
  if (isFirst) fades.push(`fade=t=in:st=0:d=0.3`);
  if (montage.transition === 'fade' && !isFirst) fades.push(`fade=t=in:st=0:d=0.25`);
  if (montage.transition === 'fade' && !isLast) fades.push(`fade=t=out:st=${((F / FPS) - 0.25).toFixed(3)}:d=0.25`);
  if (isLast) fades.push(`fade=t=out:st=${((F / FPS) - 0.5).toFixed(3)}:d=0.5`);
  if (fades.length) { fc += `;[${last}]${fades.join(',')}[f]`; last = 'f'; }
  const tmp = out + '.tmp.mp4';
  await ffmpegLow([...args, '-filter_complex', fc, '-map', `[${last}]`, '-frames:v', String(F), ...encodeArgs(montage.quality), '-an', '-movflags', '+faststart', tmp]);
  fs.renameSync(tmp, out);
  return { frames: F };
}

/** Une las narraciones de las escenas en una pista con la misma duración exacta que el vídeo. */
export function buildNarration(scenes, out) {
  const blocks = [];
  for (const s of scenes) {
    const F = sceneFrames(s);
    const block = Buffer.alloc(F * SPF * 2);
    const buf = fs.readFileSync(s.audio_path);
    const info = wavInfo(buf);
    const pcm = buf.subarray(info.dataOffset, info.dataOffset + info.dataSize);
    pcm.copy(block, Math.round(LEAD * SR) * 2, 0, Math.min(pcm.length, block.length - Math.round(LEAD * SR) * 2));
    blocks.push(block);
  }
  const data = Buffer.concat(blocks);
  fs.writeFileSync(out, Buffer.concat([wavHeader(data.length, SR), data]));
  return data.length / 2 / SR;
}

/** Música ambiental ORIGINAL sintetizada localmente con FFmpeg (sin derechos de terceros). */
export const MUSIC_PRESETS = {
  calm: { name: 'Ambiental calmada', expr: '0.18*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.1*t))+0.12*sin(2*PI*277.18*t)*(0.6+0.4*sin(2*PI*0.13*t))+0.1*sin(2*PI*329.63*t)*(0.5+0.5*sin(2*PI*0.07*t))+0.08*sin(2*PI*110*t)' },
  dark: { name: 'Misterio oscuro', expr: '0.2*sin(2*PI*110*t)*(0.6+0.4*sin(2*PI*0.08*t))+0.14*sin(2*PI*130.81*t)*(0.5+0.5*sin(2*PI*0.11*t))+0.1*sin(2*PI*164.81*t)*(0.5+0.5*sin(2*PI*0.05*t))+0.06*sin(2*PI*55*t)' },
  epic: { name: 'Épica suave', expr: '0.16*sin(2*PI*146.83*t)*(0.6+0.4*sin(2*PI*0.25*t))+0.12*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.2*t))+0.1*sin(2*PI*293.66*t)*(0.5+0.5*sin(2*PI*0.5*t))+0.08*sin(2*PI*73.42*t)' },
};
export async function musicFile(id) {
  const p = MUSIC_PRESETS[id];
  if (!p) return null;
  const f = path.join(config.dataDir, 'music', `${id}.m4a`);
  if (fs.existsSync(f)) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  await ffmpeg(['-f', 'lavfi', '-i', `aevalsrc='${p.expr}':s=44100:d=60`, '-af', 'afade=t=in:d=2,afade=t=out:st=58:d=2,lowpass=f=1800,aecho=0.8:0.7:60:0.3', '-c:a', 'aac', '-b:a', '128k', f + '.tmp.m4a']);
  fs.renameSync(f + '.tmp.m4a', f);
  return f;
}

/** Montaje final: concatenación sin recodificar vídeo + narración (+ música). Tarda segundos. */
export async function renderFinal({ segments, narration, music, musicVolume, out }) {
  const list = out + '.txt';
  fs.writeFileSync(list, segments.map(s => `file '${s.replace(/'/g, "'\\''")}'`).join('\n'));
  const args = ['-f', 'concat', '-safe', '0', '-i', list, '-i', narration];
  let map = ['-map', '0:v', '-map', '1:a'];
  if (music) {
    args.push('-stream_loop', '-1', '-i', music);
    args.push('-filter_complex', `[2:a]volume=${Number(musicVolume) || 0.12}[m];[1:a][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]`);
    map = ['-map', '0:v', '-map', '[a]'];
  }
  const tmp = out + '.tmp.mp4';
  await ffmpeg([...args, ...map, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-shortest', '-movflags', '+faststart', tmp]);
  fs.renameSync(tmp, out);
  fs.rmSync(list, { force: true });
}
