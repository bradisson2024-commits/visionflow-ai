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

export function pickModel(names, kind) {
  let c;
  if (kind === 'image') {
    c = names.filter(n => /image/.test(n) && /flash/.test(n) && !/lite|preview/.test(n));
    if (!c.length) c = names.filter(n => /image/.test(n) && /flash/.test(n));
    if (!c.length) c = names.filter(n => /image/.test(n) && /gemini/.test(n));
  } else {
    c = names.filter(n => /^gemini-[\d.]+-flash$/.test(n));
    if (!c.length) c = names.filter(n => /gemini/.test(n) && /flash/.test(n) && !/image|lite/.test(n) && !EXCLUDE.test(n));
    if (!c.length) c = names.filter(n => /gemini/.test(n) && !/image/.test(n) && !EXCLUDE.test(n));
  }
  c.sort((a, b) => ver(b) - ver(a) || a.length - b.length);
  return c[0] || null;
}

async function call(model, body) {
  return fetchRetry(`${cfg.geminiBase}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.geminiKey }, body: JSON.stringify(body),
  }, { label: 'Gemini' });
}

/** kind: 'text' | 'image' */
export async function geminiGenerate(kind, body) {
  if (!cfg.geminiKey) throw new UserError('GEMINI_API_KEY no configurada');
  let model = resolved[kind] || (kind === 'image' ? cfg.geminiImageModel : cfg.geminiTextModel);
  let res;
  try { res = await call(model, body); }
  catch (e) {
    const gone = e.status === 404 || (e.status === 400 && /model/i.test(e.message));
    if (!gone) throw e;
    const alt = pickModel(await listModels(), kind);
    if (!alt || alt === model) throw new Error(`El modelo de Gemini «${model}» no está disponible para tu clave y no se encontró otro de tipo ${kind === 'image' ? 'imagen' : 'texto'}. ${e.message}`);
    console.log(`[gemini] «${model}» no disponible → usando «${alt}»`);
    model = alt;
    res = await call(model, body);
  }
  resolved[kind] = model;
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
