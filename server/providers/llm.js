import { config } from '../config.js';
import { retry } from '../limiter.js';
import { trackUsage } from '../db.js';

export const llmProvider = () => config.llmProvider || (config.geminiKey ? 'gemini' : 'pollinations');

async function gemini(messages, { json, temperature }) {
  const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  const contents = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiKey },
    body: JSON.stringify({
      systemInstruction: sys ? { parts: [{ text: sys }] } : undefined, contents,
      generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}), thinkingConfig: { thinkingBudget: 0 } },
    }),
    signal: AbortSignal.timeout(120000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Gemini ${r.status}: ${j.error?.message || ''}`), { fatal: r.status === 400 || r.status === 403 });
  return j.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
}

// Pollinations anónimo limita a 1 respuesta cada 45 s por IP (respuesta 402 FREE_LIMIT con "Retry after Ns").
// Se respeta el tiempo que indica el propio servicio; con POLLINATIONS_KEY no hay espera.
let nextTextAt = 0;
async function pollinations(messages, { json, temperature, attempt = 0, seed = 0 }) {
  const key = process.env.POLLINATIONS_KEY || '';
  for (let i = 0; i < 4; i++) {
    const wait = nextTextAt - Date.now();
    if (!key && wait > 0) await new Promise(r => setTimeout(r, wait));
    const r = await fetch(key ? 'https://gen.pollinations.ai/v1/chat/completions' : 'https://text.pollinations.ai/openai', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      // la semilla cambia en cada reintento: Pollinations cachea respuestas idénticas (también las defectuosas)
      body: JSON.stringify({ model: 'openai', messages, temperature, seed: (seed + attempt * 1009 + i * 31 + 7) % 2147483647, ...(json ? { response_format: { type: 'json_object' } } : {}) }),
      signal: AbortSignal.timeout(150000),
    });
    const text = await r.text();
    if (r.ok) { const j = JSON.parse(text); return j.choices?.[0]?.message?.content || ''; }
    const m = text.match(/Retry after (\d+)s/i);
    if (!key && (r.status === 402 || r.status === 429)) { nextTextAt = Date.now() + ((m ? Number(m[1]) : 45) + 1) * 1000; continue; }
    throw new Error(`Pollinations texto ${r.status}: ${text.slice(0, 200)}`);
  }
  throw new Error('Pollinations texto sigue limitado; configura GEMINI_API_KEY (gratis) o POLLINATIONS_KEY');
}
/** ¿Se pueden lanzar varias peticiones de texto a la vez? (no con Pollinations anónimo) */
export const llmParallel = () => llmProvider() === 'gemini' || !!process.env.POLLINATIONS_KEY;

export async function parseJson(text) {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s >= 0 && e > s) {
    const body = t.slice(s, e + 1);
    try { return JSON.parse(body); } catch {}
    // Reparaciones habituales: comas finales y saltos de línea dentro de cadenas
    const fixed = body.replace(/,\s*([}\]])/g, '$1').replace(/"([^"\\]*(?:\\.[^"\\]*)*)"/gs, m => m.replace(/\n/g, ' '));
    try { return JSON.parse(fixed); } catch (e) { if (process.env.LLM_DEBUG) (await import('node:fs')).writeFileSync(process.env.LLM_DEBUG, text); throw e; }
  }
  throw new Error('La IA no devolvió JSON válido');
}

/** Chat con el proveedor configurado. Con json:true devuelve el objeto ya parseado (reintenta si no es válido). */
export async function chat(messages, { json = false, temperature = 0.8, seed = 0 } = {}) {
  const prov = llmProvider();
  const fn = prov === 'gemini' ? gemini : pollinations;
  return retry(async attempt => {
    const out = await fn(messages, { json, temperature, attempt, seed });
    trackUsage('llm', prov, 0);
    return json ? await parseJson(out) : out;
  }, { tries: 3 });
}
