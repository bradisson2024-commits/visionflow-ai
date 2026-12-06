async function req(method, url, body) {
  const isForm = body instanceof FormData;
  const r = await fetch(url, {
    method, credentials: 'same-origin',
    headers: body && !isForm ? { 'content-type': 'application/json' } : undefined,
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}
export const api = {
  get: u => req('GET', u), post: (u, b) => req('POST', u, b || {}), patch: (u, b) => req('PATCH', u, b), del: u => req('DELETE', u),
  upload: (u, file, extra = {}) => { const f = new FormData(); f.append('file', file); for (const [k, v] of Object.entries(extra)) f.append(k, v); return req('POST', u, f); },
};
export const fmtTime = ms => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
export const fmtNum = n => (n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} K` : String(n));
export const fmtDur = s => (s == null ? '—' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
export const fmtDate = d => (d ? new Date(d).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
