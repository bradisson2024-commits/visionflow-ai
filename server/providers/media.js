import { spawn } from 'node:child_process';
import { config } from '../config.js';

export function run(cmd, args, { timeout = 30 * 60e3 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err = (err + d).slice(-8000); });
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} falló (${code}): ${err.trim().split('\n').slice(-4).join(' | ')}`));
    });
  });
}
export const ffmpeg = args => run(config.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args]);
/** FFmpeg con prioridad baja de CPU: la voz (Kokoro) y la interfaz no se frenan mientras se montan escenas. */
export const ffmpegLow = args => (process.platform === 'win32' // Windows no tiene «nice»
  ? ffmpeg(args)
  : run('nice', ['-n', '10', config.ffmpeg, '-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args]));
export async function probe(file) {
  const { out } = await run(config.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]);
  return JSON.parse(out);
}

/** Lee la cabecera WAV (PCM16) y devuelve { sr, channels, dataOffset, samples }. */
export function wavInfo(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('WAV no válido');
  let off = 12, fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(off + 10), sr: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') return { ...fmt, dataOffset: off + 8, dataSize: Math.min(size, buf.length - off - 8), samples: Math.min(size, buf.length - off - 8) / (fmt.bits / 8) / fmt.channels };
    off += 8 + size + (size % 2);
  }
  throw new Error('WAV sin datos');
}
export function wavHeader(dataBytes, sr, channels = 1, bits = 16) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + dataBytes, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * channels * bits / 8, 28); h.writeUInt16LE(channels * bits / 8, 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36); h.writeUInt32LE(dataBytes, 40);
  return h;
}
