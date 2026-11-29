// E2E de Thumbnail Lab en Chromium: escritorio y móvil. Sube un vídeo real (FFmpeg), lo analiza, investiga YouTube,
// crea 3 miniaturas, edita una y descarga el archivo 1280×720. PostgreSQL, FFmpeg y cola reales; YouTube/Gemini dobles.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startFakes } from './fakes.js';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const SHOTS = process.env.E2E_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'cenit-tl-shots-'));
fs.mkdirSync(SHOTS, { recursive: true });
const ok = (m) => console.log('✓', m);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenit-tl-e2e-'));
const VIDEO = path.join(dir, 'El faro abandonado.mp4');
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=30', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', VIDEO]);

execFileSync('su', ['postgres', '-c', 'dropdb --if-exists cenit_tl_e2e; createdb cenit_tl_e2e']);
const fakes = await startFakes();
Object.assign(process.env, fakes.env, { DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/cenit_tl_e2e', LOCAL_JWT_SECRET: 'e2e', STORAGE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'cenit-tl-st-')) });
const { migrate } = await import('../server/db/migrate.js');
await migrate();
await import('../server/modules/thumbnails.js');
const { startWorker } = await import('../server/core/jobs.js');
const { buildApp } = await import('../server/app.js');
const app = await buildApp();
await app.listen({ port: 0, host: '127.0.0.1' });
await startWorker();
const BASE = `http://127.0.0.1:${app.server.address().port}`;

const browser = await chromium.launch();
const errors = [];
const watch = (page) => { page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); }); };
let pass = false;
try {
  // ------------------------------------------------------------ escritorio: flujo completo
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, acceptDownloads: true });
  watch(page);
  const shot = (n) => page.screenshot({ path: path.join(SHOTS, `${n}.png`), fullPage: true });
  const waitText = (t, timeout = 60000) => page.getByText(t, { exact: false }).first().waitFor({ timeout });
  await page.goto(BASE);
  await page.getByRole('button', { name: '¿No tienes cuenta? Crear una' }).click();
  await page.fill('input[type=email]', 'ana@ejemplo.com');
  await page.fill('input[type=password]', 'clave-segura-1');
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await page.locator('.nav a', { hasText: 'Thumbnail Lab' }).click();
  await waitText('SUBIR MI VÍDEO PARA ANALIZAR');
  await waitText('Formatos: MP4, MOV, M4V, WEBM');
  await shot('tl-01-inicio');
  ok('Thumbnail Lab en el menú, con el botón «SUBIR MI VÍDEO PARA ANALIZAR» y los límites visibles');

  // formato no válido → aviso, sin crear nada
  const bad = path.join(dir, 'notas.txt'); fs.writeFileSync(bad, 'hola');
  await page.getByTestId('video-input').setInputFiles(bad);
  await waitText('Formato no admitido');
  ok('Formato no admitido: se avisa antes de subir');

  await page.fill('textarea', 'Documental de misterio sobre un faro');
  await page.getByTestId('video-input').setInputFiles(VIDEO);
  await waitText('Vídeo subido y comprobado', 60000);
  await waitText('El faro abandonado.mp4');
  await waitText('0:30');
  await waitText('Vídeo cargado · sin analizar');
  assert.ok(await page.locator('video').count(), 'vista previa del vídeo');
  for (const b of ['▶ Iniciar análisis', 'Cambiar vídeo', 'Eliminar vídeo']) assert.ok(await page.getByRole('button', { name: b }).count(), b);
  assert.equal(await page.getByRole('button', { name: /CREAR MINIATURAS/ }).count(), 0, 'no se puede generar sin analizar');
  await shot('tl-02-video-subido');
  ok('Subida: nombre, duración, vista previa, estado y botones de análisis/cambiar/eliminar; sin botón de generar');

  await page.getByRole('button', { name: '▶ Iniciar análisis' }).click();
  await waitText('Informe de mi vídeo', 90000);
  await page.locator('.tl-strip .tl-frame').first().waitFor();
  await waitText('Qué se analizó');
  await waitText('fotogramas repartidos por todo el vídeo');
  await waitText('Narración transcrita completa');
  for (const t of ['Tema del vídeo', 'Idea principal', 'Emoción principal', 'Momentos visuales importantes', 'Mejor concepto para miniatura', 'Qué NO debería mostrar la miniatura', 'Texto recomendado', '¿QUIÉN LA APAGÓ?']) await waitText(t);
  assert.equal(await page.locator('.tl-moments').getByText('dragón').count(), 0, 'lo inventado no se muestra como momento');
  assert.equal(await page.locator('details').getByText('dragón').count(), 1, 'se informa de lo descartado');
  await shot('tl-03-informe');
  ok('Análisis real con progreso → informe completo con fotogramas en orden y la cobertura declarada');

  assert.equal(await page.locator('input[aria-label^="Búsqueda"]').first().inputValue(), 'misterio faro abandonado');
  await page.getByRole('button', { name: /BUSCAR REFERENCIAS EN YOUTUBE/ }).click();
  await waitText('Patrones encontrados', 90000);
  await waitText('no publica el CTR');
  await waitText('Haz de luz en la oscuridad');
  const refs = page.locator('.vcard a.thumb');
  assert.ok(await refs.count() >= 3);
  assert.match(await refs.first().getAttribute('href'), /^https:\/\/www\.youtube\.com\/watch\?v=/);
  assert.equal(await page.getByText('Volcanes').count(), 0, 'referencias no relacionadas descartadas');
  await shot('tl-04-youtube');
  ok('Investigación con búsquedas basadas en el vídeo: miniaturas de referencia enlazadas a YouTube y patrones');

  await page.getByRole('button', { name: /CREAR MINIATURAS BASADAS EN MI VÍDEO \+ YOUTUBE/ }).click();
  await page.locator('.tl-prop').nth(2).waitFor({ timeout: 90000 });
  for (const t of ['PROPUESTA 1 — MÁXIMA CURIOSIDAD', 'PROPUESTA 2 — MÁXIMO IMPACTO EMOCIONAL', 'PROPUESTA 3 — CONCEPTO VISUAL GANADOR', 'De mi vídeo', 'Inspiración de YouTube', 'Por qué llama la atención', 'Diferencias']) await waitText(t);
  assert.equal(await page.locator('.tl-prop .thumb img').count(), 3);
  await shot('tl-05-propuestas');
  ok('Tres propuestas distintas con imagen, concepto, escena real, patrones, motivo, texto y diferencias');

  await page.locator('.tl-prop').nth(1).getByRole('button', { name: 'Seleccionar y editar' }).click();
  await waitText('Editar y descargar — Propuesta 2');
  const ta = page.locator('.tl-controls textarea');
  await ta.fill('SOLA EN\nLA TORMENTA');
  await page.locator('.tl-controls .chip', { hasText: 'amarillo' }).click();
  const box = await page.locator('canvas.tl-canvas').boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.2); await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.8, { steps: 5 }); await page.mouse.up();
  await shot('tl-06-editor');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.getByRole('button', { name: /Descargar miniatura 1280 × 720/ }).click()]);
  const out = path.join(dir, 'descarga.jpg');
  await dl.saveAs(out);
  const s = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out], { encoding: 'utf8' })).streams[0];
  assert.deepEqual([s.width, s.height], [1280, 720]);
  assert.ok(fs.statSync(out).size < 2 * 1024 * 1024);
  assert.match(dl.suggestedFilename(), /1280x720\.jpg$/);
  await waitText('Miniatura 1280×720 descargada');
  ok(`Editar (texto, estilo, arrastrar) y descargar: ${dl.suggestedFilename()} a 1280×720`);

  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /VOLVER A GENERAR LAS 3 MINIATURAS/ }).click();
  await page.getByText('Tres propuestas listas').first().waitFor({ timeout: 90000 });
  ok('Volver a generar las miniaturas');

  // ------------------------------------------------------------ móvil: subir desde el teléfono y cancelar análisis
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  watch(m);
  await m.goto(BASE);
  await m.evaluate((t) => localStorage.setItem('cenit.token', t), await page.evaluate(() => localStorage.getItem('cenit.token')));
  await m.goto(`${BASE}/miniaturas`);
  await m.getByText('SUBIR MI VÍDEO PARA ANALIZAR').first().waitFor();
  const scrollW = await m.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(scrollW <= 400, `sin desplazamiento horizontal en móvil (${scrollW}px)`);
  await m.screenshot({ path: path.join(SHOTS, 'tl-07-movil-inicio.png'), fullPage: true });
  await m.getByTestId('video-input').setInputFiles(VIDEO);
  await m.getByText('Vídeo subido y comprobado').first().waitFor({ timeout: 60000 });
  await m.getByRole('button', { name: '▶ Iniciar análisis' }).click();
  await m.getByRole('button', { name: 'Cancelar' }).click();
  await m.getByText('Cancelado').first().waitFor({ timeout: 60000 });
  await m.getByRole('button', { name: '▶ Iniciar análisis' }).waitFor();
  await m.screenshot({ path: path.join(SHOTS, 'tl-08-movil-cancelado.png'), fullPage: true });
  ok('Móvil: subida desde el teléfono, análisis cancelable y el vídeo sigue cargado');

  // la lista conserva los vídeos
  await page.goto(`${BASE}/miniaturas`);
  await page.locator('.vcard').nth(1).waitFor();
  await shot('tl-09-lista');
  assert.deepEqual(errors, [], `errores en la consola: ${errors.join(' | ')}`);
  pass = true;
} catch (e) {
  console.error(e);
} finally {
  await browser.close();
  await app.close();
  fakes.server.close();
  const { closeDb } = await import('../server/db/index.js');
  await closeDb();
  console.log(pass ? `\nE2E Thumbnail Lab correcto. Capturas en ${SHOTS}` : '\nE2E Thumbnail Lab FALLÓ');
  process.exit(pass ? 0 : 1);
}
