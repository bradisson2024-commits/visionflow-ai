import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { config } from '../config.js';

/** Voces reales de Kokoro-82M v1.0 en español (las únicas que publica el modelo para 'es'). */
export const VOICES = [
  { id: 'ef_dora', name: 'Dora', gender: 'Femenina', lang: 'es', desc: 'Voz femenina española, clara y cercana.' },
  { id: 'em_alex', name: 'Álex', gender: 'Masculina', lang: 'es', desc: 'Voz masculina, neutra y versátil para narración.' },
  { id: 'em_santa', name: 'Santa', gender: 'Masculina', lang: 'es', desc: 'Voz masculina grave y cálida.' },
];

const dir = path.join(config.modelsDir, 'kokoro');
export const kokoroFiles = { model: path.join(dir, 'model.onnx'), voices: path.join(dir, 'voices-es.npz') };

/*
 * Pool de procesos Kokoro: cada proceso carga el modelo una vez y queda caliente.
 * Medido en 4 núcleos: 2 procesos × 2 hilos sintetizan un 11 % más rápido que 1 × 4, y 4 × 1 un 17 % más.
 * Por defecto 2 procesos para dejar CPU al montaje de vídeo. Ajustable con KOKORO_WORKERS.
 */
const CORES = os.availableParallelism?.() || os.cpus().length;
export const WORKERS = Math.max(1, Number(process.env.KOKORO_WORKERS) || Math.min(2, CORES));
const THREADS = config.ttsThreads || Math.max(1, Math.floor(CORES / WORKERS));

const workers = [];
let state = { status: 'stopped', error: null, info: null };
let seq = 0;
const queue = [];

export const kokoroStatus = () => ({ ...state, workers: workers.length, installed: fs.existsSync(kokoroFiles.model) && fs.existsSync(kokoroFiles.voices) });

function spawnWorker() {
  const w = { busy: false, waiting: new Map(), ready: null, proc: null };
  w.ready = new Promise((resolve, reject) => {
    w.proc = spawn(config.python, [path.join(import.meta.dirname, 'kokoro_worker.py'), kokoroFiles.model, kokoroFiles.voices, String(THREADS)], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    w.proc.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
    readline.createInterface({ input: w.proc.stdout }).on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.ready) { resolve(msg); return; }
      const cb = w.waiting.get(msg.id); if (!cb) return;
      w.waiting.delete(msg.id);
      msg.ok ? cb.resolve(msg) : cb.reject(new Error('Kokoro: ' + msg.error));
    });
    w.proc.on('exit', code => {
      const err = new Error(`Kokoro se detuvo (código ${code}). ${stderr.trim().split('\n').slice(-3).join(' ')}`);
      state = { status: 'error', error: err.message, info: state.info };
      for (const cb of w.waiting.values()) cb.reject(err);
      workers.splice(workers.indexOf(w), 1);
      reject(err);
    });
  });
  w.ready.catch(() => {});
  workers.push(w);
  return w;
}

let starting = null;
export function startKokoro() {
  if (!fs.existsSync(kokoroFiles.model) || !fs.existsSync(kokoroFiles.voices)) {
    state = { status: 'missing', error: 'Modelo Kokoro no instalado. Ejecuta: npm run setup:kokoro', info: null };
    return Promise.reject(new Error(state.error));
  }
  if (starting && workers.length) return starting;
  state = { status: 'starting', error: null, info: null };
  while (workers.length < WORKERS) spawnWorker();
  starting = Promise.all(workers.map(w => w.ready)).then(infos => {
    state = { status: 'ready', error: null, info: { ...infos[0], workers: workers.length, threads: THREADS } };
    return state.info;
  }).catch(e => { starting = null; throw e; });
  return starting;
}

function pump() {
  for (const w of workers) {
    if (w.busy || !queue.length) continue;
    const job = queue.shift();
    w.busy = true;
    const id = String(++seq);
    w.waiting.set(id, {
      resolve: r => { w.busy = false; job.resolve(r); pump(); },
      reject: e => { w.busy = false; job.reject(e); pump(); },
    });
    w.proc.stdin.write(JSON.stringify({ id, text: job.text, voice: job.voice, speed: job.speed, lang: 'es', out: job.out }) + '\n');
  }
}

/** Sintetiza texto a WAV (24 kHz, mono, PCM16) en el primer proceso libre del pool. */
export async function synthesize({ text, voice, speed = 1, out }) {
  if (!VOICES.some(v => v.id === voice)) throw Object.assign(new Error(`Voz desconocida: ${voice}`), { fatal: true });
  if (!workers.length) starting = null;
  await startKokoro();
  return new Promise((resolve, reject) => { queue.push({ text, voice, speed, out, resolve, reject }); pump(); });
}
