import { spawn } from 'node:child_process';

export function run(cmd, args, { onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-10000); onStderr?.(String(d)); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(`${cmd} falló (${code}): ${err.slice(-1500)}`)));
  });
}

export const ffmpeg = (args, opts) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], opts);

export async function probeDuration(file) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
  const d = parseFloat(out);
  if (!Number.isFinite(d) || d <= 0) throw new Error(`No se pudo leer la duración de ${file}`);
  return d;
}

export async function hasAudioStream(file) {
  const out = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file]);
  return out.trim().length > 0;
}

/** Concatena audios (mp3) re-codificando a un único mp3 44.1 kHz. */
export async function concatAudio(files, out) {
  if (files.length === 1) {
    await ffmpeg(['-i', files[0], '-ar', '44100', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '160k', out]);
    return;
  }
  const inputs = files.flatMap(f => ['-i', f]);
  const filter = files.map((_, i) => `[${i}:a]`).join('') + `concat=n=${files.length}:v=0:a=1[a]`;
  await ffmpeg([...inputs, '-filter_complex', filter, '-map', '[a]', '-ar', '44100', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '160k', out]);
}
