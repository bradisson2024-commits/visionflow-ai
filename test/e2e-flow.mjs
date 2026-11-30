// Prueba de la cadena completa del flujo de Vimo, a través de la API real del servidor:
//   Guion → 1 Voz → 2 Tiempos → 3 Escenas → 4 Prompts → 5 Imágenes → 6 Animación → 7 Ensamblado → 8 MP4
// REAL: Piper (voz en español, instalado desde GitHub), compositor de música, FFmpeg y todo Vimo.
// SIMULADO (test/mock-providers.mjs): la IA de guion (Gemini), ComfyUI imágenes y ComfyUI LTX-Video,
// porque el entorno de pruebas no tiene claves, ni GPU, ni acceso a Hugging Face.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, 'test', '.tmp-flow');
const CACHE = path.join(ROOT, 'test', '.cache');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(CACHE, { recursive: true });
if (!fs.existsSync(path.join(CACHE, 'es-mls_10246-low.onnx'))) {
  execFileSync('curl', ['-sSL', '-o', path.join(CACHE, 'v.tgz'), 'https://github.com/rhasspy/piper/releases/download/v0.0.2/voice-es-mls_10246-low.tar.gz']);
  execFileSync('tar', ['-xzf', path.join(CACHE, 'v.tgz'), '-C', CACHE]);
}
const MOCK = 5305, APP = 5304, M = `http://127.0.0.1:${MOCK}`;
const procs = [];
const start = (args, env, ready) => new Promise((res, rej) => {
  const p = spawn('node', args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p); let out = '';
  const on = d => { out += d; if (out.includes(ready)) res(p); };
  p.stdout.on('data', on); p.stderr.on('data', on); p.on('exit', c => rej(new Error('salió ' + c)));
});
const results = [];
const check = (n, ok, d = '') => { results.push(ok); console.log(`${ok ? '✔' : '✖'} ${n}${d ? ' — ' + d : ''}`); if (!ok) throw new Error(n); };
const SCRIPT = `Tomás se despertó a las tres de la mañana en su dormitorio. El reloj de la mesita marcaba la hora en rojo.

Salió a la calle bajo la lluvia, entre edificios oscuros y farolas encendidas. No había nadie.

En la estación, un anciano con un paraguas rojo le sonrió. Tomás sintió que lo conocía de toda la vida.`;
try {
  await start(['test/mock-providers.mjs'], { MOCK_PORT: String(MOCK), PIPER_VOICE_SRC: CACHE }, 'mock providers on');
  await start(['--disable-warning=ExperimentalWarning', 'server/src/index.js'], {
    PORT: String(APP), VIMO_DATA_DIR: path.join(TMP, 'data'), VIMO_GEMINI_BASE_URL: M, GEMINI_API_KEY: 'x', VIMO_PIPER_VOICES_URL: `${M}/piper-voices/`,
  }, 'Vimo escuchando');
  const B = `http://127.0.0.1:${APP}/api`;
  const call = (m, u, b) => fetch(B + u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());
  await call('PUT', '/settings', { llm_provider: 'gemini', image_provider: 'comfyui', comfyui_url: M, animation_provider: 'comfyui' });
  await call('POST', '/providers/piper/install');
  await call('POST', '/providers/piper/voices/es_ES-mls_10246-low');
  const p = await call('POST', '/projects', {
    title: 'La estación', style_id: '2d-stickman', script: SCRIPT,
    narration: { enabled: true, mode: 'tts', provider: 'piper', voice_id: 'es_ES-mls_10246-low', voice_name: 'mls' },
    music: { mode: 'generate', mood: 'misterio', volume: 0.2 }, options: { animate: 'all' },
  });
  await call('POST', `/projects/${p.id}/generate`);
  let pr; const t0 = Date.now();
  while (Date.now() - t0 < 600000) { await new Promise(r => setTimeout(r, 1500)); pr = await call('GET', `/projects/${p.id}`); if (!pr.job && ['done', 'failed'].includes(pr.status)) break; }
  check('Video completo generado', pr.status === 'done', pr.error || `${Math.round((Date.now() - t0) / 1000)} s`);
  const log = pr.last_job.log.join('\n');
  const order = ['Sintetizando voz', 'Transcribiendo audio', 'Dividiendo en escenas', 'Generando prompts', 'Generando imágenes', 'Generando animación', 'Ensamblando narración', 'Renderizando'];
  const at = k => log.indexOf(k);
  check('Las 8 etapas se ejecutaron', order.every(k => at('✓ ' + k) >= 0), order.map(k => at('✓ ' + k) >= 0 ? '✓' : '✗').join(''));
  // Motor en paralelo: voz y escenas a la vez; cada etapa empieza en cuanto tiene sus datos (dependencias reales).
  check('Dependencias respetadas: voz ∥ escenas → prompts → imágenes → animación; voz → narración por escena; todo → render',
    at('▶ Dividiendo en escenas') < at('✓ Sintetizando voz') // las escenas no esperan a la voz
    && at('✓ Dividiendo en escenas') < at('▶ Generando prompts') && at('▶ Generando imágenes') < at('▶ Generando animación')
    && at('✓ Sintetizando voz') < at('▶ Ensamblando narración')
    && ['✓ Generando imágenes', '✓ Generando animación', '✓ Ensamblando narración'].every(k => at('▶ Renderizando') > at(k)));
  // 1→2: la línea de tiempo son las frases sintetizadas, con tiempos crecientes.
  const tl = pr.timeline;
  check('1→2 Voz sintetizada frase a frase con tiempos exactos', tl.length === 6 && tl.every((s, i) => s.end > s.start && (i === 0 || s.start > tl[i - 1].end)), `${tl.length} frases, ${tl.at(-1).end.toFixed(1)} s`);
  // 2→3: las escenas se cortan en límites de frase y empiezan en el tiempo de su primera frase.
  check('2→3 Escenas cortadas en frases completas con sus tiempos', pr.scenes.every(s => tl.some(t => Math.abs(t.start - s.t_start) < 0.001 && s.narration.startsWith(t.text))), pr.scenes.map(s => s.t_start.toFixed(2)).join(', '));
  check('2→3 La narración de las escenas es el guion completo', pr.scenes.map(s => s.narration).join(' ') === SCRIPT.replace(/\s+/g, ' ').trim());
  // 3→4: cada prompt se escribió a partir de la narración de SU escena.
  check('3→4 Un prompt distinto por escena, basado en su narración', pr.scenes.every(s => s.image_prompt.includes(s.narration)) && new Set(pr.scenes.map(s => s.image_prompt)).size === pr.scenes.length);
  const calls = await fetch(M + '/__calls').then(r => r.json());
  // 4→5: el generador de imágenes recibió exactamente esos prompts con el estilo stickman.
  const img = calls.filter(c => c.provider === 'comfyui');
  check('4→5 Imágenes generadas con el prompt de cada escena + estilo stickman', pr.scenes.every(s => img.some(c => c.prompt.includes(s.image_prompt) && /stickman/.test(c.prompt))) && pr.scenes.every(s => s.image_url));
  // 5→6: LTX recibió la imagen de cada escena (subida a ComfyUI) y un flujo válido para su versión.
  const vids = calls.filter(c => c.provider === 'comfyui-ltx'), ups = calls.filter(c => c.provider === 'comfyui-upload');
  check('5→6 Animación LTX-Video por escena a partir de su imagen', vids.length === pr.scenes.length && ups.length === pr.scenes.length && vids.every(v => !v.errors.length && ups.some(u => u.name === v.image)), `${vids.length} clips, ${vids[0]?.size}, ${vids[0]?.frames} fotogramas`);
  check('5→6 Flujo adaptado a la versión de ComfyUI (entrada «strength» añadida)', vids.every(v => v.strength === 1));
  check('Cada escena tiene su clip animado', pr.scenes.every(s => s.video_url));
  // 6→7→8: el MP4 contiene los clips animados, la voz y la música, con la duración de la narración.
  const mp4 = path.join(TMP, 'data', 'media', decodeURIComponent(pr.video_url.split('?')[0].replace('/media/', '')));
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', mp4]));
  const dur = Number(probe.format.duration), expected = pr.scenes.reduce((a, s) => a + s.duration, 0);
  check('8 MP4 H.264 1920×1080 + AAC', probe.streams.some(s => s.codec_name === 'h264' && s.width === 1920) && probe.streams.some(s => s.codec_name === 'aac'));
  check('7 Duración = suma de escenas (voz sincronizada)', Math.abs(dur - expected) < 0.25, `${dur.toFixed(2)} s`);
  const clip = path.join(TMP, 'data', 'media', decodeURIComponent(pr.scenes[0].video_url.split('?')[0].replace('/media/', '')));
  const psnr = String(execFileSync('sh', ['-c', `ffmpeg -hide_banner -ss 1 -i "${mp4}" -ss 1 -i "${clip}" -filter_complex "[0:v]scale=832:480,format=yuv420p[x];[1:v]scale=832:480,format=yuv420p[y];[x][y]psnr" -frames:v 1 -f null - 2>&1 | grep -o 'average:[0-9.inf]*'`])).match(/average:([\d.]+|inf)/)?.[1];
  check('7 El video final muestra el clip animado (no la imagen fija)', Number(psnr) > 22, `PSNR ${psnr} dB`);
  const vol = Number(String(execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "${mp4}" -af volumedetect -vn -f null - 2>&1 | grep mean_volume`])).match(/(-?[\d.]+) dB/)[1]);
  check('7 Audio con voz y música', vol > -35, `${vol} dB`);
  fs.copyFileSync(mp4, path.join(TMP, 'resultado.mp4'));
  console.log(`\n${results.length}/${results.length} comprobaciones superadas.`);
  procs.forEach(p => p.kill()); process.exit(0);
} catch (e) { console.error('PRUEBA FALLIDA:', e.message); procs.forEach(p => p.kill()); process.exit(1); }
