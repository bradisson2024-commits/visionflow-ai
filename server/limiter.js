/** Semáforo de concurrencia con prioridad simple (menor número = antes). */
export function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= limiter.max || !queue.length) return;
    queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
    const job = queue.shift();
    active++;
    Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => { active--; next(); });
    next();
  };
  let seq = 0;
  const limiter = {
    max,
    run(fn, prio = 0) {
      return new Promise((resolve, reject) => { queue.push({ fn, resolve, reject, prio, seq: seq++ }); next(); });
    },
    get active() { return active; },
    get pending() { return queue.length; },
  };
  return limiter;
}

/** Deduplicación: si ya hay una tarea en curso con la misma clave, se reutiliza su promesa. */
export function createInflight() {
  const map = new Map();
  return (key, fn) => {
    if (map.has(key)) return map.get(key);
    const p = Promise.resolve().then(fn).finally(() => map.delete(key));
    map.set(key, p);
    return p;
  };
}

export async function retry(fn, { tries = 3, base = 700, onRetry } = {}) {
  let err;
  for (let i = 0; i < tries; i++) {
    try { return await fn(i); } catch (e) {
      err = e;
      if (e?.fatal || i === tries - 1) break;
      onRetry?.(e, i + 1);
      await new Promise(r => setTimeout(r, base * 2 ** i + Math.random() * 300));
    }
  }
  throw err;
}
