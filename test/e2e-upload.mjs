// Prueba del modo «Subir mi audio» → Whisper → escenas por tiempos → MP4.
// Whisper real necesita descargar su modelo de Hugging Face (bloqueado en el entorno de pruebas),
// así que se usa un whisper-cli de PRUEBA que devuelve, en el formato JSON real de whisper.cpp,
// los tiempos verdaderos de un audio generado por la prueba. Todo lo demás es real.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, 'test', '.tmp-upload');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
// Audio subido: 4 «frases» (tonos) con pausas reales entre ellas.
const SENT = [
  { text: 'Tomás salió de la oficina cuando ya era de noche.', d: 2.4 },
  { text: 'La calle estaba vacía y mojada por la lluvia.', d: 3.1 },
  { text: 'Caminó hasta la estación con las manos en los bolsillos.', d: 2.7 },
  { text: 'Allí esperó el último tren de la noche.', d: 2.2 },
];
const GAP = 0.5;
let t = 0;
const segs = SENT.map((s, i) => { const seg = { ...s, start: t, end: t + s.d }; t = seg.end + GAP; return seg; });
const total = segs.at(-1).end;
const parts = segs.map((s, i) => `sine=f=${300 + i * 80}:d=${s.d}[a${i}]`).join(';');
const sil = segs.slice(0, -1).map((_, i) => `anullsrc=r=44100:cl=mono,atrim=0:${GAP}[s${i}]`).join(';');
const order = segs.map((_, i) => `[a${i}]` + (i < segs.length - 1 ? `[s${i}]` : '')).join('');
const audio = path.join(TMP, 'mi_narracion.mp3');
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-filter_complex', `${parts};${sil};${order}concat=n=${segs.length * 2 - 1}:v=0:a=1,aresample=44100`, '-c:a', 'libmp3lame', audio]);
// whisper-cli de prueba: escribe el JSON con el mismo formato que whisper.cpp (-oj -of <base>).
const fakeBin = path.join(TMP, 'whisper-cli');
const json = { transcription: [
  { offsets: { from: 0, to: Math.round(segs[1].end * 1000) }, text: ` ${SENT[0].text} ${SENT[1].text}` },
  { offsets: { from: Math.round(segs[2].start * 1000), to: Math.round(segs[2].end * 1000) }, text: ` ${SENT[2].text}` },
  { offsets: { from: Math.round(segs[3].start * 1000), to: Math.round(segs[3].end * 1000) }, text: ` ${SENT[3].text}` },
] };
fs.writeFileSync(path.join(TMP, 'fake.json'), JSON.stringify(json));
fs.writeFileSync(fakeBin, `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-of" ] && OUT="$2"; shift; done\ncp "${path.join(TMP, 'fake.json')}" "$OUT.json"\necho "progress = 100%" 1>&2\n`);
fs.chmodSync(fakeBin, 0o755);
fs.mkdirSync(path.join(TMP, 'data', 'tools', 'whisper', 'models'), { recursive: true });
fs.writeFileSync(path.join(TMP, 'data', 'tools', 'whisper', 'models', 'ggml-base.bin'), 'modelo de prueba');

const MOCK = 5303, APP = 5302, M = `http://127.0.0.1:${MOCK}`;
const procs = [];
const start = (args, env, ready) => new Promise((res, rej) => {
  const p = spawn('node', args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p); let out = '';
  const on = d => { out += d; if (out.includes(ready)) res(p); };
  p.stdout.on('data', on); p.stderr.on('data', on); p.on('exit', c => rej(new Error('salió ' + c)));
});
const results = [];
const check = (n, ok, d = '') => { results.push(ok); console.log(`${ok ? '✔' : '✖'} ${n}${d ? ' — ' + d : ''}`); if (!ok) throw new Error(n); };
try {
  await start(['test/mock-providers.mjs'], { MOCK_PORT: String(MOCK) }, 'mock providers on');
  await start(['--disable-warning=ExperimentalWarning', 'server/src/index.js'], { PORT: String(APP), VIMO_DATA_DIR: path.join(TMP, 'data'), VIMO_GEMINI_BASE_URL: M, GEMINI_API_KEY: 'x', WHISPER_CLI: fakeBin }, 'Vimo escuchando');
  const B = `http://127.0.0.1:${APP}/api`;
  const call = (m, u, b) => fetch(B + u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());
  await call('PUT', '/settings', { llm_provider: 'gemini', image_provider: 'comfyui', comfyui_url: M });
  const p = await call('POST', '/projects', { title: 'Audio propio', style_id: '2d-stickman', script: '', music: { mode: 'none' } });
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(audio)], { type: 'audio/mpeg' }), 'mi_narracion.mp3');
  const up = await fetch(`${B}/projects/${p.id}/audio`, { method: 'POST', body: fd }).then(r => r.json());
  check('Audio subido y asociado al proyecto', up.narration.mode === 'upload' && Math.abs(up.narration.audio_duration - total) < 0.15, `${up.narration.audio_duration?.toFixed(2)} s`);
  await call('POST', `/projects/${p.id}/generate`);
  let pr; const t0 = Date.now();
  while (Date.now() - t0 < 180000) { await new Promise(r => setTimeout(r, 1000)); pr = await call('GET', `/projects/${p.id}`); if (!pr.job && ['done', 'failed'].includes(pr.status)) break; }
  check('Video terminado a partir del audio subido', pr.status === 'done', pr.error || '');
  const log = pr.last_job.log.join('\n');
  // Motor en paralelo: se comprueban las dependencias reales (lo que necesita datos de otra etapa empieza después de ella).
  const at = k => log.indexOf(k);
  check('Dependencias respetadas: transcripción → escenas → prompts; imágenes y narración por escena terminan antes del render',
    at('✓ Transcribiendo audio') >= 0 && at('✓ Transcribiendo audio') < at('▶ Dividiendo en escenas') && at('✓ Dividiendo en escenas') < at('▶ Generando prompts')
    && at('✓ Generando imágenes') >= 0 && at('✓ Ensamblando narración') >= 0 && at('▶ Renderizando') > at('✓ Generando imágenes') && at('▶ Renderizando') > at('✓ Ensamblando narración'));
  check('Texto obtenido de la transcripción (guion = lo que se dice)', pr.script.replace(/\s+/g, ' ') === SENT.map(s => s.text).join(' '));
  check('Frases con tiempos de la transcripción', pr.timeline.length === 4 && Math.abs(pr.timeline[1].start - segs[1].start) < 0.35 && Math.abs(pr.timeline[2].start - segs[2].start) < 0.01, pr.timeline.map(x => `${x.start.toFixed(2)}–${x.end.toFixed(2)}`).join(', '));
  check('Cada escena empieza donde empieza su frase en el audio', pr.scenes.every(s => s.t_start != null) && Math.abs(pr.scenes[1].t_start - segs[2].start) < 0.01, pr.scenes.map(s => s.t_start.toFixed(2)).join(', '));
  const mp4 = path.join(TMP, 'data', 'media', decodeURIComponent(pr.video_url.split('?')[0].replace('/media/', '')));
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString());
  check('Duración del video = duración del audio subido', Math.abs(dur - total) < 0.2, `${dur.toFixed(2)} s (audio ${total.toFixed(2)} s)`);
  check('Escena 2 dura exactamente su tramo del audio', Math.abs(pr.scenes[1].duration - (total - segs[2].start)) < 0.1, `${pr.scenes[1].duration.toFixed(2)} s`);
  console.log(`\n${results.length}/${results.length} comprobaciones superadas.`);
  procs.forEach(p => p.kill()); process.exit(0);
} catch (e) { console.error('PRUEBA FALLIDA:', e.message); procs.forEach(p => p.kill()); process.exit(1); }
