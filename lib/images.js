// Imágenes: Gemini -> Pollinations (respaldo) -> ilustración de relleno (SVG).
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

const extOf = (buf) => (buf.slice(0, 4).toString() === '<svg' ? 'svg' : buf[0] === 0x89 ? 'png' : 'jpg');

/**
 * Crea una imagen y la guarda en `dir/name.(png|jpg|svg)`. Devuelve el nombre del archivo.
 */
export async function makeImage(dir, name, prompt, { aspect = '1:1', hue = 200, label = '' } = {}) {
  const provider = (process.env.IMAGE_PROVIDER || 'gemini').toLowerCase();
  let buf = null, origen = '';
  const attempts = [];
  if (provider === 'gemini' && !config.demo) attempts.push(['', () => geminiImage(prompt, { aspect })]);
  if (provider === 'gemini' || provider === 'pollinations') {
    if (!config.demo || provider === 'pollinations') attempts.push(['.p', () => pollinations(prompt, aspect)]);
  }
  for (const [o, attempt] of attempts) {
    try { buf = await attempt(); if (buf) { origen = o; break; } } catch (e) { console.warn('[imagen]', e.message); }
  }
  if (!buf) buf = placeholder(label, aspect, hue);
  // ".p" = viene de Pollinations, que añade una franja con marca de agua abajo: se recorta al maquetar.
  const file = `${name}${origen}.${extOf(buf)}`;
  await fs.writeFile(path.join(dir, file), buf);
  return file;
}
