// Planificador de trabajadores compartido por TODOS los videos en producción.
//
// - Concurrencia limitada: nunca se superan N tareas a la vez de un mismo recurso (proveedor de imágenes,
//   CPU para FFmpeg, animación…), aunque haya varios videos generándose.
// - Reparto justo: las tareas pendientes se sirven por turnos entre proyectos (round-robin), así un video
//   largo no monopoliza el proveedor mientras otro espera.
// - Adaptativo: si el proveedor responde «demasiadas peticiones» (429), se baja un trabajador; tras varias
//   respuestas correctas seguidas se vuelve a subir hasta el máximo configurado.
// - En cuanto una tarea termina, su hueco se da inmediatamente a la siguiente pendiente (sin esperar a las demás).
import os from 'node:os';

export class Limiter {
  constructor(name, max) {
    this.name = name;
    this.max = Math.max(1, max);
    this.limit = this.max;
    this.active = 0;
    this.queues = new Map(); // owner → [tarea]
    this.order = [];         // turno de proyectos
    this.okStreak = 0;
  }

  /** Cambia el máximo (p. ej. al cambiar «Imágenes en paralelo» o de proveedor). */
  setMax(n) {
    this.max = Math.max(1, Number(n) || 1);
    this.limit = Math.min(Math.max(1, this.limit), this.max);
    if (this.limit < this.max && this.active === 0) this.limit = this.max;
    this.drain();
  }

  get pending() { let n = 0; for (const q of this.queues.values()) n += q.length; return n; }

  /** Ejecuta fn cuando haya un trabajador libre. owner = proyecto (para el reparto por turnos). */
  run(owner, fn, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason || new Error('Cancelado'));
    return new Promise((resolve, reject) => {
      const task = { fn, resolve, reject };
      if (!this.queues.has(owner)) { this.queues.set(owner, []); this.order.push(owner); }
      this.queues.get(owner).push(task);
      signal?.addEventListener('abort', () => {
        const q = this.queues.get(owner);
        const i = q ? q.indexOf(task) : -1;
        if (i >= 0) { q.splice(i, 1); reject(signal.reason || new Error('Cancelado')); }
      }, { once: true });
      this.drain();
    });
  }

  next() {
    for (let n = this.order.length; n > 0; n--) {
      const owner = this.order.shift();
      const q = this.queues.get(owner);
      if (q?.length) { this.order.push(owner); return q.shift(); }
      this.queues.delete(owner);
    }
    return null;
  }

  drain() {
    while (this.active < this.limit) {
      const t = this.next();
      if (!t) return;
      this.active++;
      Promise.resolve()
        .then(t.fn)
        .then(v => { this.onSuccess(); t.resolve(v); }, e => { if (e?.status === 429) this.onThrottled(); t.reject(e); })
        .finally(() => { this.active--; this.drain(); });
    }
  }

  onThrottled() { this.limit = Math.max(1, this.limit - 1); this.okStreak = 0; }
  onSuccess() { if (this.limit < this.max && ++this.okStreak >= 3) { this.limit++; this.okStreak = 0; } }
}

/** Recursos compartidos del sistema. */
export const LIMITS = {
  images: new Limiter('imágenes', 3),
  animation: new Limiter('animación', 1),
  // FFmpeg usa varios hilos por proceso: la mitad de los núcleos (máx. 4) mantiene el equipo fluido.
  cpu: new Limiter('FFmpeg', Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)))),
};

/** Ejecuta fn sobre items con como mucho n a la vez; devuelve los errores (no se detiene en el primero). */
export async function eachLimited(items, n, fn, signal) {
  let i = 0;
  const errors = [];
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      if (signal?.aborted) return;
      const item = items[i++];
      try { await fn(item); } catch (e) { if (signal?.aborted) return; errors.push({ item, error: e }); }
    }
  }));
  if (signal?.aborted) throw signal.reason || new Error('Cancelado');
  return errors;
}
