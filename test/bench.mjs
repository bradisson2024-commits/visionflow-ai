// MEDICIÓN DE VELOCIDAD DE PRODUCCIÓN DE VIMO (test/bench.mjs)
// Ejecuta el motor real de Vimo (cola, etapas, FFmpeg real, música local real) contra el servidor de pruebas con
// LATENCIAS SIMULADAS de proveedor (no son medidas de Google/OpenAI: sirven para comparar versiones de Vimo con
// las mismas condiciones). Uso: node test/bench.mjs [--videos=2] [--scenes=20]
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = process.env.VIMO_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (k, d) => Number((process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1]) || d;
const VIDEOS = arg('videos', 1), SCENES = arg('scenes', 20);
const LAT = { llm: arg('lat-llm', 4000), image: arg('lat-image', 10000), tts: arg('lat-tts', 800), imageMax: arg('image-max', 4) };
const MOCK = 5391 + Math.floor(Math.random() * 300), APP = MOCK + 1;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'vimo-bench-'));
const procs = [];
const start = (args, env, ready) => new Promise((resolve, reject) => {
  const p = spawn('node', args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p);
  let out = '';
  const on = d => { out += d; if (out.includes(ready)) resolve(p); };
  p.stdout.on('data', on); p.stderr.on('data', d => { on(d); if (/Error|error/.test(String(d))) process.stderr.write('  [srv] ' + d); });
  p.on('exit', c => reject(new Error(`${args.join(' ')} terminó (${c})`)));
});
process.on('exit', () => procs.forEach(p => p.kill()));

const PLACES = ['la estación', 'el faro', 'el mercado', 'la biblioteca', 'el puerto', 'la montaña', 'el bosque', 'la fábrica', 'el tejado', 'la plaza'];
const script = Array.from({ length: SCENES * 2 }, (_, i) => `Escena ${Math.floor(i / 2) + 1}: Tomás camina despacio por ${PLACES[i % PLACES.length]} pensando en lo que perdió el día ${i + 1}.`).join(' ');

await start(['test/mock-providers.mjs'], { MOCK_PORT: String(MOCK), MOCK_LAT_LLM: String(LAT.llm), MOCK_LAT_IMAGE: String(LAT.image), MOCK_LAT_TTS: String(LAT.tts), MOCK_IMAGE_MAX: String(LAT.imageMax) }, 'mock providers on');
const mock = `http://127.0.0.1:${MOCK}`;
await start(['--disable-warning=ExperimentalWarning', 'server/src/index.js'], {
  PORT: String(APP), VIMO_DATA_DIR: DATA, VIMO_GEMINI_BASE_URL: mock, VIMO_OPENAI_BASE_URL: mock,
  GEMINI_API_KEY: 'bench', OPENAI_API_KEY: 'bench', ANTHROPIC_API_KEY: '', ELEVENLABS_API_KEY: '', REPLICATE_API_TOKEN: '', GROQ_API_KEY: '',
}, 'Vimo escuchando');
const base = `http://127.0.0.1:${APP}`;
const api = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(`${m} ${u}: ${JSON.stringify(j)}`); return j; };
await api('PUT', '/api/settings', { free_only: 'off', llm_provider: 'gemini', image_provider: 'openai', tts_provider: 'openai', music_provider: 'local', image_concurrency: String(LAT.imageMax), resolution: '1080p' });

const ids = [];
for (let v = 0; v < VIDEOS; v++) {
  const p = await api('POST', '/api/projects', { title: `Bench ${v + 1}`, script, style_id: '2d-stickman', narration: { enabled: true, provider: 'openai', voice_id: 'alloy' }, music: { mode: 'generate', mood: 'historia' }, options: { aspect: '16:9', resolution: '1080p' } });
  ids.push(p.id);
}
const t0 = Date.now();
const finished = new Map();
for (const id of ids) await api('POST', `/api/projects/${id}/generate`, {});
while (finished.size < ids.length) {
  for (const id of ids) {
    if (finished.has(id)) continue;
    const p = await api('GET', `/api/projects/${id}`);
    if (['done', 'failed', 'canceled'].includes(p.status)) finished.set(id, { status: p.status, error: p.error, at: Date.now() - t0, scenes: p.scenes.length });
  }
  await new Promise(r => setTimeout(r, 200));
}
const db = new DatabaseSync(path.join(DATA, 'vimo.sqlite'));
const peak = (await (await fetch(`${mock}/__image_peak`)).json()).peak;
console.log(`\nVimo (${path.basename(ROOT)}) · ${VIDEOS} vídeo(s) de ${SCENES} escenas · latencias simuladas: LLM ${LAT.llm} ms, imagen ${LAT.image} ms (máx. ${LAT.imageMax} a la vez), voz ${LAT.tts} ms/frase`);
for (const id of ids) {
  const f = finished.get(id);
  const j = db.prepare('SELECT log, timings_json FROM jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1').get(id);
  console.log(`  ${id}: ${f.status} en ${(f.at / 1000).toFixed(1)} s (${f.scenes} escenas)${f.error ? ' — ' + f.error : ''}`);
  const line = j.log.split('\n').find(l => l.includes('⏱'));
  if (line) console.log('   ', line.replace(/^\[[^\]]+\] /, ''));
}
console.log(`  Tiempo total hasta tener ${VIDEOS === 1 ? 'el vídeo' : 'todos los vídeos'}: ${(Math.max(...[...finished.values()].map(f => f.at)) / 1000).toFixed(1)} s · imágenes simultáneas (pico): ${peak}`);
procs.forEach(p => p.kill());
fs.rmSync(DATA, { recursive: true, force: true });
process.exit(0);
