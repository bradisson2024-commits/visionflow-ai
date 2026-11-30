// Gestor de tareas largas. Cada generación es un "job" persistido en la base de datos
// con su etapa, contador real (hechos/total) y registro. Los clientes reciben los
// cambios por Server-Sent Events. Se producen varios videos a la vez («Videos en paralelo», 2 por defecto):
// todos comparten los mismos trabajadores de proveedores y CPU (pipeline/limiter.js), que se reparten por turnos.
import { EventEmitter } from 'node:events';
import { get, run, now, uid, parseJSON } from './db.js';
import { getSettings } from './settings.js';

export const bus = new EventEmitter();
bus.setMaxListeners(200);

export const STAGES = {
  queued: 'En cola',
  analyzing: 'Analizando guion',
  voice: 'Sintetizando voz',
  transcribe: 'Transcribiendo audio',
  scenes: 'Dividiendo en escenas',
  prompts: 'Generando prompts con IA',
  characters: 'Preparando personajes',
  storyboard: 'Storyboard listo para revisar',
  images: 'Generando imágenes',
  animating: 'Generando animación',
  music: 'Creando música',
  montage: 'Ensamblando video',
  render: 'Renderizando',
  done: 'Finalizado',
};

const queue = [];
const controllers = new Map();
const running = new Set();
const maxParallel = () => Math.max(1, Math.min(4, Number(getSettings().parallel_videos) || 2));
const handlers = {};

export function registerHandler(kind, fn) { handlers[kind] = fn; }

export function jobRow(id) { return get('SELECT * FROM jobs WHERE id = ?', id); }
export function activeJob(projectId) {
  return get(`SELECT * FROM jobs WHERE project_id = ? AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`, projectId);
}
export function lastJob(projectId) {
  return get('SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', projectId);
}

function emit(id) {
  const j = jobRow(id);
  if (j) bus.emit('job', publicJob(j));
}

export function publicJob(j) {
  if (!j) return null;
  return {
    id: j.id, project_id: j.project_id, kind: j.kind, status: j.status, stage: j.stage,
    stage_label: j.stage_label || STAGES[j.stage] || j.stage, done: j.done, total: j.total,
    progress: j.progress, message: j.message, error: j.error, created_at: j.created_at, updated_at: j.updated_at,
    timings: parseJSON(j.timings_json, null),
    log: j.log.split('\n').filter(Boolean).slice(-40),
  };
}

export function enqueue(projectId, kind, payload = {}) {
  const existing = activeJob(projectId);
  if (existing) throw Object.assign(new Error('Este proyecto ya tiene una generación en curso.'), { status: 409 });
  const id = uid('job_');
  run(`INSERT INTO jobs(id, project_id, kind, status, stage, created_at, updated_at) VALUES(?,?,?,?,?,?,?)`, id, projectId, kind, 'queued', 'queued', now(), now());
  queue.push({ id, projectId, kind, payload });
  emit(id);
  setImmediate(pump);
  return publicJob(jobRow(id));
}

export function cancel(jobId) {
  const qi = queue.findIndex(q => q.id === jobId);
  if (qi >= 0) {
    queue.splice(qi, 1);
    run(`UPDATE jobs SET status='canceled', message='Cancelado', updated_at=? WHERE id=?`, now(), jobId);
    emit(jobId);
    return true;
  }
  const c = controllers.get(jobId);
  if (c) { c.abort(new Error('Cancelado por el usuario')); return true; }
  return false;
}

/**
 * Cronómetro de producción: mide de verdad cuánto tarda cada etapa (y cada imagen) para poder
 * comparar velocidades. Las etapas secuenciales se miden con stage(); las que corren en paralelo, con span().
 */
function makeClock() {
  const t0 = Date.now();
  const spans = [], metrics = {};
  let cur = null;
  const at = () => Date.now() - t0;
  return {
    stage(name, label) { if (cur) cur.end = at(); cur = { name, label, start: at(), end: null }; spans.push(cur); },
    span(name, label) { const s = { name, label, start: at(), end: null, parallel: true }; spans.push(s); return () => { s.end = at(); }; },
    metric(name, ms) { (metrics[name] ||= []).push(Math.round(ms)); },
    report() {
      const end = at();
      if (cur && cur.end == null) cur.end = end;
      return { total: end, spans: spans.map(s => ({ ...s, end: s.end ?? end })), metrics };
    },
  };
}

/** Resumen legible: duración por etapa (sumando sus tramos) y estadísticas por imagen. */
export function timingSummary(t) {
  const by = new Map();
  for (const s of t.spans) {
    const k = s.label || STAGES[s.name] || s.name;
    by.set(k, (by.get(k) || 0) + (s.end - s.start));
  }
  const parts = [...by].filter(([, ms]) => ms >= 50).map(([k, ms]) => `${k} ${(ms / 1000).toFixed(1)} s`);
  const img = t.metrics.image;
  if (img?.length) parts.push(`por imagen ${(img.reduce((a, b) => a + b, 0) / img.length / 1000).toFixed(1)} s de media (${img.length} imágenes)`);
  return `Total ${(t.total / 1000).toFixed(1)} s · ${parts.join(' · ')}`;
}

/** Contexto que recibe cada etapa para informar del progreso REAL. */
function makeCtx(id, signal) {
  const clock = makeClock();
  return {
    signal,
    clock,
    span: (name, label) => clock.span(name, label),
    metric: (name, ms) => clock.metric(name, ms),
    stage(stage, total = 0, label) {
      clock.stage(stage, label || STAGES[stage] || stage);
      run(`UPDATE jobs SET stage=?, stage_label=?, done=0, total=?, progress=0, message=NULL, updated_at=? WHERE id=?`, stage, label || STAGES[stage] || stage, total, now(), id);
      this.log(`▶ ${label || STAGES[stage] || stage}${total ? ` (${total})` : ''}`);
    },
    tick(done, total, message) {
      const p = total ? Math.min(1, done / total) : 0;
      run(`UPDATE jobs SET done=?, total=?, progress=?, message=COALESCE(?, message), updated_at=? WHERE id=?`, done, total, p, message ?? null, now(), id);
      emit(id);
    },
    /** Progreso de un motor en paralelo: muestra la etapa principal sin reiniciar el cronómetro ni el registro. */
    show(stage, label, done, total, message) {
      const p = total ? Math.min(1, done / total) : 0;
      run(`UPDATE jobs SET stage=?, stage_label=?, done=?, total=?, progress=?, message=COALESCE(?, message), updated_at=? WHERE id=?`, stage, label || STAGES[stage] || stage, done, total, p, message ?? null, now(), id);
      emit(id);
    },
    fraction(f, message) {
      run(`UPDATE jobs SET progress=?, message=COALESCE(?, message), updated_at=? WHERE id=?`, Math.max(0, Math.min(1, f)), message ?? null, now(), id);
      emit(id);
    },
    log(line) {
      const t = new Date().toLocaleTimeString('es-ES', { hour12: false });
      run(`UPDATE jobs SET log = log || ?, updated_at=? WHERE id=?`, `[${t}] ${line}\n`, now(), id);
      emit(id);
    },
    throwIfAborted() { if (signal.aborted) throw signal.reason || new Error('Cancelado'); },
  };
}

async function pump() {
  while (running.size < maxParallel() && queue.length) runJob(queue.shift());
  // Los que siguen en cola saben su posición.
  queue.forEach((q, i) => { run(`UPDATE jobs SET message=?, updated_at=? WHERE id=?`, `En cola: empieza cuando termine ${i === 0 ? 'otro video' : `uno de los ${i + 1} videos anteriores`}`, now(), q.id); emit(q.id); });
}

async function runJob(job) {
  running.add(job);
  const ctrl = new AbortController();
  controllers.set(job.id, ctrl);
  run(`UPDATE jobs SET status='running', updated_at=? WHERE id=?`, now(), job.id);
  emit(job.id);
  const ctx = makeCtx(job.id, ctrl.signal);
  try {
    const handler = handlers[job.kind];
    if (!handler) throw new Error('Tipo de tarea desconocido: ' + job.kind);
    const final = await handler(job.projectId, job.payload, ctx);
    const stage = final?.stage || 'done';
    const t = ctx.clock.report();
    run('UPDATE jobs SET timings_json = ? WHERE id = ?', JSON.stringify(t), job.id);
    ctx.log('⏱ ' + timingSummary(t));
    run(`UPDATE jobs SET status='completed', stage=?, stage_label=?, progress=1, updated_at=? WHERE id=?`, stage, STAGES[stage] || stage, now(), job.id);
    ctx.log('✔ ' + (STAGES[stage] || stage));
  } catch (e) {
    const canceled = ctrl.signal.aborted;
    console.error(`[job ${job.id}]`, e);
    run(`UPDATE jobs SET status=?, error=?, updated_at=? WHERE id=?`, canceled ? 'canceled' : 'failed', e.message, now(), job.id);
    run(`UPDATE projects SET status=?, error=?, updated_at=? WHERE id=?`, canceled ? 'canceled' : 'failed', canceled ? null : e.message, now(), job.projectId);
    ctx.log((canceled ? '■ Cancelado: ' : '✖ Error: ') + e.message);
  } finally {
    controllers.delete(job.id);
    running.delete(job);
    emit(job.id);
    bus.emit('project', job.projectId);
    setImmediate(pump);
  }
}

/** Al arrancar, los trabajos que quedaron a medias se marcan como interrumpidos (se pueden reanudar). */
export function recoverInterrupted() {
  run(`UPDATE projects SET status='failed', error='La generación se interrumpió al reiniciar el servidor. Pulsa «Reanudar».', updated_at=?
       WHERE id IN (SELECT project_id FROM jobs WHERE status IN ('queued','running'))`, now());
  run(`UPDATE jobs SET status='failed', error='Interrumpido por reinicio del servidor', updated_at=? WHERE status IN ('queued','running')`, now());
}
