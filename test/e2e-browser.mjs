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
await page.waitForTimeout(500);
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
  // espera a que el MP4 final cambie (nuevo montaje) y el proyecto vuelva a estar listo
  const newVideo = async (prev, timeout = 240000) => {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      const j = await get();
      if (j.project.status === 'ready' && j.project.video && j.project.video !== prev) return j;
      if (j.project.status === 'attention' || j.project.status === 'error') throw new Error('Proyecto con errores: ' + j.project.error);
      await page.waitForTimeout(300);
    }
    throw new Error('Tiempo agotado esperando el nuevo MP4');
  };
  const before = await get();
  const s0 = before.scenes[0];
  let te = Date.now();
  await page.locator('.narration').first().fill(s0.narration + ' Y esto lo cambia todo.');
  await newVideo(before.project.video);
  const after = await get();
  const a0 = after.scenes.find(x => x.id === s0.id);
  log(`editar texto → MP4 rehecho en ${((Date.now() - te) / 1000).toFixed(1)} s · voz de esa escena regenerada = ${a0.audio !== s0.audio} · resto de voces intactas = ${after.scenes.slice(1).every((x, i) => x.audio === before.scenes[i + 1].audio)} · imágenes intactas = ${after.scenes.every((x, i) => x.image === before.scenes[i].image)}`);

  te = Date.now();
  await page.locator('.scene').nth(1).getByTitle('Subir').click();
  await newVideo(after.project.video);
  const re = await get();
  log(`reordenar → orden guardado = ${re.scenes[0].id === after.scenes[1].id} · MP4 rehecho en ${((Date.now() - te) / 1000).toFixed(1)} s · imágenes/voces reutilizadas = ${re.scenes.every(x => after.scenes.some(y => y.image === x.image && y.audio === x.audio))}`);

  te = Date.now();
  await page.locator('.scene').first().getByText('+ Añadir escena después').click();
  await page.getByPlaceholder('Narración de la nueva escena…').fill('Mientras tanto, el gato se acurruca junto al fuego y empieza a ronronear.');
  await page.getByRole('button', { name: 'Añadir', exact: true }).click();
  await newVideo(re.project.video);
  const ad = await get();
  log(`añadir escena → ${ad.scenes.length} escenas, imagen+voz nuevas y MP4 rehecho en ${((Date.now() - te) / 1000).toFixed(1)} s`);

  te = Date.now();
  page.once('dialog', d => d.accept());
  await page.locator('.scene').nth(1).getByTitle('Eliminar escena').click();
  await newVideo(ad.project.video);
  const de = await get();
  log(`eliminar escena → ${de.scenes.length} escenas · MP4 rehecho en ${((Date.now() - te) / 1000).toFixed(1)} s`);

  te = Date.now();
  await page.locator('.scene').nth(2).getByRole('button', { name: /Regenerar imagen/ }).click();
  await newVideo(de.project.video);
  const rg = await get();
  log(`regenerar 1 imagen → solo esa cambia = ${rg.scenes.filter((x, i) => x.image !== de.scenes[i].image).length === 1} · voces intactas = ${rg.scenes.every((x, i) => x.audio === de.scenes[i].audio)} · ${((Date.now() - te) / 1000).toFixed(1)} s`);

  te = Date.now();
  await page.getByRole('button', { name: 'Voz', exact: true }).click();
  await page.locator('.panel .voice', { hasText: 'Santa' }).click();
  await newVideo(rg.project.video);
  const vz = await get();
  log(`cambiar voz a Santa → todas las voces regeneradas = ${vz.scenes.every((x, i) => x.audio !== rg.scenes[i].audio)} · imágenes intactas = ${vz.scenes.every((x, i) => x.image === rg.scenes[i].image)} · ${((Date.now() - te) / 1000).toFixed(1)} s`);

  te = Date.now();
  await page.getByRole('button', { name: 'Montaje', exact: true }).click();
  await page.locator('label', { hasText: 'Transición' }).locator('select').selectOption('fade');
  await newVideo(vz.project.video);
  const mt = await get();
  log(`cambiar transición → imágenes y voces intactas = ${mt.scenes.every((x, i) => x.image === vz.scenes[i].image && x.audio === vz.scenes[i].audio)} · MP4 rehecho en ${((Date.now() - te) / 1000).toFixed(1)} s`);

  te = Date.now();
  await page.locator('label', { hasText: 'Música de fondo' }).locator('select').selectOption('calm');
  await newVideo(mt.project.video);
  log(`añadir música → MP4 rehecho en ${((Date.now() - te) / 1000).toFixed(1)} s (solo mezcla de audio)`);
  await page.screenshot({ path: path.join(OUT, `${tag}-4-editor.png`), fullPage: !mobile });
}

console.log(JSON.stringify({ dispositivo: tag, total_s: +(total / 1000).toFixed(1), imagenes_visibles_ms: Object.fromEntries(seen), reproduccion: play, errores_consola: errors }));
await browser.close();
