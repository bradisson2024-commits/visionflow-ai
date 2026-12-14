// Cliente de Gemini (API nativa) con modo demo cuando no hay clave.
import { demoResponder } from './demo.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const config = {
  get key() { return process.env.GEMINI_API_KEY?.trim() || ''; },
  get textModel() { return process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash'; },
  get imageModel() { return process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image'; },
  get demo() { return !this.key; },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGemini(model, body, { retries = 4 } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    const res = await fetch(`${BASE}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.key },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const text = await res.text();
    lastErr = new Error(`Gemini ${res.status}: ${text.slice(0, 400)}`);
    // 429 = límite del nivel gratuito; 5xx = error temporal. Esperar y reintentar.
    if (res.status === 429 || res.status >= 500) {
      await sleep(Math.min(60000, 4000 * 2 ** i));
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

function textOf(data) {
  return (data.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || '')
    .join('');
}

export function parseJSON(text) {
  const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(clean); } catch {}
  const start = clean.search(/[\[{]/);
  const end = Math.max(clean.lastIndexOf('}'), clean.lastIndexOf(']'));
  if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1));
  throw new Error('La IA no devolvió JSON válido');
}

/** Pide una respuesta JSON. `task` identifica la tarea para el modo demo. */
export async function generateJSON(task, prompt, { system, temperature = 0.8 } = {}) {
  if (config.demo) return demoResponder(task, prompt);
  const data = await callGemini(config.textModel, {
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature, responseMimeType: 'application/json' },
  });
  return parseJSON(textOf(data));
}

/**
 * Pregunta con búsqueda en Google (grounding). Devuelve { json, sources }.
 * La búsqueda no admite responseMimeType JSON, así que se pide JSON en el texto.
 */
export async function searchJSON(task, prompt, { system } = {}) {
  if (config.demo) return { json: demoResponder(task, prompt), sources: [] };
  const data = await callGemini(config.textModel, {
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0.4 },
  });
  const chunks = data.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const sources = chunks
    .map((c) => c.web && { title: c.web.title, url: c.web.uri })
    .filter(Boolean);
  return { json: parseJSON(textOf(data)), sources };
}

/** Genera una imagen con Gemini. Devuelve un Buffer PNG/JPEG o null. */
export async function geminiImage(prompt, { aspect = '3:4' } = {}) {
  if (config.demo) return null;
  const data = await callGemini(config.imageModel, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: aspect },
    },
  }, { retries: 2 });
  const part = (data.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData);
  return part ? Buffer.from(part.inlineData.data, 'base64') : null;
}

/**
 * Lee el texto de una imagen con Gemini y comprueba que el título esté bien escrito.
 * Devuelve { ok, leido }.
 */
export async function verificarTitulo(buf, titulo) {
  if (config.demo) return { ok: true, leido: titulo };
  const mime = buf[0] === 0x89 ? 'image/png' : 'image/jpeg';
  const data = await callGemini(config.textModel, {
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: mime, data: buf.toString('base64') } },
      { text: `Lee el título principal de esta portada. ¿Dice exactamente "${titulo}", sin letras de más, sin letras que falten
y con los acentos correctos (se aceptan mayúsculas o minúsculas y saltos de línea)?
JSON: {"ok": true|false, "leido": "texto que ves"}` },
    ] }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json' },
  });
  return parseJSON(textOf(data));
}
