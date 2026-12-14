// Imágenes del TEMA de cada ebook, en este orden:
//   1. Gemini Image (si la clave tiene acceso)        -> imagen generada por IA
//   2. Pexels (clave gratis, PEXELS_API_KEY)           -> foto profesional del tema
//   2b. Pixabay (clave gratis, PIXABAY_API_KEY)        -> foto profesional del tema
//   3. Openverse (sin clave, solo fotos CC0/dominio público) -> foto libre del tema
//   3b. Wikimedia Commons (sin clave, solo dominio público/CC0)
//   4. Pollinations                                    -> imagen generada (limitada, con marca de agua)
//   5. Relleno (SVG)                                    -> solo si todo lo anterior falla
import fs from 'node:fs/promises';
import path from 'node:path';
import { geminiImage, config } from './ai.js';

const SIZES = { '3:4': [768, 1024], '16:9': [1280, 720], '1:1': [1024, 1024], '4:3': [1024, 768] };

async function pollinations(prompt, aspect) {
  const [w, h] = SIZES[aspect] || SIZES['1:1'];
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}` +
    `?width=${w}&height=${h}&model=flux&nologo=true&seed=${Math.floor(Math.random() * 1e6)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (!res.ok) throw new Error(`Pollinations ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function placeholder(label, aspect, hue) {
  const [w, h] = SIZES[aspect] || SIZES['1:1'];
  const safe = String(label).replace(/[<&>"]/g, '').slice(0, 40);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="hsl(${hue},55%,22%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},60%,12%)"/>
  </linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <circle cx="${w * 0.72}" cy="${h * 0.3}" r="${Math.min(w, h) * 0.22}" fill="hsl(${hue},70%,55%)" opacity=".35"/>
  <circle cx="${w * 0.3}" cy="${h * 0.7}" r="${Math.min(w, h) * 0.3}" fill="hsl(${(hue + 40) % 360},70%,50%)" opacity=".2"/>
  <text x="50%" y="92%" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(w / 32)}" fill="#fff" opacity=".6">${safe}</text>
</svg>`);
}


// Fotos ya usadas en cada ebook, para no repetir la misma foto en dos sitios.
const usadas = new Map();
const yaUsada = (dir, url) => (usadas.get(dir) || new Set()).has(url);
const marcar = (dir, url) => { if (!usadas.has(dir)) usadas.set(dir, new Set()); usadas.get(dir).add(url); };
const orient = (aspect) => (aspect === '3:4' ? 'portrait' : aspect === '1:1' ? 'square' : 'landscape');

async function descargar(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'VisionFlow/0.1' } });
  if (!res.ok) throw new Error(`descarga ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function pexels(dir, query, aspect) {
  const key = process.env.PEXELS_API_KEY?.trim();
  if (!key || !query) return null;
  const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=${orient(aspect)}&per_page=15&locale=es-ES`;
  const res = await fetch(url, { headers: { Authorization: key }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Pexels ${res.status}`);
  const fotos = (await res.json()).photos || [];
  const foto = fotos.find((f) => !yaUsada(dir, f.src.original));
  if (!foto) return null;
  marcar(dir, foto.src.original);
  return descargar(aspect === '3:4' ? foto.src.portrait : foto.src.large2x);
}

async function pixabay(dir, query, aspect) {
  const key = process.env.PIXABAY_API_KEY?.trim();
  if (!key || !query) return null;
  const orientacion = aspect === '3:4' ? 'vertical' : aspect === '1:1' ? 'all' : 'horizontal';
  const url = `https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(query.slice(0, 100))}` +
    `&image_type=photo&orientation=${orientacion}&per_page=30&safesearch=true&min_width=1000`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Pixabay ${res.status}`);
  for (const f of (await res.json()).hits || []) {
    if (yaUsada(dir, f.largeImageURL)) continue;
    marcar(dir, f.largeImageURL);
    try { return await descargar(f.largeImageURL); } catch { /* probar la siguiente */ }
  }
  return null;
}

async function openverse(dir, query, aspect) {
  if (!query) return null;
  const ratio = aspect === '3:4' ? 'tall' : aspect === '1:1' ? 'square' : 'wide';
  const corta = query.split(/\s+/).slice(0, 2).join(' ');
  // Se prueba de más estricto a más amplio, para que casi siempre haya una foto real del tema
  const intentos = [
    `q=${encodeURIComponent(query)}&aspect_ratio=${ratio}`,
    `q=${encodeURIComponent(query)}`,
    `q=${encodeURIComponent(corta)}`,
  ];
  for (const q of intentos) {
    const url = `https://api.openverse.org/v1/images/?${q}&license=cc0,pdm&category=photograph&page_size=20`;
    const res = await fetch(url, { headers: { 'User-Agent': 'VisionFlow/0.1' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`Openverse ${res.status}`);
    const fotos = ((await res.json()).results || []).filter((f) => (f.width || 0) >= 800);
    for (const f of fotos) {
      if (yaUsada(dir, f.url)) continue;
      marcar(dir, f.url);
      try { return await descargar(f.url); } catch { /* probar la siguiente */ }
    }
  }
  return null;
}

/** Wikimedia Commons: fotos reales de dominio público o CC0 (sin clave). */
export function fotosCommons(json) {
  return Object.values(json?.query?.pages || {})
    .map((p) => ({ info: p.imageinfo?.[0], titulo: p.title }))
    .filter(({ info }) => info && (info.width || 0) >= 800 && /^image\/(jpeg|png)$/.test(info.mime || '') &&
      /public domain|^pd|cc0/i.test(info.extmetadata?.LicenseShortName?.value || ''))
    .map(({ info }) => info.thumburl || info.url);
}

async function commons(dir, query) {
  if (!query) return null;
  const url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6' +
    `&gsrlimit=25&gsrsearch=${encodeURIComponent(query + ' filetype:bitmap')}` +
    '&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1280';
  const res = await fetch(url, { headers: { 'User-Agent': 'VisionFlow/0.1 (creador de ebooks)' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Wikimedia ${res.status}`);
  for (const f of fotosCommons(await res.json())) {
    if (yaUsada(dir, f)) continue;
    marcar(dir, f);
    try { return await descargar(f); } catch { /* probar la siguiente */ }
  }
  return null;
}
const extOf = (buf) => (buf.slice(0, 4).toString() === '<svg' ? 'svg' : buf[0] === 0x89 ? 'png' : 'jpg');

/**
 * Crea una imagen del tema y la guarda en `dir/name.(png|jpg|svg)`. Devuelve el nombre del archivo.
 * `busqueda` = palabras para buscar la foto del tema (ej.: "tabby cat", "berry cake kitchen").
 * IMAGE_PROVIDER: auto (todo en orden) | gemini | fotos (solo Pexels/Openverse) | pollinations | none
 */
export async function makeImage(dir, name, prompt, { aspect = '1:1', hue = 200, label = '', busqueda = '' } = {}) {
  const provider = (process.env.IMAGE_PROVIDER || 'auto').toLowerCase();
  const todo = provider === 'auto';
  let buf = null, origen = '';
  const attempts = [];
  if ((todo || provider === 'gemini') && !config.demo) attempts.push(['', () => geminiImage(prompt, { aspect })]);
  if (todo || provider === 'fotos' || provider === 'gemini') {
    attempts.push(['', () => pexels(dir, busqueda, aspect)]);
    attempts.push(['', () => pixabay(dir, busqueda, aspect)]);
    attempts.push(['', () => openverse(dir, busqueda, aspect)]);
    attempts.push(['', () => commons(dir, busqueda)]);
  }
  if (todo || provider === 'pollinations') attempts.push(['.p', () => pollinations(prompt, aspect)]);
  for (const [o, attempt] of attempts) {
    try { buf = await attempt(); if (buf) { origen = o; break; } } catch (e) { console.warn('[imagen]', e.message); }
  }
  if (!buf) buf = placeholder(label, aspect, hue);
  // ".p" = viene de Pollinations, que añade una franja con marca de agua abajo: se recorta al maquetar.
  const file = `${name}${origen}.${extOf(buf)}`;
  await fs.writeFile(path.join(dir, file), buf);
  return file;
}
