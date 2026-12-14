// Cliente de Gemini (API nativa) con modo demo cuando no hay clave.
import { demoResponder } from './demo.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const config = {
  get key() { return process.env.GEMINI_API_KEY?.trim() || ''; },
  get textModel() { return process.env.GEMINI_TEXT_MODEL?.trim() || 'gemini-3.5-flash-lite'; },
  get imageModel() { return process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-2.5-flash-image'; },
  get demo() { return !this.key; },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Google retira modelos con el tiempo. Si un modelo ya no existe (404), se busca uno que funcione
// y se recuerda el reemplazo mientras el programa esté abierto.
const reemplazos = new Map();
let modelosCache = null;

async function listarModelos() {
  if (modelosCache) return modelosCache;
  const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': config.key } });
  if (!res.ok) return [];
  const data = await res.json();
  modelosCache = (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => m.name.replace(/^models\//, ''));
  return modelosCache;
}

const versionDe = (n) => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);

async function buscarReemplazo(model, mensaje, excluir = new Set()) {
  // 1) Google suele decir qué modelo usar: "Please update your code to use models/XXX"
  const sugerido = mensaje.match(/use (?:models\/)?(gemini-[\w.-]+)/i)?.[1];
  const disponibles = await listarModelos();
  if (sugerido && !excluir.has(sugerido) && (!disponibles.length || disponibles.includes(sugerido))) return sugerido;
  // 2) Si no, el modelo más nuevo del mismo tipo (imágenes o texto)
  const esImagen = /image/.test(model);
  const candidatos = disponibles.filter((n) => n.startsWith('gemini-') && !/(tts|embedding|live|audio|aqa|preview-native)/.test(n))
    .filter((n) => (esImagen ? /image/.test(n) : !/image/.test(n) && /flash/.test(n)))
    .filter((n) => n !== model && !excluir.has(n))
    .sort((a, b) => versionDe(b) - versionDe(a) || a.length - b.length);
  return candidatos[0] || null;
}

async function callGemini(model, body, { retries = 4 } = {}) {
  let lastErr;
  let probados = 0;
  const usados = new Set([model]);
  for (let i = 0; i <= retries; i++) {
    const actual = reemplazos.get(model) || model;
    const res = await fetch(`${BASE}/models/${actual}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.key },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const text = await res.text();
    lastErr = new Error(`Gemini ${res.status}: ${text.slice(0, 400)}`);
    // 404 = el modelo ya no existe; 429 con "limit: 0" = el modelo no tiene cuota gratuita en esta cuenta.
    // En ambos casos se busca otro modelo y se reintenta.
    const sinCuota = res.status === 429 && /limit:\s*0\b/.test(text) && !body.tools;
    if ((res.status === 404 || sinCuota) && probados < 3) {
      probados++;
      usados.add(actual);
      const otro = await buscarReemplazo(actual, text, usados);
      if (otro && otro !== actual) {
        console.warn(`[gemini] El modelo ${actual} no está disponible; usando ${otro}. Puede fijarlo en .env.`);
        reemplazos.set(model, otro);
        i--; // no cuenta como reintento
        continue;
      }
    }
    // Sin cuota gratuita (limit: 0) esperar no sirve de nada: quien llama usa su plan B.
    if (res.status === 429 && /limit:\s*0\b/.test(text)) throw lastErr;
    // 429 = límite por minuto del nivel gratuito; 5xx = error temporal. Esperar lo que pida Google y reintentar.
    if (res.status === 429 || res.status >= 500) {
      const pide = Number(text.match(/"retryDelay":\s*"(\d+)s"/)?.[1] || 0) * 1000;
      await sleep(Math.min(60000, pide || 4000 * 2 ** i));
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

/** Modelo de texto que se está usando de verdad (tras un posible reemplazo). */
export const modeloTextoActual = () => reemplazos.get(config.textModel) || config.textModel;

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
  let data;
  try {
    data = await callGemini(config.textModel, {
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.4 },
    }, { retries: 1 });
  } catch (e) {
    // Plan B: la cuenta no permite la búsqueda en Google (o se agotó). Se responde sin búsqueda en vivo.
    if (!/Gemini (429|403|400)/.test(e.message)) throw e;
    console.warn('[gemini] Búsqueda en Google no disponible para esta clave; usando el conocimiento del modelo.');
    const json = await generateJSON(task, `${prompt}

IMPORTANTE: ahora NO tienes búsqueda en Google. Usa solo productos y tendencias que conozcas con seguridad.
No inventes URLs (escribe "sin dato") ni cifras exactas. Si no estás seguro de un dato, escribe "sin dato".`, { system, temperature: 0.4 });
    return { json, sources: [], sinBusqueda: true };
  }
  const chunks = data.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const sources = chunks
    .map((c) => c.web && { title: c.web.title, url: c.web.uri })
    .filter(Boolean);
  return { json: parseJSON(textOf(data)), sources };
}

/** Genera una imagen con Gemini. Devuelve un Buffer PNG/JPEG o null. */
let imagenGeminiNoDisponible = false;
export async function geminiImage(prompt, { aspect = '3:4' } = {}) {
  if (config.demo || imagenGeminiNoDisponible) return null;
  let data;
  try {
    data = await callGemini(config.imageModel, {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: aspect },
      },
    }, { retries: 2 });
  } catch (e) {
    // La clave gratuita no incluye imágenes de Gemini (o el modelo no existe): no se vuelve a intentar
    // en esta sesión y se usan fotos gratuitas (Pexels/Openverse).
    if (/Gemini (404|403)|limit:\s*0\b/.test(e.message)) {
      imagenGeminiNoDisponible = true;
      console.warn('[imagen] Su clave gratuita de Gemini no permite crear imágenes. Se usarán fotos gratuitas (Pexels/Openverse) para el resto de la sesión.');
      return null;
    }
    throw e;
  }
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
