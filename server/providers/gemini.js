// Cliente mínimo de la API de Gemini (Google AI Studio).
// Si el modelo configurado ya no existe para tu clave, detecta automáticamente el más reciente disponible.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, UserError } from '../config.js';
import { fetchRetry } from './http.js';

export const mimeOf = f => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' }[path.extname(f).toLowerCase()] || 'application/octet-stream');
export const filePart = f => ({ inline_data: { mime_type: mimeOf(f), data: fs.readFileSync(f).toString('base64') } });

const resolved = {};
let modelList = null;

async function listModels() {
  if (modelList) return modelList;
  const names = [];
  let token = '';
  do {
    const res = await fetchRetry(`${cfg.geminiBase}/v1beta/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, { headers: { 'x-goog-api-key': cfg.geminiKey } }, { label: 'Gemini' });
    const data = await res.json();
    for (const m of data.models || []) if ((m.supportedGenerationMethods || []).includes('generateContent')) names.push(m.name.replace(/^models\//, ''));
    token = data.nextPageToken || '';
  } while (token);
  return (modelList = names);
}

const ver = n => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
const EXCLUDE = /tts|audio|live|embed|robotics|computer|thinking|exp|learnlm|gemma/;

/** Modelos candidatos ordenados de mejor a peor para cada tipo. */
export function rankModels(names, kind) {
  const tiers = kind === 'tts'
    ? [n => /tts/.test(n) && /flash/.test(n) && !/lite/.test(n),
       n => /tts/.test(n) && /gemini/.test(n)]
    : kind === 'image'
    ? [n => /image/.test(n) && /flash/.test(n) && !/lite|preview/.test(n),
       n => /image/.test(n) && /flash/.test(n),
       n => /image/.test(n) && /gemini/.test(n)]
    : [n => /^gemini-[\d.]+-flash$/.test(n),
       n => /gemini/.test(n) && /flash/.test(n) && !/image|lite/.test(n) && !EXCLUDE.test(n),
       n => /gemini/.test(n) && /flash-lite/.test(n) && !/image/.test(n) && !EXCLUDE.test(n),
       n => /gemini/.test(n) && !/image/.test(n) && !EXCLUDE.test(n)];
  const out = [];
  for (const t of tiers) {
    const c = names.filter(n => t(n) && !out.includes(n));
    c.sort((a, b) => ver(b) - ver(a) || a.length - b.length);
    out.push(...c);
  }
  return out;
}
export const pickModel = (names, kind) => rankModels(names, kind)[0] || null;

const BUSY = [429, 500, 502, 503, 504, 529];

async function call(model, body, retries = 3, skipStatuses = []) {
  return fetchRetry(`${cfg.geminiBase}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.geminiKey }, body: JSON.stringify(body),
  }, { label: 'Gemini', retries, skipStatuses });
}

/**
 * Un 429 puede ser temporal (límite por minuto: se espera y se reintenta) o definitivo
 * (cuota 0 en el plan gratuito, o cuota diaria agotada): en ese caso se marca quotaZero y se explica.
 */
function classifyQuota(e, kind) {
  const what = { image: 'imágenes', tts: 'voz' }[kind] || 'texto';
  const m = e.message;
  if (kind === 'image' && /limit:\s*0\b/i.test(m)) {
    console.log(`[gemini] sin cuota de ${what}: ${m.slice(0, 300)}`);
    Object.assign(e, { quotaZero: true, message: 'Tu clave de Gemini no tiene cuota gratuita para generar imágenes. Para crear imágenes con Gemini hay que activar la facturación (Billing) de tu proyecto en Google AI Studio (aistudio.google.com).' });
  } else if (/PerDay/i.test(m)) {
    console.log(`[gemini] cuota diaria agotada (${what}): ${m.slice(0, 300)}`);
    Object.assign(e, { quotaZero: true, message: `Se agotó la cuota diaria de Gemini para ${what}. Se renueva mañana, o puedes activar la facturación en Google AI Studio.` });
  }
}

export const currentTextModel = () => resolved.text || cfg.geminiTextModel;

/** kind: 'text' | 'image' | 'tts' */
export async function geminiGenerate(kind, body) {
  if (!cfg.geminiKey) throw new UserError('GEMINI_API_KEY no configurada');
  let model = resolved[kind] || { image: cfg.geminiImageModel, tts: cfg.geminiTtsModel }[kind] || cfg.geminiTextModel;
  let res;
  const tried = [];
  let cache = true; // un modelo retirado se sustituye para siempre; uno saturado solo para esta llamada
  for (;;) {
    tried.push(model);
    // Imágenes: los 429 los gestiona la cola de la producción (espera adaptativa), y nunca se cambia de modelo
    // por saturación para no romper la coherencia visual entre escenas.
    try { res = await call(model, body, kind === 'tts' ? 5 : kind === 'image' ? 1 : 3, kind === 'image' ? [429] : []); break; }
    catch (e) {
      const gone = e.status === 404 || (e.status === 400 && /model/i.test(e.message) && /not found|no longer available|not supported for generatecontent|unknown model|is not supported/i.test(e.message) && !/think/i.test(e.message));
      const busy = BUSY.includes(e.status);
      if (e.status === 429) classifyQuota(e, kind);
      if (kind === 'image' && !gone) throw e;
      if (!gone && !busy) throw e;
      let names = [];
      try { names = await listModels(); } catch { /* sin lista: no hay alternativa */ }
      const alt = rankModels(names, kind).find(n => !tried.includes(n));
      if (!alt || tried.length >= 4) {
        if (e.quotaZero) throw e;
        if (e.status === 429) throw new UserError(`Has alcanzado el límite de uso de Gemini para ${{ image: 'imágenes', tts: 'voz' }[kind] || 'texto'} (plan gratuito). Espera un rato (el límite por minuto se libera en ~1 minuto; el diario, al día siguiente) o activa la facturación en Google AI Studio.`, 429);
        if (busy) throw new Error(`Gemini está saturado ahora mismo (${e.status}). Es temporal: espera un minuto y vuelve a intentarlo.`);
        throw new Error(`El modelo de Gemini «${model}» no está disponible para tu clave y no se encontró otro de tipo ${{ image: 'imagen', tts: 'voz' }[kind] || 'texto'}. ${e.message}`);
      }
      console.log(`[gemini] «${model}» ${busy ? `saturado (${e.status})` : 'no disponible'} → probando «${alt}»`);
      if (busy) cache = false;
      model = alt;
    }
  }
  if (cache) resolved[kind] = model;
  const data = await res.json();
  const cand = data.candidates?.[0];
  if (!cand?.content?.parts?.length) {
    const why = data.promptFeedback?.blockReason || cand?.finishReason || 'respuesta vacía';
    throw new Error(`Gemini no devolvió contenido (${why})`);
  }
  return cand.content.parts.filter(p => !p.thought);
}

export const textOf = parts => parts.filter(p => p.text).map(p => p.text).join('');
export const inlineOf = parts => { const p = parts.filter(x => x.inlineData || x.inline_data).pop(); return p && (p.inlineData || p.inline_data); };
