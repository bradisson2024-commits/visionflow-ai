// Veo (Google, vía Gemini API): convierte la imagen de una escena en un clip animado.
// DE PAGO: Google cobra por segundo de video generado y requiere facturación activa en el
// proyecto de la clave de Gemini. Vimo solo lo usa en las escenas que el usuario elige.
import fs from 'node:fs';
import path from 'node:path';
import { getSettings, setSettings, requireKey, getKey, suggestedGeminiModel, BASE_URLS } from '../settings.js';
import { json, request, ProviderError } from './http.js';

const ASPECTS = { '16:9': '16:9', '9:16': '9:16', '1:1': '16:9' };
const mime = p => (p.endsWith('.png') ? 'image/png' : p.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

function friendly(e) {
  if (e.status === 429 || /limit: 0|billing|FAILED_PRECONDITION|PERMISSION_DENIED/i.test(e.message)) {
    return new ProviderError('Veo', e.status, 'Veo es de pago y tu proyecto de Google no tiene facturación activa (o se agotó la cuota). En aistudio.google.com/apikey pulsa «Configurar facturación». Detalle: ' + e.message.slice(0, 200));
  }
  return e;
}

/** Lista de modelos Veo disponibles para la clave (métodos predictLongRunning). */
export async function listVeoModels() {
  const r = await json('Gemini', `${BASE_URLS.gemini}/v1beta/models?pageSize=200`, { headers: { 'x-goog-api-key': getKey('gemini') || '' } }, { retries: 0, timeoutMs: 10000 });
  return (r.models || []).filter(m => /veo/i.test(m.name) && (m.supportedGenerationMethods || []).includes('predictLongRunning')).map(m => m.name.replace(/^models\//, '')).sort().reverse();
}

/**
 * Anima una imagen con Veo y guarda el MP4 en outPath.
 * onProgress(texto) recibe el estado real de la operación.
 */
export async function animateImage({ image, prompt, aspect = '16:9', outPath, signal, onProgress }) {
  const key = requireKey('gemini');
  const s = getSettings();
  const b64 = fs.readFileSync(image).toString('base64');
  // La documentación muestra dos formatos para la imagen inicial; se prueba uno y, si la API lo rechaza, el otro.
  const imageFormats = [
    { bytesBase64Encoded: b64, mimeType: mime(image) },
    { inlineData: { mimeType: mime(image), data: b64 } },
  ];
  const start = async (model, img) => json('Veo', `${BASE_URLS.gemini}/v1beta/models/${model}:predictLongRunning`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instances: [{ prompt, image: img }],
      parameters: { aspectRatio: ASPECTS[aspect] || '16:9', personGeneration: 'allow_adult' },
    }),
  }, { signal, retries: 1 });

  let model = s.veo_model, op;
  for (let f = 0; ; f++) {
    try { op = await start(model, imageFormats[f]); break; }
    catch (e) {
      const next = e.status === 404 && suggestedGeminiModel(e.message);
      if (next && next !== model) { model = next; setSettings({ veo_model: next }); f--; continue; }
      if (e.status === 400 && f + 1 < imageFormats.length && /image|inline|bytes|field|payload/i.test(e.message)) continue;
      throw friendly(e);
    }
  }
  if (!op?.name) throw new ProviderError('Veo', 0, 'no devolvió una operación: ' + JSON.stringify(op).slice(0, 200));

  // Espera real: se consulta la operación hasta que termina (normalmente 1–6 minutos).
  const t0 = Date.now();
  for (;;) {
    if (signal?.aborted) throw signal.reason || new Error('Cancelado');
    await new Promise(r => setTimeout(r, 8000));
    op = await json('Veo', `${BASE_URLS.gemini}/v1beta/${op.name}`, { headers: { 'x-goog-api-key': key } }, { signal, retries: 3 }).catch(e => { throw friendly(e); });
    if (op.done) break;
    onProgress?.(`Veo está animando… (${Math.round((Date.now() - t0) / 1000)} s)`);
    if (Date.now() - t0 > 20 * 60_000) throw new ProviderError('Veo', 0, 'la animación tardó más de 20 minutos.');
  }
  if (op.error) throw friendly(new ProviderError('Veo', op.error.code || 0, op.error.message || 'error desconocido'));
  const sample = op.response?.generateVideoResponse?.generatedSamples?.[0];
  const uri = sample?.video?.uri;
  if (!uri) {
    const why = op.response?.generateVideoResponse?.raiMediaFilteredReasons?.join(' ') || 'sin video en la respuesta';
    throw new ProviderError('Veo', 0, 'no generó el video: ' + why);
  }
  const res = await request('Veo', uri, { headers: { 'x-goog-api-key': key } }, { signal, retries: 2, timeoutMs: 300_000 });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(await res.arrayBuffer()));
  return outPath;
}
