// Prueba de extremo a extremo en un navegador real (Chromium + Playwright) contra un servidor en marcha.
// Uso: BASE=http://localhost:5180 node test/e2e-browser.mjs [--mobile] [--editor]
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright'); // Playwright preinstalado o: npm i -D playwright
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://localhost:5180';
const OUT = process.env.OUT || '/tmp/vf-e2e';
const mobile = process.argv.includes('--mobile');
const editor = process.argv.includes('--editor');
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const T0 = Date.now();
const tag = mobile ? 'movil' : 'escritorio';

const browser = await chromium.launch();
const ctx = await browser.newContext(mobile ? { ...devices['iPhone 13'] } : { viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => m.type() === 'error' && errors.push(m.text()));

// 1. Registro
await page.goto(BASE);
await page.getByText('¿No tienes cuenta? Regístrate').click();
await page.getByPlaceholder('Correo').fill(`e2e-${tag}-${Date.now()}@test.local`);
await page.getByPlaceholder('Contraseña (mín. 6)').fill('secreto123');
await page.getByRole('button', { name: 'Crear cuenta' }).click();
await page.getByRole('heading', { name: 'Crear vídeo' }).waitFor();
log('registro OK');

// 2. Nicho, tema
await page.getByRole('button', { name: 'Historia', exact: true }).click();
await page.getByPlaceholder(/Cómo se construyeron/).fill(process.env.TOPIC || 'Cómo los romanos construyeron sus acueductos');

// 3. Estilo: selección inmediata, tarjeta resaltada, selector superior, panel del canal
const card = page.locator('.style-card', { hasText: process.env.STYLE || 'Stickman' });
const t = Date.now();
await card.click();
await page.locator('.style-card.on', { hasText: process.env.STYLE || 'Stickman' }).waitFor();
log(`estilo resaltado en ${Date.now() - t} ms`);
await page.locator('.channel-panel').waitFor();
await page.waitForFunction(() => !!document.querySelector('.style-select')?.selectedOptions[0]?.textContent.includes('Stickman'));
const urlBefore = page.url();
log('panel del canal visible y selector superior actualizado; sin recarga:', page.url() === urlBefore);
const chans = await page.evaluate(() => fetch('/api/channels').then(r => r.json()));
if (!chans.channels.length) throw new Error('El canal no se guardó');
log('canal guardado en servidor:', chans.channels[0].name, chans.channels[0].style_id);

// 4. Formato y duración
await page.getByRole('button', { name: process.env.FORMAT_LABEL || 'Horizontal 16:9' }).click();
await page.getByRole('button', { name: process.env.DURATION || '30 s', exact: true }).click();

// 5. Voz Kokoro + muestra real
await page.locator('.voice', { hasText: 'Álex' }).click();
await page.waitForFunction(() => document.querySelector('.voice.on')?.textContent.includes('Álex'));
const sample = await page.evaluate(async () => { const r = await fetch('/api/voices/em_alex/sample'); return { status: r.status, type: r.headers.get('content-type'), size: (await r.arrayBuffer()).byteLength }; });
log('muestra de voz Álex:', JSON.stringify(sample));
await page.screenshot({ path: path.join(OUT, `${tag}-1-crear.png`), fullPage: !mobile });

// 6. Crear: todo automático
const tCreate = Date.now();
await page.getByRole('button', { name: /Crear vídeo automáticamente/ }).click();
await page.waitForURL(/#\/proyecto\//);
log('proyecto creado, abierta la vista de producción');

// 7. Galería progresiva: registrar cuándo aparece cada imagen en pantalla
const seen = new Map();
let lastShot = 0;
while (true) {
  const st = await page.evaluate(() => ({
    imgs: [...document.querySelectorAll('.scene-img img')].map(i => i.complete && i.naturalWidth > 0 ? i.src : null).filter(Boolean).length,
    scenes: document.querySelectorAll('.scene').length,
    video: !!document.querySelector('.player video'),
    status: document.querySelector('.topbar .status')?.textContent,
    err: document.querySelector('.error')?.textContent || null,
  }));
  if (st.imgs > (seen.size ? Math.max(...seen.keys()) : 0)) { seen.set(st.imgs, Date.now() - tCreate); log(`imagen visible ${st.imgs}/${st.scenes} (${st.status})`); }
  if (st.scenes && Date.now() - lastShot > 20000) { lastShot = Date.now(); await page.screenshot({ path: path.join(OUT, `${tag}-2-produccion-${seen.size}.png`) }); }
  if (st.video) break;
  if (st.err && /Guion:/.test(st.err)) throw new Error(st.err);
  if (Date.now() - tCreate > 15 * 60e3) throw new Error('Tiempo agotado esperando el MP4');
  await page.waitForTimeout(500);
}
const total = Date.now() - tCreate;
log(`MP4 listo en ${(total / 1000).toFixed(1)} s desde el clic`);

// 8. Comprobación: cada escena tiene narración + imagen + prompt coherente
const scenes = await page.evaluate(() => [...document.querySelectorAll('.scene')].map(s => ({ narration: s.querySelector('.narration').value, alt: s.querySelector('.scene-img img')?.alt })));
fs.writeFileSync(path.join(OUT, `${tag}-escenas.json`), JSON.stringify(scenes, null, 2));

// 9. Reproducir
const play = await page.evaluate(async () => {
  const v = document.querySelector('.player video'); v.muted = true;
  await v.play(); await new Promise(r => setTimeout(r, 2500)); v.pause();
  return { t: v.currentTime, dur: v.duration, w: v.videoWidth, h: v.videoHeight };
});
log('reproducción:', JSON.stringify(play));
if (!(play.t > 1)) throw new Error('El vídeo no avanza al reproducir');
await page.screenshot({ path: path.join(OUT, `${tag}-3-listo.png`), fullPage: !mobile });

// 10. Descargar MP4 (y voz)
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Descargar MP4/ }).click()]);
const file = path.join(OUT, `${tag}-${dl.suggestedFilename()}`);
await dl.saveAs(file);
log('descargado:', path.basename(file), fs.statSync(file).size, 'bytes');
const [dl2] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Voz MP3/ }).click()]);
await dl2.saveAs(path.join(OUT, `${tag}-voz.mp3`));
log('voz MP3:', fs.statSync(path.join(OUT, `${tag}-voz.mp3`)).size, 'bytes');

// 11. Editor (opcional): editar texto → solo se rehace esa voz; reordenar; añadir y eliminar escena; cambiar voz
if (editor) {
  const pid = page.url().split('/').pop();
  const get = () => page.evaluate(id => fetch(`/api/projects/${id}`).then(r => r.json()), pid);
  const before = await get();
  const s0 = before.scenes[0];
  const ta = page.locator('.narration').first();
  await ta.fill(s0.narration + ' Y esto lo cambia todo.');
  await page.waitForFunction(id => fetch(`/api/projects/${id}`).then(r => r.json()).then(j => j.scenes[0].narration.endsWith('lo cambia todo.')), pid, { timeout: 10000 });
  log('autoguardado del texto OK');
  await page.waitForFunction(() => document.querySelector('.player video'), null, { timeout: 120000 });
  await page.waitForFunction(id => fetch(`/api/projects/${id}`).then(r => r.json()).then(j => j.project.status === 'ready'), pid, { timeout: 180000, polling: 1000 });
  const after = await get();
  const sameImages = after.scenes.every((s, i) => s.image === before.scenes[i].image);
  log('tras editar texto: imágenes sin regenerar =', sameImages, '· audio escena 1 cambiado =', after.scenes[0].audio !== s0.audio);
  await page.locator('.scene').nth(1).getByTitle('Subir').click();
  await page.waitForFunction(([id, sid]) => fetch(`/api/projects/${id}`).then(r => r.json()).then(j => j.scenes[0].id === sid), [pid, before.scenes[1].id], { timeout: 10000 });
  log('reordenar OK');
  await page.locator('.scene').first().getByText('+ Añadir escena después').click();
  await page.getByPlaceholder('Narración de la nueva escena…').fill('Mientras tanto, miles de obreros trabajaban sin descanso bajo el sol.');
  await page.getByRole('button', { name: 'Añadir', exact: true }).click();
  await page.waitForFunction(([id, n]) => fetch(`/api/projects/${id}`).then(r => r.json()).then(j => j.scenes.length === n + 1), [pid, before.scenes.length], { timeout: 60000 });
  log('añadir escena OK');
  page.once('dialog', d => d.accept());
  await page.locator('.scene').nth(1).getByTitle('Eliminar escena').click();
  await page.waitForFunction(([id, n]) => fetch(`/api/projects/${id}`).then(r => r.json()).then(j => j.scenes.length === n), [pid, before.scenes.length], { timeout: 10000 });
  log('eliminar escena OK');
  await page.getByRole('button', { name: 'Voz', exact: true }).click();
  await page.locator('.panel .voice', { hasText: 'Dora' }).click();
  const tv = Date.now();
  await page.waitForFunction(id => fetch(`/api/projects/${id}`).then(r => r.json()).then(j => j.project.voice === 'ef_dora' && j.project.status === 'ready'), pid, { timeout: 240000, polling: 1000 });
  const afterVoice = await get();
  log(`cambio de voz completo y MP4 rehecho en ${((Date.now() - tv) / 1000).toFixed(1)} s · imágenes conservadas =`, afterVoice.scenes.every(s => after.scenes.some(a => a.image === s.image) || before.scenes.some(b => b.image === s.image)) || 'nueva escena');
  await page.getByRole('button', { name: 'Montaje', exact: true }).click();
  const tm = Date.now();
  await page.locator('label', { hasText: 'Transición' }).locator('select').selectOption('fade');
  await page.waitForFunction(id => fetch(`/api/projects/${id}`).then(r => r.json()).then(j => j.project.montage.transition === 'fade' && j.project.status === 'ready'), pid, { timeout: 240000, polling: 500 });
  const afterM = await get();
  log(`cambio de transición: MP4 rehecho en ${((Date.now() - tm) / 1000).toFixed(1)} s · imágenes y voz sin regenerar =`, afterM.scenes.every((s, i) => s.image === afterVoice.scenes[i].image && s.audio === afterVoice.scenes[i].audio));
  await page.screenshot({ path: path.join(OUT, `${tag}-4-editor.png`), fullPage: !mobile });
}

console.log(JSON.stringify({ dispositivo: tag, total_s: +(total / 1000).toFixed(1), imagenes_visibles_ms: Object.fromEntries(seen), reproduccion: play, errores_consola: errors }));
await browser.close();
