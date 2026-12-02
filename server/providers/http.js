// fetch con reintentos para errores transitorios (429, 5xx, red).
/** Espera (ms) que pide la API: cabecera Retry-After o RetryInfo.retryDelay de Google. */
export function retryAfterOf(res, body) {
  const h = res?.headers?.get?.('retry-after');
  if (h && !isNaN(+h)) return +h * 1000;
  const m = String(body || '').match(/"retryDelay"\s*:\s*"([\d.]+)s"/);
  return m ? Math.ceil(+m[1] * 1000) : null;
}

// skipStatuses: códigos que no se reintentan aquí (los gestiona el llamador, p. ej. una cola con límite de uso).
export async function fetchRetry(url, opts = {}, { retries = 3, label = 'API', skipStatuses = [] } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, opts);
      if (res.ok) return res;
      const body = await res.text().catch(() => '');
      const err = new Error(`${label} ${res.status}: ${body.slice(0, 500)}`);
      err.status = res.status;
      err.retryAfterMs = retryAfterOf(res, body);
      if (skipStatuses.includes(res.status)) throw Object.assign(err, { final: true });
      if (![408, 409, 425, 429, 500, 502, 503, 504, 529].includes(res.status)) throw err;
      lastErr = err;
    } catch (e) {
      if (e.final) throw e;
      if (e.status && ![408, 409, 425, 429, 500, 502, 503, 504, 529].includes(e.status)) throw e;
      lastErr = e.status ? e : new Error(`${label}: no se pudo conectar (${e.cause?.code || e.message})`);
    }
    if (attempt < retries) await new Promise(r => setTimeout(r, Math.max(1500 * 2 ** attempt, Math.min(30e3, lastErr?.retryAfterMs || 0))));
  }
  throw lastErr;
}

export function extractJson(text) {
  const s = String(text).replace(/```(?:json)?/gi, '');
  const starts = [s.indexOf('{'), s.indexOf('[')].filter(i => i >= 0);
  if (!starts.length) throw new Error('La IA no devolvió JSON');
  const start = Math.min(...starts);
  const open = s[start], close = open === '{' ? '}' : ']';
  const end = s.lastIndexOf(close);
  return JSON.parse(s.slice(start, end + 1));
}
