// Prueba en navegador de: subtítulos (quemados + SRT), SEO con capítulos y miniaturas, sobre un proyecto existente.
// Uso: BASE=... EMAIL=... PASS=... PROJECT=... node test/e2e-publish.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const { chromium } = createRequire(import.meta.url)('playwright');
const { BASE = 'http://localhost:5180', EMAIL, PASS = 'secreto123', PROJECT, OUT = '/tmp/vf-e2e-pub' } = process.env;
fs.mkdirSync(OUT, { recursive: true });
const T0 = Date.now(); const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }); const page = await ctx.newPage();
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.goto(BASE);
await page.getByPlaceholder('Correo').fill(EMAIL); await page.getByPlaceholder('Contraseña (mín. 6)').fill(PASS);
await page.getByRole('button', { name: 'Entrar' }).click(); await page.getByRole('heading', { name: 'Crear vídeo' }).waitFor();
await page.goto(`${BASE}/#/proyecto/${PROJECT}`); await page.locator('.player video').waitFor();
const get = () => page.evaluate(id => fetch(`/api/projects/${id}`).then(r => r.json()), PROJECT);
const waitVideo = async prev => { for (let t = Date.now(); Date.now() - t < 300000;) { const j = await get(); if (j.project.status === 'ready' && j.project.video !== prev) return j; await page.waitForTimeout(300); } throw new Error('timeout'); };

// Subtítulos: centrados → solo se re-renderizan los segmentos (sin imágenes ni voz nuevas)
const before = await get();
await page.getByRole('button', { name: 'Montaje', exact: true }).click();
let t = Date.now();
await page.locator('label', { hasText: 'Subtítulos' }).locator('select').selectOption(process.env.SUBS || 'center');
const sub = await waitVideo(before.project.video);
log(`subtítulos ${process.env.SUBS || 'center'} → MP4 en ${((Date.now() - t) / 1000).toFixed(1)} s · imágenes y voz intactas = ${sub.scenes.every((s, i) => s.image === before.scenes[i].image && s.audio === before.scenes[i].audio)}`);
const vid = path.join(OUT, 'video.mp4');
const [d1] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Descargar MP4/ }).click()]); await d1.saveAs(vid);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '3', '-i', vid, '-frames:v', '1', '-vf', 'scale=640:-1', path.join(OUT, 'frame-subs.png')]);
const [d2] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Subtítulos SRT/ }).click()]);
const srt = path.join(OUT, 'subs.srt'); await d2.saveAs(srt);
log('SRT:', fs.readFileSync(srt, 'utf8').split('\n\n').length, 'bloques; primeros:\n' + fs.readFileSync(srt, 'utf8').split('\n\n').slice(0, 3).join('\n\n'));

// SEO
await page.getByRole('button', { name: 'Publicar', exact: true }).click();
const seoBefore = JSON.stringify((await get()).project.seo || null);
t = Date.now();
await page.getByRole('button', { name: /generar SEO/i }).click();
let seo;
for (const t1 = Date.now(); Date.now() - t1 < 240000; await page.waitForTimeout(300)) { const x = (await get()).project.seo; if (x && JSON.stringify(x) !== seoBefore) { seo = x; break; } }
if (!seo) throw new Error('SEO no generado');
await page.locator('.title-opt').first().waitFor();
log(`SEO en ${((Date.now() - t) / 1000).toFixed(1)} s: ${seo.titles.length} títulos, ${seo.tags.length} etiquetas, ${seo.chapters.length} capítulos`);
console.log(JSON.stringify({ titles: seo.titles, chapters: seo.chapters, thumbnail_texts: seo.thumbnail_texts, description: seo.description }, null, 1));

// Miniatura desde la escena 3
if (process.env.AI) await page.getByLabel(/Imagen NUEVA/).check(); else await page.locator('.pick').nth(2).click();
const thumbsBefore = (await get()).project.thumbs.length;
t = Date.now();
await page.getByRole('button', { name: /Crear miniatura/ }).click();
await page.waitForFunction(n => document.querySelectorAll('.thumb-item img').length > n || n >= 8, thumbsBefore, { timeout: 120000 });
log(`miniatura creada en ${((Date.now() - t) / 1000).toFixed(1)} s`);
const [d3] = await Promise.all([page.waitForEvent('download'), page.locator('.thumb-item a').first().click()]);
const th = path.join(OUT, 'thumb.jpg'); await d3.saveAs(th);
log('miniatura:', execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', th]).toString().trim());
await page.screenshot({ path: path.join(OUT, 'publicar.png'), fullPage: true });
log('errores consola:', JSON.stringify(errors));
await b.close();
