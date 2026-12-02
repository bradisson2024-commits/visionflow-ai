import fs from 'node:fs';
import path from 'node:path';
import { cfg, providers, UserError } from '../config.js';
import { fetchRetry, extractJson } from './http.js';
import { geminiGenerate, textOf, filePart, currentTextModel } from './gemini.js';
import { AdaptiveLimiter } from '../queue.js';

// Llamadas de texto simultáneas (planificación de escenas en paralelo, etc.).
export const textLimiter = new AdaptiveLimiter({ name: 'texto', max: Number(process.env.TEXT_CONCURRENCY) || 4 });

// Razonamiento reducido para tareas estructuradas (planificar escenas): mismo resultado, menos espera.
// Si el modelo no admite el parámetro, se desactiva automáticamente.
let thinkingOk = true;
function thinkingConfig(model) {
  if (!thinkingOk) return undefined;
  return /gemini-(\d+)/.test(model || '') && +RegExp.$1 >= 3 ? { thinkingLevel: 'low' } : { thinkingBudget: 0 };
}

const mime = f => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[path.extname(f).toLowerCase()] || 'image/png');

/** Llama al modelo de texto configurado. images: rutas locales para visión. */
export async function complete(opts) {
  return textLimiter.run(() => completeOnce(opts), { attempts: 4 });
}

async function completeOnce({ system = '', prompt, maxTokens = 4000, temperature = 0.8, images = [], fast = false }) {
  const p = providers().llm;
  if (!p) throw new UserError('No hay proveedor de texto configurado (GEMINI_API_KEY, ANTHROPIC_API_KEY u OPENAI_API_KEY).', 503);
  if (p === 'gemini') {
    const body = think => ({
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: [{ role: 'user', parts: [...images.map(filePart), { text: prompt }] }],
      // Los modelos con razonamiento consumen tokens de salida al pensar: se deja margen.
      generationConfig: { temperature, maxOutputTokens: Math.min(65536, maxTokens + 8192), ...(think ? { thinkingConfig: think } : {}) },
    });
    const think = fast ? thinkingConfig(currentTextModel()) : undefined;
    try { return textOf(await geminiGenerate('text', body(think))); }
    catch (e) {
      if (!think || e.status !== 400 || !/think/i.test(e.message)) throw e;
      console.log('[texto] el modelo no admite ajustar el razonamiento; se usa el modo normal');
      thinkingOk = false;
      return textOf(await geminiGenerate('text', body()));
    }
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
