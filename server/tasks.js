import { projects } from './store.js';

/** Tareas cortas en segundo plano por proyecto (guion, voz, muestras…). El cliente consulta su estado. */
export function runTask(p, name, fn) {
  if (p.tasks?.[name]?.status === 'running') return p.tasks[name];
  p.tasks ||= {};
  const t = p.tasks[name] = { status: 'running', progress: 0, message: '', error: null, startedAt: Date.now() };
  projects.save(p);
  let last = 0;
  const progress = (f, message) => {
    t.progress = Math.max(0, Math.min(1, f)); if (message) t.message = message;
    if (Date.now() - last > 500) { last = Date.now(); projects.save(p); }
  };
  Promise.resolve().then(() => fn(progress)).then(() => {
    t.status = 'done'; t.progress = 1; t.finishedAt = Date.now(); projects.save(p);
  }).catch(e => {
    console.error(`[task ${name}]`, e);
    t.status = 'error'; t.error = e.message.slice(0, 600); projects.save(p);
  });
  return t;
}
