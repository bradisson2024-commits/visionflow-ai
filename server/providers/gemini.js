// Cliente mínimo de la API de Gemini (Google AI Studio).
import fs from 'node:fs';
import path from 'node:path';
import { cfg, UserError } from '../config.js';
import { fetchRetry } from './http.js';

export const mimeOf = f => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' }[path.extname(f).toLowerCase()] || 'application/octet-stream');
export const filePart = f => ({ inline_data: { mime_type: mimeOf(f), data: fs.readFileSync(f).toString('base64') } });

export async function geminiGenerate(model, body) {
  if (!cfg.geminiKey) throw new UserError('GEMINI_API_KEY no configurada');
  const res = await fetchRetry(`${cfg.geminiBase}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.geminiKey }, body: JSON.stringify(body),
  }, { label: 'Gemini' });
  const data = await res.json();
  const cand = data.candidates?.[0];
  if (!cand?.content?.parts?.length) {
    const why = data.promptFeedback?.blockReason || cand?.finishReason || 'respuesta vacía';
    throw new Error(`Gemini no devolvió contenido (${why})`);
  }
  return cand.content.parts;
}

export const textOf = parts => parts.filter(p => p.text && !p.thought).map(p => p.text).join('');
export const inlineOf = parts => parts.find(p => p.inlineData || p.inline_data)?.inlineData || parts.find(p => p.inline_data)?.inline_data;
