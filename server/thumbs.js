import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';
import { generateImage, imageAvailable } from './providers/image.js';
import { makeThumb } from './montage.js';

const pending = new Map();
const failed = new Map();
const dir = () => path.join(cfg.dataDir, 'thumbs');

export const thumbFile = (kind, key) => path.join(dir(), `${kind}-${key.replace(/[^a-z0-9-]/gi, '')}.jpg`);

/** Genera (una vez) una miniatura real con el motor de imágenes y la cachea. */
export async function ensureThumb(kind, key, prompt, aspect = '16:9') {
  const out = thumbFile(kind, key);
  if (fs.existsSync(out)) return out;
  if (!imageAvailable()) return null;
  if (failed.has(out) && Date.now() - failed.get(out) < 10 * 60e3) return null;
  if (!pending.has(out)) {
    pending.set(out, (async () => {
      const png = out.replace(/\.jpg$/, '.png');
      await generateImage({ prompt, aspect, out: png, quality: 'low' });
      await makeThumb(png, out, 640);
      fs.rmSync(png, { force: true });
      return out;
    })().catch(e => { failed.set(out, Date.now()); console.error('[thumb]', e.message); return null; }).finally(() => pending.delete(out)));
  }
  return pending.get(out);
}

const esc = s => String(s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

/** Ilustración vectorial de reserva mientras no hay miniatura real generada. */
export function placeholderSvg(label, seed, accent = '#ff5a4e') {
  const h = hash(seed), hue = h % 360, hue2 = (hue + 40) % 360;
  const shapes = Array.from({ length: 6 }, (_, i) => {
    const x = (h >> i) % 640, y = (h >> (i + 3)) % 360, r = 30 + ((h >> (i + 5)) % 90);
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="hsl(${(hue + i * 25) % 360} 70% 60%)" opacity="0.18"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 45% 22%)"/><stop offset="1" stop-color="hsl(${hue2} 50% 10%)"/></linearGradient></defs>
<rect width="640" height="360" fill="url(#g)"/>${shapes}
<path d="M0 300 Q160 250 320 290 T640 270 V360 H0Z" fill="${accent}" opacity="0.18"/>
<text x="320" y="190" font-family="Inter, system-ui, sans-serif" font-size="30" font-weight="700" fill="#fff" fill-opacity="0.85" text-anchor="middle">${esc(label.slice(0, 34))}</text>
</svg>`;
}
