// Generación de imágenes. Proveedores: OpenAI (gpt-image-1), Google Gemini Image y Replicate (FLUX).
// Todos admiten imágenes de referencia de personajes para mantener la consistencia
// (OpenAI: /images/edits con varias imágenes; Gemini: imágenes en línea; Replicate: FLUX Kontext).
import fs from 'node:fs';
import path from 'node:path';
import { getSettings, setSettings, requireKey, getKey, suggestedGeminiModel, BASE_URLS } from '../settings.js';
import { json, buffer, request, ProviderError } from './http.js';
import { comfyImage } from './comfyui.js';

const OPENAI_SIZE = { '16:9': '1536x1024', '9:16': '1024x1536', '1:1': '1024x1024' };
const mime = p => (p.endsWith('.png') ? 'image/png' : p.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

async function openaiImage({ prompt, refs, aspect, signal }) {
  const s = getSettings();
  const key = requireKey('openai');
  let r;
  if (refs.length) {
    const fd = new FormData();
    fd.append('model', s.openai_image_model);
    fd.append('prompt', prompt);
    fd.append('size', OPENAI_SIZE[aspect] || '1536x1024');
    fd.append('quality', s.openai_image_quality);
    fd.append('n', '1');
    for (const p of refs.slice(0, 8)) fd.append('image[]', new Blob([fs.readFileSync(p)], { type: mime(p) }), path.basename(p));
    r = await json('OpenAI', `${BASE_URLS.openai}/v1/images/edits`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd }, { signal });
  } else {
    r = await json('OpenAI', `${BASE_URLS.openai}/v1/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: s.openai_image_model, prompt, size: OPENAI_SIZE[aspect] || '1536x1024', quality: s.openai_image_quality, n: 1 }),
    }, { signal });
  }
  const d = r.data?.[0];
  if (d?.b64_json) return Buffer.from(d.b64_json, 'base64');
  if (d?.url) return buffer('OpenAI', d.url, {}, { signal });
  throw new ProviderError('OpenAI', 0, 'no se recibió ninguna imagen');
}

async function geminiImage({ prompt, refs, aspect, signal }) {
  const s = getSettings();
  const parts = [{ text: prompt }];
  for (const p of refs.slice(0, 3)) parts.push({ inline_data: { mime_type: mime(p), data: fs.readFileSync(p).toString('base64') } });
  const call = model => json('Gemini', `${BASE_URLS.gemini}/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': requireKey('gemini'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect } } }),
  }, { signal });
  let r;
  try {
    try { r = await call(s.gemini_image_model); }
    catch (e) {
      // Modelo retirado: se usa el que recomienda Google y se guarda.
      const next = e.status === 404 && suggestedGeminiModel(e.message);
      if (!next || next === s.gemini_image_model) throw e;
      setSettings({ gemini_image_model: next });
      r = await call(next);
    }
  } catch (e) {
    if (e.status === 429 || /limit: 0|billing|FAILED_PRECONDITION/i.test(e.message)) {
      throw new ProviderError('Nano Banana (Gemini)', e.status, 'tu proyecto de Google no tiene facturación activa o se agotó la cuota. La generación de imágenes con Nano Banana por API requiere facturación: en aistudio.google.com/apikey pulsa «Configurar facturación» en tu proyecto. Detalle: ' + e.message.slice(0, 200));
    }
    throw e;
  }
  for (const part of r.candidates?.[0]?.content?.parts || []) {
    const inline = part.inlineData || part.inline_data;
    if (inline?.data) return Buffer.from(inline.data, 'base64');
  }
  throw new ProviderError('Gemini', 0, 'no se recibió ninguna imagen' + (r.candidates?.[0]?.finishReason ? ` (${r.candidates[0].finishReason})` : ''));
}

async function replicateImage({ prompt, refs, aspect, signal }) {
  const s = getSettings();
  const key = requireKey('replicate');
  const model = refs.length ? s.replicate_ref_model : s.replicate_model;
  const input = { prompt, aspect_ratio: aspect, output_format: 'png' };
  if (refs.length) input.input_image = `data:${mime(refs[0])};base64,${fs.readFileSync(refs[0]).toString('base64')}`;
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'wait=60' };
  let pred = await json('Replicate', `${BASE_URLS.replicate}/v1/models/${model}/predictions`, { method: 'POST', headers, body: JSON.stringify({ input }) }, { signal });
  const started = Date.now();
  while (['starting', 'processing'].includes(pred.status)) {
    if (Date.now() - started > 600_000) throw new ProviderError('Replicate', 0, 'tiempo de espera agotado');
    await new Promise(r => setTimeout(r, 2000));
    if (signal?.aborted) throw signal.reason;
    pred = await json('Replicate', pred.urls.get, { headers: { Authorization: `Bearer ${key}` } }, { signal });
  }
  if (pred.status !== 'succeeded') throw new ProviderError('Replicate', 0, pred.error || `estado ${pred.status}`);
  const url = Array.isArray(pred.output) ? pred.output[0] : pred.output;
  if (!url) throw new ProviderError('Replicate', 0, 'no se recibió ninguna imagen');
  return buffer('Replicate', url, {}, { signal });
}

// GRATIS Y LOCAL: ComfyUI. Usa un prompt compacto (los modelos de difusión leen mejor
// listas de rasgos que párrafos largos) y una semilla fija por proyecto para dar coherencia.
async function comfyuiProvider({ prompt, compact, negative, refs, aspect, seed, signal, onProgress }) {
  return comfyImage({ prompt: compact || prompt, negative, refs, aspect, seed, signal, onProgress });
}

// GRATIS EN LA NUBE: Pollinations (FLUX). Clave gratuita opcional (enter.pollinations.ai);
// sin clave se usa el acceso anónimo, más lento y con más límites. Las peticiones se hacen
// de una en una para respetar los límites del servicio gratuito.
const POLL_SIZE = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1024, 1024] };
let pollChain = Promise.resolve();
let pollLastStart = 0;
async function pollinationsImage({ prompt, compact, aspect, seed, signal, onProgress }) {
  const s = getSettings();
  const key = getKey('pollinations');
  const [w, h] = POLL_SIZE[aspect] || POLL_SIZE['16:9'];
  const text = (compact || prompt).replace(/\s+/g, ' ').slice(0, 1200);
  const q = new URLSearchParams({ width: String(w), height: String(h), model: s.pollinations_model || 'flux', nologo: 'true', private: 'true', enhance: 'false' });
  if (Number.isFinite(seed)) q.set('seed', String(seed));
  const url = key
    ? `${BASE_URLS.pollinations}/image/${encodeURIComponent(text)}?${q}`
    : `${BASE_URLS.pollinations_anon}/prompt/${encodeURIComponent(text)}?${q}`;
  const run = async () => {
    // Sin clave el servicio limita la frecuencia: se espera y se reintenta (hasta ~4 min) antes de rendirse.
    const waits = key ? [20, 45, 90] : [46, 46, 60, 90];
    for (let attempt = 0; ; attempt++) {
      onProgress?.(attempt ? `Pollinations ocupado, reintento ${attempt} de ${waits.length}…` : key ? 'Pollinations está generando…' : 'Pollinations sin clave (1 imagen cada 45 s; con clave gratuita es mucho más rápido)…');
      try {
        const res = await request('Pollinations', url, { headers: key ? { Authorization: `Bearer ${key}` } : {} }, { signal, retries: 2, timeoutMs: 180_000 });
        const type = res.headers.get('content-type') || '';
        const buf = Buffer.from(await res.arrayBuffer());
        if (!type.startsWith('image/') || buf.length < 2000) throw new ProviderError('Pollinations', 0, 'no devolvió una imagen: ' + buf.toString('utf8', 0, 200));
        return buf;
      } catch (e) {
        if (signal?.aborted) throw e;
        const limited = [401, 402, 403, 429].includes(e.status);
        if (limited && attempt < waits.length) { await new Promise(r => setTimeout(r, waits[attempt] * 1000)); continue; }
        if (limited) {
          throw new ProviderError('Pollinations', e.status, key
            ? 'se agotó la cuota gratuita por ahora o la clave fue rechazada. Espera un rato y pulsa «Reanudar» (lo ya generado se conserva), o revisa tu clave en enter.pollinations.ai.'
            : 'el acceso sin clave está limitado y no respondió tras varios intentos. Crea una clave GRATIS en enter.pollinations.ai, pégala en «Claves API → Pollinations» y pulsa «Reanudar».');
        }
        throw e;
      }
    }
  };
  if (key) return run(); // con clave: varias imágenes a la vez (según «Imágenes en paralelo»)
  // Sin clave: de una en una y como mucho 1 cada 45 s (límite del servicio). El intervalo se cuenta desde el INICIO
  // de la petición anterior: el tiempo que tarda en generarse ya cuenta, y tras la última imagen no se espera nada.
  const paced = async () => {
    const wait = pollLastStart + 46_000 - Date.now();
    if (wait > 0) {
      onProgress?.(`Pollinations sin clave: siguiente imagen en ${Math.ceil(wait / 1000)} s (límite del servicio; con clave gratuita no hay esta espera)…`);
      await new Promise((res, rej) => { const t = setTimeout(res, wait); signal?.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason || new Error('Cancelado')); }, { once: true }); });
    }
    pollLastStart = Date.now();
    return run();
  };
  const next = pollChain.then(paced, paced);
  pollChain = next.catch(() => {});
  return next;
}

const PROVIDERS = { openai: openaiImage, gemini: geminiImage, replicate: replicateImage, comfyui: comfyuiProvider, pollinations: pollinationsImage };

/**
 * Genera una imagen y la guarda en outPath. Devuelve outPath.
 * compact/negative/seed solo los usan los motores de difusión locales (ComfyUI).
 */
/** Cuántas imágenes se pueden pedir a la vez al proveedor actual (respetando sus límites reales). */
export function imageConcurrency() {
  const s = getSettings();
  if (s.image_provider === 'comfyui') return 1; // una GPU local procesa una imagen cada vez: más peticiones solo hacen cola
  if (s.image_provider === 'pollinations' && !getKey('pollinations')) return 1; // sin clave: 1 cada 45 s
  return Math.max(1, Number(s.image_concurrency) || 3);
}

export async function generateImage({ prompt, compact, negative, seed, refs = [], aspect = '16:9', outPath, signal, onProgress }) {
  const provider = getSettings().image_provider;
  const fn = PROVIDERS[provider];
  if (!fn) throw new Error('Proveedor de imágenes no válido: ' + provider);
  const buf = await fn({ prompt, compact, negative, seed, refs: refs.filter(p => p && fs.existsSync(p)), aspect, signal, onProgress });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath + '.part', buf);
  fs.renameSync(outPath + '.part', outPath);
  return outPath;
}
