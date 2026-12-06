import fs from 'node:fs';
import { config } from '../config.js';
import { trackUsage } from '../db.js';

/**
 * Proveedores de imagen (se elige automáticamente el más rápido configurado):
 *  - fal:          FLUX.1 [schnell] en fal.ai, 4 pasos. De pago: ~0,003 USD por megapíxel.         FAL_KEY
 *  - cloudflare:   FLUX.1 [schnell] en Cloudflare Workers AI. Cuota GRATUITA diaria (10.000 neuronas). CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN
 *  - pollinations: con clave (POLLINATIONS_KEY) usa gen.pollinations.ai sin límite de 45 s.
 *                  Sin clave: API pública gratuita limitada por Pollinations a 1 imagen cada 45 s por IP
 *                  (lo informa su propia respuesta 402 FREE_LIMIT). La cola respeta ese límite: no es una espera inventada.
 */
const env = process.env;
export const cfAccount = () => env.CLOUDFLARE_ACCOUNT_ID || '';
export const cfToken = () => env.CLOUDFLARE_API_TOKEN || '';
export const pollKey = () => env.POLLINATIONS_KEY || '';

export function imageProvider() {
  if (config.imageProvider) return config.imageProvider;
  if (config.falKey) return 'fal';
  if (cfAccount() && cfToken()) return 'cloudflare';
  return pollKey() ? 'pollinations-key' : 'pollinations';
}
export const IMAGE_CONCURRENCY = { fal: 12, cloudflare: 12, 'pollinations-key': 8, pollinations: 1 };
export const imageConcurrency = () => config.imageConcurrency || IMAGE_CONCURRENCY[imageProvider()] || 4;
export const FAL_USD_PER_MP = 0.003;
export const PROVIDER_INFO = {
  fal: { name: 'fal.ai · FLUX.1 schnell', cost: '~0,003 USD por imagen (1024×576)', fast: true },
  cloudflare: { name: 'Cloudflare Workers AI · FLUX.1 schnell', cost: 'Gratis dentro de la cuota diaria de 10.000 neuronas', fast: true },
  'pollinations-key': { name: 'Pollinations (con clave)', cost: 'Según tu saldo de Pollinations', fast: true },
  pollinations: { name: 'Pollinations anónimo (gratis)', cost: 'Gratis · limitado a 1 imagen cada 45 s por IP', fast: false },
};

function checkImage(buf) {
  const jpg = buf[0] === 0xff && buf[1] === 0xd8, png = buf[0] === 0x89 && buf[1] === 0x50, webp = buf.slice(8, 12).toString() === 'WEBP';
  if (!(jpg || png || webp) || buf.length < 3000) throw new Error('El proveedor no devolvió una imagen válida');
  return jpg ? 'jpg' : png ? 'png' : 'webp';
}

async function fal({ prompt, width, height, seed, falSize }) {
  const r = await fetch(`${process.env.FAL_BASE_URL || 'https://fal.run'}/${config.falModel}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Key ${config.falKey}` },
    body: JSON.stringify({ prompt, image_size: falSize || { width, height }, num_inference_steps: 4, seed, num_images: 1, enable_safety_checker: true, sync_mode: true, output_format: 'jpeg' }),
    signal: AbortSignal.timeout(90000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`fal.ai ${r.status}: ${JSON.stringify(j.detail || j).slice(0, 200)}`), { fatal: [401, 403, 422].includes(r.status) });
  const img = j.images?.[0];
  if (!img?.url) throw new Error('fal.ai no devolvió imagen');
  const buf = img.url.startsWith('data:') ? Buffer.from(img.url.split(',')[1], 'base64') : Buffer.from(await (await fetch(img.url)).arrayBuffer());
  trackUsage('image', 'fal', FAL_USD_PER_MP * Math.max(1, Math.ceil(((img.width || width) * (img.height || height)) / 1e6)));
  return buf;
}

async function cloudflare({ prompt, seed }) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cfAccount()}/ai/run/@cf/black-forest-labs/flux-1-schnell`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfToken()}` },
    body: JSON.stringify({ prompt: prompt.slice(0, 2000), steps: 4, seed }),
    signal: AbortSignal.timeout(90000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.result?.image) throw Object.assign(new Error(`Cloudflare ${r.status}: ${JSON.stringify(j.errors || j).slice(0, 200)}`), { fatal: [401, 403].includes(r.status) });
  trackUsage('image', 'cloudflare', 0);
  return Buffer.from(j.result.image, 'base64');
}

// Pollinations anónimo: respeta el intervalo que exige el servicio (45 s por IP, o lo que indique "Retry after").
let nextAnonAt = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function pollinations({ prompt, width, height, seed, onWait }) {
  const p = encodeURIComponent(prompt.slice(0, 1400));
  const key = pollKey();
  for (let attempt = 0; attempt < 6; attempt++) {
    if (!key) {
      const wait = nextAnonAt - Date.now();
      if (wait > 0) { onWait?.(Math.ceil(wait / 1000)); await sleep(wait); }
    }
    const url = key
      ? `https://gen.pollinations.ai/image/${p}?model=flux&width=${width}&height=${height}&seed=${seed}&nologo=true&safe=true`
      : `https://image.pollinations.ai/prompt/${p}?width=${width}&height=${height}&seed=${seed}&model=flux&nologo=true&safe=true`;
    const r = await fetch(url, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(120000) });
    if (r.ok) {
      if (!key) nextAnonAt = Date.now() + 45000;
      trackUsage('image', key ? 'pollinations-key' : 'pollinations', 0);
      return Buffer.from(await r.arrayBuffer());
    }
    const body = await r.text().catch(() => '');
    const m = body.match(/Retry after (\d+)s/i);
    if ((r.status === 402 || r.status === 429 || r.status === 503) && !key) {
      nextAnonAt = Date.now() + (m ? Number(m[1]) + 1 : r.status === 503 ? 10 : 45) * 1000;
      continue;
    }
    throw new Error(`Pollinations ${r.status}: ${body.slice(0, 160)}`);
  }
  throw new Error('Pollinations sigue ocupado; reintenta más tarde o configura un proveedor rápido');
}

/** Genera una imagen y la guarda en `out`. Devuelve { provider, ms }. ms = tiempo real de generación (sin la espera de cuota). */
export async function generateImage({ prompt, width, height, seed, falSize, out, onWait }) {
  const provider = imageProvider();
  let waited = 0;
  const t = Date.now();
  const buf = provider === 'fal' ? await fal({ prompt, width, height, seed, falSize })
    : provider === 'cloudflare' ? await cloudflare({ prompt, seed })
      : await pollinations({ prompt, width, height, seed, onWait: s => { waited += s * 1000; onWait?.(s); } });
  checkImage(buf);
  fs.writeFileSync(out, buf);
  return { provider, ms: Date.now() - t, waitMs: waited };
}
