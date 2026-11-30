// Prueba de la integración con Veo (simulada: test/mock-providers.mjs imita la API de Gemini/Veo,
// incluido el rechazo de un formato de imagen para comprobar el cambio automático al otro).
// Verifica: etapa «Animando escenas», envío de la imagen de la escena, descarga del clip y su uso en el MP4.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, 'test', '.tmp-veo');
fs.rmSync(TMP, { recursive: true, force: true });
const MOCK = 5299, APP = 5298, M = `http://127.0.0.1:${MOCK}`;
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
  await start(['--disable-warning=ExperimentalWarning', 'server/src/index.js'], { PORT: String(APP), VIMO_DATA_DIR: path.join(TMP, 'data'), VIMO_GEMINI_BASE_URL: M, GEMINI_API_KEY: 'x' }, 'Vimo escuchando');
  const B = `http://127.0.0.1:${APP}/api`;
  const call = (m, u, b) => fetch(B + u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());
  await call('PUT', '/settings', { free_only: 'off', animation_provider: 'veo', llm_provider: 'gemini', image_provider: 'comfyui', comfyui_url: M });
  const p = await call('POST', '/projects', {
    title: 'Veo', style_id: '2d-stickman', script: 'Tomás salió de la oficina de noche. La calle estaba vacía. Caminó hasta la estación. Allí esperó el último tren.',
    narration: { enabled: false }, music: { mode: 'none' }, options: { animate: 'first' },
  });
  await call('POST', `/projects/${p.id}/generate`);
  let pr; const t0 = Date.now();
  while (Date.now() - t0 < 180000) { await new Promise(r => setTimeout(r, 1000)); pr = await call('GET', `/projects/${p.id}`); if (!pr.job && ['done', 'failed'].includes(pr.status)) break; }
  check('Video terminado con Veo activado', pr.status === 'done', pr.error || '');
  check('Etapa «Animando escenas» ejecutada', pr.last_job.log.some(l => l.includes('Generando animación (Veo)')) && pr.last_job.log.some(l => l.includes('Escena 1 animada (Veo)')));
  const calls = (await fetch(M + '/__calls').then(r => r.json())).filter(c => c.provider === 'veo');
  check('Veo recibió la imagen de la escena (cambio automático de formato tras el rechazo)', calls.length === 2 && calls[0].format === 'bytes' && calls[1].format === 'inline', calls.map(c => c.format).join(' → '));
  check('Prompt de animación con la escena y el estilo', calls[1].prompt.includes(pr.scenes[0].image_prompt) && /same art style/.test(calls[1].prompt));
  check('Solo se animó la primera escena', !!pr.scenes[0].video_url && pr.scenes.slice(1).every(s => !s.video_url));
  const mp4 = path.join(TMP, 'data', 'media', decodeURIComponent(pr.video_url.split('?')[0].replace('/media/', '')));
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString());
  const expected = pr.scenes.reduce((a, s) => a + s.duration, 0);
  check('Duración del MP4 = suma de escenas', Math.abs(dur - expected) < 0.25, `${dur.toFixed(2)} s`);
  // El fotograma del video final en t=1 s debe coincidir con el clip de Veo en ese instante (PSNR alto),
  // y no con la imagen fija de la escena.
  const clip = path.join(TMP, 'data', 'media', decodeURIComponent(pr.scenes[0].video_url.split('?')[0].replace('/media/', '')));
  const img = path.join(TMP, 'data', 'media', decodeURIComponent(pr.scenes[0].image_url.split('?')[0].replace('/media/', '')));
  const psnr = (a, b, ta, tb) => Number((String(execFileSync('sh', ['-c',
    `ffmpeg -hide_banner -ss ${ta} -i "${a}" ${tb == null ? '-loop 1' : `-ss ${tb}`} -i "${b}" -filter_complex "[0:v]scale=1920:1080,format=yuv420p[x];[1:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,format=yuv420p[y];[x][y]psnr" -frames:v 1 -f null - 2>&1 | grep -o 'average:[0-9.inf]*'`])).match(/average:([\d.]+|inf)/) || [])[1] || 0);
  const vsClip = psnr(mp4, clip, 1, 1), vsImage = psnr(mp4, img, 1, null);
  check('El clip animado de Veo aparece en el video final', vsClip > 25 && vsClip > vsImage + 5, `PSNR con el clip de Veo ${vsClip.toFixed(1)} dB, con la imagen fija ${vsImage.toFixed(1)} dB`);
  // Regenerar animación de una escena concreta.
  await call('POST', `/projects/${p.id}/scenes/${pr.scenes[0].id}/video`);
  let again; for (let i = 0; i < 60; i++) { await new Promise(r => setTimeout(r, 500)); again = await call('GET', `/projects/${p.id}`); if (!again.job) break; }
  check('Volver a animar una escena concreta', again.status === 'outdated');
  console.log(`\n${results.length}/${results.length} comprobaciones superadas.`);
  procs.forEach(p => p.kill()); process.exit(0);
} catch (e) { console.error('PRUEBA FALLIDA:', e.message); procs.forEach(p => p.kill()); process.exit(1); }
