// GRATIS Y LOCAL: Whisper (whisper.cpp, licencia MIT) para transcribir audio con tiempos.
// Vimo descarga el programa (Windows: versión oficial de GitHub) y el modelo (Hugging Face)
// a su carpeta de datos. En Linux/macOS se usa whisper-cli si está instalado en el sistema.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { DATA_DIR } from '../db.js';
import { getSettings } from '../settings.js';
import { request, ProviderError } from './http.js';
import { runFfmpeg } from '../media.js';

const DIR = path.join(DATA_DIR, 'tools', 'whisper');
const RELEASE = process.env.VIMO_WHISPER_RELEASE || 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-bin-x64.zip';
const MODELS_BASE = process.env.VIMO_WHISPER_MODELS_URL || 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
export const WHISPER_MODELS = { tiny: 75, base: 142, small: 466 }; // MB

function findBinary(dir) {
  if (!fs.existsSync(dir)) return null;
  const names = process.platform === 'win32' ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'main'];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) stack.push(f);
      else if (names.includes(e.name)) return f;
    }
  }
  return null;
}

export function whisperBinary() {
  if (process.env.WHISPER_CLI && fs.existsSync(process.env.WHISPER_CLI)) return process.env.WHISPER_CLI;
  const local = findBinary(path.join(DIR, 'bin'));
  if (local) return local;
  const sys = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['whisper-cli']);
  return sys.status === 0 ? String(sys.stdout).split(/\r?\n/)[0].trim() : null;
}

export function whisperModelPath(name = getSettings().whisper_model || 'base') {
  return path.join(DIR, 'models', `ggml-${name}.bin`);
}

export function whisperStatus() {
  const bin = whisperBinary();
  const model = whisperModelPath();
  return { installed: !!bin, binary: bin, model: getSettings().whisper_model || 'base', model_ready: fs.existsSync(model), platform: process.platform };
}

async function download(url, dest, signal) {
  const res = await request('Descarga', url, {}, { signal, retries: 2, timeoutMs: 30 * 60_000 });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(tmp, dest);
}

/** Instala whisper.cpp (Windows) y descarga el modelo elegido. */
export async function installWhisper({ signal } = {}) {
  if (!whisperBinary()) {
    if (process.platform !== 'win32') throw new Error('En Linux/macOS instala whisper.cpp (p. ej. «brew install whisper-cpp») para tener «whisper-cli» en el sistema, y vuelve a pulsar «Instalar».');
    const zip = path.join(DIR, 'whisper-bin.zip');
    await download(RELEASE, zip, signal);
    fs.mkdirSync(path.join(DIR, 'bin'), { recursive: true });
    const r = spawnSync('tar', ['-xf', zip, '-C', path.join(DIR, 'bin')]);
    fs.rmSync(zip, { force: true });
    if (r.status !== 0) throw new Error('No se pudo descomprimir whisper.cpp: ' + String(r.stderr));
    if (!whisperBinary()) throw new Error('whisper.cpp se descargó pero no se encontró whisper-cli.exe.');
  }
  const model = whisperModelPath();
  if (!fs.existsSync(model)) await download(`${MODELS_BASE}ggml-${getSettings().whisper_model || 'base'}.bin`, model, signal);
  return whisperStatus();
}

/** Transcribe un audio. Devuelve segmentos [{ text, start, end }] en segundos. */
export async function transcribe({ audio, language = 'es', signal, onProgress }) {
  const bin = whisperBinary();
  if (!bin) throw new ProviderError('Whisper', 0, 'no está instalado. Ve a «Claves API → Servicios locales» y pulsa «Instalar Whisper».');
  const model = whisperModelPath();
  if (!fs.existsSync(model)) throw new ProviderError('Whisper', 0, 'falta el modelo. Pulsa «Instalar Whisper» en «Claves API → Servicios locales».');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vimo-whisper-'));
  const wav = path.join(work, 'in.wav');
  await runFfmpeg(['-y', '-i', audio, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { signal });
  const outBase = path.join(work, 'out');
  const threads = Math.max(1, Math.min(8, os.cpus().length));
  await new Promise((resolve, reject) => {
    const p = spawn(bin, ['-m', model, '-f', wav, '-l', String(language).slice(0, 2), '-t', String(threads), '-oj', '-of', outBase, '-pp'], { cwd: path.dirname(bin), stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    const onData = d => {
      const s = String(d);
      err = (err + s).slice(-6000);
      const m = s.match(/progress\s*=\s*(\d+)%/);
      if (m) onProgress?.(`Whisper: ${m[1]} %`);
    };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
    const onAbort = () => p.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    p.on('error', e => reject(new ProviderError('Whisper', 0, 'no se pudo ejecutar: ' + e.message)));
    p.on('close', code => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(signal.reason || new Error('Cancelado'));
      code === 0 ? resolve() : reject(new ProviderError('Whisper', 0, `falló (código ${code}): ${err.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
  const json = JSON.parse(fs.readFileSync(outBase + '.json', 'utf8'));
  fs.rmSync(work, { recursive: true, force: true });
  return (json.transcription || []).map(s => ({ text: s.text || '', start: (s.offsets?.from ?? 0) / 1000, end: (s.offsets?.to ?? 0) / 1000 }));
}
