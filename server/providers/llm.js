import fs from 'node:fs';
import path from 'node:path';
import { cfg, providers, UserError } from '../config.js';
import { fetchRetry, extractJson } from './http.js';
import { geminiGenerate, textOf, filePart } from './gemini.js';

const mime = f => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[path.extname(f).toLowerCase()] || 'image/png');

/** Llama al modelo de texto configurado. images: rutas locales para visión. */
export async function complete({ system = '', prompt, maxTokens = 4000, temperature = 0.8, images = [] }) {
  const p = providers().llm;
  if (!p) throw new UserError('No hay proveedor de texto configurado (GEMINI_API_KEY, ANTHROPIC_API_KEY u OPENAI_API_KEY).', 503);
  if (p === 'gemini') {
    const parts = await geminiGenerate(cfg.geminiTextModel, {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: [{ role: 'user', parts: [...images.map(filePart), { text: prompt }] }],
      // Los modelos con razonamiento consumen tokens de salida al pensar: se deja margen.
      generationConfig: { temperature, maxOutputTokens: Math.min(65536, maxTokens + 8192) },
    });
    return textOf(parts);
  }
  if (p === 'anthropic') {
    const content = [
      ...images.map(f => ({ type: 'image', source: { type: 'base64', media_type: mime(f), data: fs.readFileSync(f).toString('base64') } })),
      { type: 'text', text: prompt },
    ];
    const res = await fetchRetry(`${cfg.anthropicBase}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.anthropicKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: cfg.anthropicModel, max_tokens: maxTokens, temperature, system, messages: [{ role: 'user', content }] }),
    }, { label: 'Anthropic' });
    const data = await res.json();
    return data.content.filter(b => b.type === 'text').map(b => b.text).join('');
  }
  const content = [
    { type: 'text', text: prompt },
    ...images.map(f => ({ type: 'image_url', image_url: { url: `data:${mime(f)};base64,${fs.readFileSync(f).toString('base64')}` } })),
  ];
  const res = await fetchRetry(`${cfg.openaiBase}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.openaiKey}` },
    body: JSON.stringify({
      model: cfg.openaiTextModel, max_completion_tokens: maxTokens, temperature,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content }],
    }),
  }, { label: 'OpenAI' });
  const data = await res.json();
  return data.choices[0].message.content || '';
}

export async function completeJson(opts) {
  let lastErr;
  for (let i = 0; i < 2; i++) {
    const text = await complete({ ...opts, temperature: opts.temperature ?? 0.6 });
    try { return extractJson(text); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
