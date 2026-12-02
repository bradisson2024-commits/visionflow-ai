import fs from 'node:fs';
import path from 'node:path';
import { cfg, providers, UserError } from '../config.js';
import { fetchRetry } from './http.js';
import { geminiGenerate, inlineOf, filePart } from './gemini.js';
import { AdaptiveLimiter } from '../queue.js';

// Solicitudes simultáneas máximas por proveedor (ajustables con IMAGE_CONCURRENCY). La cola empieza más abajo
// y sube sola mientras no haya errores 429; si aparecen, baja y espera lo que pide la API.
const MAX = { gemini: 6, openai: 4, fal: 8 };
const limiters = {};
export function imageLimiter() {
  const p = providers().image || 'none';
  const max = Number(process.env.IMAGE_CONCURRENCY) || MAX[p] || 4;
  return (limiters[p] ??= new AdaptiveLimiter({ name: `imágenes:${p}`, max, start: Math.min(max, Number(process.env.IMAGE_CONCURRENCY_START) || 4) }));
}

const SIZES = { '16:9': '1536x1024', '9:16': '1024x1536', '1:1': '1024x1024' };
const FAL_SIZES = { '16:9': 'landscape_16_9', '9:16': 'portrait_16_9', '1:1': 'square_hd' };
const FAL_RATIO = { '16:9': '16:9', '9:16': '9:16', '1:1': '1:1' };

const mime = f => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[path.extname(f).toLowerCase()] || 'image/png');

export function imageAvailable() { return !!providers().image; }

/**
 * Genera una imagen real y la guarda en `out` (png/jpg).
 * refs: imágenes de referencia (personaje) para mantener la identidad.
 */
export async function generateImage(opts) {
  return imageLimiter().run(() => generateImageOnce(opts));
}

async function generateImageOnce({ prompt, aspect = '16:9', refs = [], out, quality }) {
  const p = providers().image;
  if (!p) throw new UserError('No hay motor de imágenes configurado (GEMINI_API_KEY, OPENAI_API_KEY o FAL_KEY).', 503);
  refs = refs.filter(f => f && fs.existsSync(f));
  fs.mkdirSync(path.dirname(out), { recursive: true });

  if (p === 'gemini') {
    const text = refs.length
      ? `Using the attached image only as the identity reference for the character (same face, hair, body and outfit), create a NEW image: ${prompt}`
      : prompt;
    const parts = await geminiGenerate('image', {
      contents: [{ role: 'user', parts: [...refs.map(filePart), { text }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect } },
    });
    const img = inlineOf(parts);
    if (!img?.data) throw new Error('Gemini no devolvió ninguna imagen');
    fs.writeFileSync(out, Buffer.from(img.data, 'base64'));
    return out;
  }

  if (p === 'openai') {
    let res;
    if (refs.length) {
      const fd = new FormData();
      fd.append('model', cfg.openaiImageModel);
      fd.append('prompt', prompt.slice(0, 31000));
      fd.append('size', SIZES[aspect]);
      fd.append('quality', quality || cfg.openaiImageQuality);
      fd.append('n', '1');
      for (const f of refs) fd.append('image[]', new Blob([fs.readFileSync(f)], { type: mime(f) }), path.basename(f));
      res = await fetchRetry(`${cfg.openaiBase}/v1/images/edits`, { method: 'POST', headers: { authorization: `Bearer ${cfg.openaiKey}` }, body: fd }, { label: 'OpenAI Images', retries: 1, skipStatuses: [429] });
    } else {
      res = await fetchRetry(`${cfg.openaiBase}/v1/images/generations`, {
        method: 'POST', headers: { authorization: `Bearer ${cfg.openaiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: cfg.openaiImageModel, prompt: prompt.slice(0, 31000), size: SIZES[aspect], quality: quality || cfg.openaiImageQuality, n: 1 }),
      }, { label: 'OpenAI Images', retries: 1, skipStatuses: [429] });
    }
    const data = await res.json();
    const item = data.data?.[0];
    if (item?.b64_json) fs.writeFileSync(out, Buffer.from(item.b64_json, 'base64'));
    else if (item?.url) fs.writeFileSync(out, Buffer.from(await (await fetchRetry(item.url)).arrayBuffer()));
    else throw new Error('El motor de imágenes no devolvió ninguna imagen');
    return out;
  }

  // fal.ai
  const model = refs.length ? cfg.falEditModel : cfg.falImageModel;
  const body = refs.length
    ? { prompt, image_url: `data:${mime(refs[0])};base64,${fs.readFileSync(refs[0]).toString('base64')}`, aspect_ratio: FAL_RATIO[aspect], num_images: 1, output_format: 'png' }
    : { prompt, image_size: FAL_SIZES[aspect], num_images: 1, enable_safety_checker: true, output_format: 'png' };
  const res = await fetchRetry(`https://fal.run/${model}`, {
    method: 'POST', headers: { authorization: `Key ${cfg.falKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, { label: 'fal.ai', retries: 1, skipStatuses: [429] });
  const data = await res.json();
  const url = data.images?.[0]?.url;
  if (!url) throw new Error('fal.ai no devolvió ninguna imagen');
  if (url.startsWith('data:')) fs.writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
  else fs.writeFileSync(out, Buffer.from(await (await fetchRetry(url)).arrayBuffer()));
  return out;
}
