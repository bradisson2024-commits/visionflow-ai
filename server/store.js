import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { cfg } from './config.js';

export const id = (n = 10) => crypto.randomBytes(16).toString('base64url').replace(/[-_]/g, '').slice(0, n);
export const projectsDir = () => path.join(cfg.dataDir, 'projects');
export const projectDir = pid => path.join(projectsDir(), pid);
/** Ruta pública (/media/...) de un archivo dentro de DATA_DIR. */
export const mediaUrl = (file, bust) => file ? '/media/' + path.relative(cfg.dataDir, file).split(path.sep).map(encodeURIComponent).join('/') + (bust ? `?v=${bust}` : '') : null;
export const mediaPath = url => url ? path.join(cfg.dataDir, decodeURIComponent(url.replace(/^\/media\//, '').split('?')[0])) : null;

function readJson(f, fallback) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } }
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  fs.renameSync(tmp, f);
}

// ── Proyectos (en memoria + disco) ─────────────────────
const cache = new Map();
/** Avisos de cambios para la interfaz en tiempo real (Server-Sent Events). */
export const bus = new EventEmitter();
bus.setMaxListeners(0);

export const projects = {
  create(data) {
    const p = { id: id(), createdAt: Date.now(), updatedAt: Date.now(), ...data };
    cache.set(p.id, p); this.save(p); return p;
  },
  get(pid) {
    if (!/^[A-Za-z0-9]+$/.test(pid)) return null;
    if (cache.has(pid)) return cache.get(pid);
    const p = readJson(path.join(projectDir(pid), 'project.json'), null);
    if (p) cache.set(pid, p);
    return p;
  },
  save(p) { p.updatedAt = Date.now(); writeJson(path.join(projectDir(p.id), 'project.json'), p); bus.emit('change', p.id); },
  notify(p) { p.updatedAt = Date.now(); bus.emit('change', p.id); },
  list() {
    if (!fs.existsSync(projectsDir())) return [];
    return fs.readdirSync(projectsDir()).map(d => this.get(d)).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
  },
};

// ── Colecciones simples (canales, personajes, estilos IA) ─
function collection(name) {
  const f = () => path.join(cfg.dataDir, `${name}.json`);
  return {
    all: () => readJson(f(), []),
    get(itemId) { return this.all().find(x => x.id === itemId) || null; },
    add(item) { const list = this.all(); const it = { id: id(), createdAt: Date.now(), ...item }; list.unshift(it); writeJson(f(), list); return it; },
    remove(itemId) { writeJson(f(), this.all().filter(x => x.id !== itemId)); },
  };
}
export const channels = collection('channels');
export const characters = collection('characters');
export const customStyles = collection('custom-styles');

/** Al arrancar: los trabajos que estaban en marcha quedaron interrumpidos. */
export function recoverInterrupted() {
  for (const p of projects.list()) {
    let dirty = false;
    if (p.job?.status === 'running') {
      p.job.status = 'error'; p.job.error = 'El servidor se reinició durante la generación. Pulsa «Reintentar» para continuar donde se quedó.';
      for (const s of p.job.stages) if (s.status === 'running') s.status = 'error';
      dirty = true;
    }
    for (const t of Object.values(p.tasks || {})) if (t.status === 'running') { t.status = 'error'; t.error = 'Interrumpido por reinicio del servidor'; dirty = true; }
    if (dirty) projects.save(p);
  }
}
