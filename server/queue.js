// Cola de trabajos asíncronos con concurrencia adaptativa por proveedor.
// · Nunca supera `max` solicitudes simultáneas.
// · Ante un 429 (límite de uso) reduce a la mitad las solicitudes simultáneas y respeta la espera que pide la API.
// · Tras varias respuestas correctas seguidas vuelve a subir de una en una hasta `max` (AIMD).

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class AdaptiveLimiter {
  constructor({ name, max = 4, start = max, min = 1 }) {
    this.name = name; this.max = max; this.min = min;
    this.limit = Math.max(min, Math.min(max, start));
    this.active = 0; this.peak = 0; this.okStreak = 0; this.cooldownUntil = 0;
    this.waiters = [];
    this.stats = { ok: 0, rateLimited: 0, failed: 0, totalMs: 0 };
  }

  async acquire() {
    for (;;) {
      const wait = this.cooldownUntil - Date.now();
      if (wait > 0) { await sleep(wait); continue; }
      if (this.active < this.limit) { this.active++; this.peak = Math.max(this.peak, this.active); return; }
      await new Promise(r => this.waiters.push(r));
    }
  }

  release() {
    this.active--;
    const w = this.waiters.shift();
    if (w) w();
  }

  onSuccess(ms) {
    this.stats.ok++; this.stats.totalMs += ms;
    if (++this.okStreak >= this.limit && this.limit < this.max) { this.limit++; this.okStreak = 0; this.wakeAll(); }
  }

  onRateLimit(retryAfterMs) {
    this.stats.rateLimited++; this.okStreak = 0;
    const before = this.limit;
    this.limit = Math.max(this.min, Math.floor(this.limit / 2));
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + Math.min(60e3, Math.max(1000, retryAfterMs || 5000)));
    if (before !== this.limit) console.log(`[${this.name}] límite de uso (429): ${before} → ${this.limit} simultáneas, pausa ${Math.round((this.cooldownUntil - Date.now()) / 1000)} s`);
  }

  wakeAll() { const ws = this.waiters.splice(0); ws.forEach(w => w()); }

  /** Ejecuta fn con un hueco del limitador, reintentando 429 y errores temporales. */
  async run(fn, { attempts = 8, isTransient = defaultTransient } = {}) {
    let lastErr;
    for (let a = 0; a < attempts; a++) {
      await this.acquire();
      const t0 = Date.now();
      let r, err;
      try { r = await fn(); } catch (e) { err = e; }
      this.release();
      if (!err) { this.onSuccess(Date.now() - t0); return r; }
      lastErr = err;
      if (err.status === 429 && !err.quotaZero) { this.onRateLimit(err.retryAfterMs); continue; }
      if (!isTransient(err)) break;
      await sleep(Math.min(20e3, 1500 * 2 ** a));
    }
    this.stats.failed++;
    throw lastErr;
  }

  snapshot() { return { name: this.name, limit: this.limit, max: this.max, active: this.active, peak: this.peak, ...this.stats, avgMs: this.stats.ok ? Math.round(this.stats.totalMs / this.stats.ok) : null }; }
}

const defaultTransient = e => !e.status || [408, 409, 425, 500, 502, 503, 504, 529].includes(e.status);

/** Ejecuta tareas con un máximo de `n` en paralelo, en orden de llegada. */
export async function mapPool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
