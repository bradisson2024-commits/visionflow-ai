// Google Flow no tiene API pública: el usuario genera las imágenes en Flow con los prompts de 3 Clics
// y este módulo las importa al proyecto, sin subirlas una a una:
//  · Vigilancia de una carpeta local (por defecto Descargas): cada imagen nueva que termina de descargarse se importa sola.
//  · Importación masiva: varias imágenes (o una carpeta entera) de una vez.
// Cada imagen se asigna a su escena (número en el nombre del archivo o, si no lo tiene, la primera escena vacía
// en orden de descarga), se descartan duplicados por huella SHA-256 y se guardan sus metadatos.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { projects, projectDir, mediaUrl } from './store.js';
import { UserError } from './config.js';
import { makeThumb } from './montage.js';
import { flowProgress, prerenderClip } from './pipeline.js';

const EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const PARTIAL = /\.(crdownload|part|partial|tmp|download|opdownload)$/i;
export const defaultFolder = () => path.join(os.homedir(), 'Downloads');

/** Tipo y tamaño real de la imagen leyendo su cabecera (no se fía de la extensión). */
export function imageInfo(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { type: 'png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { type: 'jpg', h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return { type: 'jpg', w: 0, h: 0 };
  }
  if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buf.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { type: 'webp', w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { type: 'webp', w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const b = buf.readUInt32LE(21); return { type: 'webp', w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) }; }
    return { type: 'webp', w: 0, h: 0 };
  }
  return null;
}

/** Número de escena indicado al principio del nombre: «12.png», «escena-12.jpg», «scene_012 …». */
export function sceneFromName(name, total) {
  const m = path.parse(name).name.match(/^(?:escena|scene|esc)?[\s._-]*0*(\d{1,4})(?=$|[\s._()\-])/i);
  const n = m ? Number(m[1]) : 0;
  return n >= 1 && n <= total ? n : null;
}

const SCENE_IMAGE_FIELDS = ['image', 'thumb', 'status', 'error', 'source', 'originalName', 'importedAt', 'hash', 'imgW', 'imgH', 'aspectWarn'];
const isFlowWaiting = p => p.imageSource === 'flow' && p.job?.status === 'review';

function logEntry(p, e) {
  p.flow ??= {};
  (p.flow.log ??= []).unshift({ at: Date.now(), ...e });
  p.flow.log.length = Math.min(p.flow.log.length, 60);
}

// Una importación a la vez por proyecto (la vigilancia y la subida manual pueden coincidir).
const chains = new Map();
const serial = (pid, fn) => { const r = (chains.get(pid) || Promise.resolve()).then(fn, fn); chains.set(pid, r.catch(() => {})); return r; };

/**
 * Importa imágenes al proyecto.
 * files: [{ path, name, mtime }] en el orden en que se descargaron/eligieron.
 * Devuelve un resumen por archivo: ok | duplicate | invalid | extra.
 */
export function importImages(pid, files, { via = 'subida' } = {}) {
  return serial(pid, async () => {
    const p = projects.get(pid);
    if (!p) throw new UserError('Proyecto no encontrado', 404);
    if (!isFlowWaiting(p)) throw new UserError('El proyecto no está esperando imágenes de Google Flow');
    const scenes = p.scenes, total = scenes.length;
    const dir = path.join(projectDir(pid), 'scenes');
    fs.mkdirSync(dir, { recursive: true });
    const items = files.map(f => ({ ...f, n: sceneFromName(f.name, total) }));
    // Primero los numerados (van a su escena); el resto, en orden de descarga.
    items.sort((a, b) => (a.n ? 0 : 1) - (b.n ? 0 : 1) || (a.mtime || 0) - (b.mtime || 0) || a.name.localeCompare(b.name, 'es', { numeric: true }));
    const results = [];
    for (const f of items) {
      const r = { name: f.name };
      results.push(r);
      let buf;
      try { buf = fs.readFileSync(f.path); } catch (e) { Object.assign(r, { result: 'invalid', note: 'No se pudo leer el archivo' }); continue; }
      const info = imageInfo(buf);
      if (!info) { Object.assign(r, { result: 'invalid', note: 'No es una imagen PNG, JPG o WEBP' }); continue; }
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      const dup = scenes.find(s => s.hash === hash && s.image);
      if (dup) { Object.assign(r, { result: 'duplicate', scene: dup.n, note: `Ya está en la escena ${dup.n}` }); continue; }
      const s = f.n ? scenes[f.n - 1] : scenes.find(x => x.status !== 'done' || !x.image);
      if (!s) { Object.assign(r, { result: 'extra', note: 'Todas las escenas ya tienen imagen' }); continue; }
      const ext = info.type === 'jpg' ? '.jpg' : `.${info.type}`;
      const out = path.join(dir, `flow-${hash.slice(0, 16)}${ext}`);
      fs.writeFileSync(out, buf);
      const thumb = path.join(dir, `flow-${hash.slice(0, 16)}.thumb.jpg`);
      await makeThumb(out, thumb, p.format === '9:16' ? 240 : 384);
      const v = Date.now();
      const replaced = s.image && s.status === 'done';
      const vertical = p.format === '9:16';
      const aspectWarn = info.w && info.h && (vertical ? info.w > info.h * 1.05 : info.h > info.w * 1.05)
        ? `La imagen es ${info.w > info.h ? 'horizontal' : 'vertical'} y el vídeo ${vertical ? 'vertical (9:16)' : 'horizontal (16:9)'}: se recortará.` : null;
      Object.assign(s, { image: mediaUrl(out, v), thumb: mediaUrl(thumb, v), status: 'done', error: null, source: 'flow',
        originalName: f.name, importedAt: v, hash, imgW: info.w || null, imgH: info.h || null, aspectWarn });
      Object.assign(r, { result: 'ok', scene: s.n, note: replaced ? `Reemplaza la imagen de la escena ${s.n}` : `Escena ${s.n}` });
      prerenderClip(p, s);
    }
    for (const r of results) logEntry(p, { ...r, via });
    flowProgress(p);
    projects.save(p);
    const c = completeness(p);
    if (c.missing.length === 0) stopWatch(pid, 'Todas las escenas tienen imagen');
    return { results, ...c };
  });
}

export function completeness(p) {
  const missing = p.scenes.filter(s => s.status !== 'done' || !s.image).map(s => s.n);
  return { total: p.scenes.length, done: p.scenes.length - missing.length, missing };
}

/** Intercambia las imágenes de dos escenas (para corregir el orden). */
export function swapScenes(p, a, b) {
  const A = p.scenes[a - 1], B = p.scenes[b - 1];
  if (!A || !B || a === b) throw new UserError('Número de escena no válido');
  for (const k of SCENE_IMAGE_FIELDS) [A[k], B[k]] = [B[k], A[k]];
  for (const s of [A, B]) { if (!s.image) s.status = 'pending'; else prerenderClip(p, s); }
  logEntry(p, { result: 'swap', note: `Intercambiadas las escenas ${a} y ${b}` });
  flowProgress(p); projects.save(p);
}

/** Quita la imagen de una escena (para volver a importarla). */
export function clearScene(p, n) {
  const s = p.scenes[n - 1];
  if (!s) throw new UserError('Escena no encontrada', 404);
  for (const k of SCENE_IMAGE_FIELDS) delete s[k];
  s.status = 'pending';
  logEntry(p, { result: 'clear', scene: n, note: `Escena ${n} vacía` });
  flowProgress(p); projects.save(p);
}

/** Lista numerada de prompts para pegar en Google Flow. */
export function promptsText(p) {
  const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const head = [`${p.title || 'Proyecto'} — ${p.scenes.length} escenas · formato ${p.format}`,
    'Genera cada imagen en Google Flow con su prompt, en orden, y descárgala. 3 Clics la colocará en su escena.', ''];
  return head.concat(p.scenes.map(s => `ESCENA ${s.n} (${clock(s.start)}–${clock(s.end)})\nNarración: ${s.text}\nPrompt: ${s.prompt || ''}\n`)).join('\n');
}

// ── Vigilancia de carpeta ──────────────────────────────
const watchers = new Map();

/** Imágenes de la carpeta y de sus subcarpetas (hasta 2 niveles: las extensiones de Flow suelen guardar en Descargas/<subcarpeta>). */
function listImages(folder, depth = 2) {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch (e) { if (depth === 2) throw e; return out; }
  for (const d of entries) {
    if (d.name.startsWith('.') || d.name.startsWith('~') || d.name.startsWith('$')) continue;
    const file = path.join(folder, d.name);
    if (d.isDirectory()) { if (depth > 0) out.push(...listImages(file, depth - 1)); continue; }
    if (PARTIAL.test(d.name) || !EXT.has(path.extname(d.name).toLowerCase())) continue;
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    if (st.isFile() && st.size > 0) out.push({ file, name: d.name, st });
  }
  return out;
}

export function watchStatus(pid) {
  const w = watchers.get(pid);
  return w ? { active: true, folder: w.folder, since: w.since, lastScan: w.lastScan, imported: w.imported, error: w.error || null } : null;
}

export function startWatch(pid, folder) {
  folder = path.resolve(String(folder || '').trim() || defaultFolder());
  let st;
  try { st = fs.statSync(folder); } catch { throw new UserError(`No existe la carpeta «${folder}»`); }
  if (!st.isDirectory()) throw new UserError(`«${folder}» no es una carpeta`);
  stopWatch(pid);
  const p = projects.get(pid);
  if (!p || !isFlowWaiting(p)) throw new UserError('El proyecto no está esperando imágenes de Google Flow');
  // Foto de lo que ya había en la carpeta: esos archivos se ignoran (solo entra lo que se descargue desde ahora).
  const seen = new Map();
  for (const { file, st } of listImages(folder)) seen.set(file, `${st.size}:${Math.round(st.mtimeMs)}`);
  const w = { folder, since: Date.now(), lastScan: 0, imported: 0, sizes: new Map(), seen, busy: false };
  w.timer = setInterval(() => scan(pid, w), 1500);
  watchers.set(pid, w);
  p.flow ??= {}; p.flow.folder = folder;
  projects.save(p);
  console.log(`[flow] vigilando ${folder} para el proyecto ${pid}`);
  return watchStatus(pid);
}

export function stopWatch(pid, why) {
  const w = watchers.get(pid);
  if (!w) return;
  clearInterval(w.timer); watchers.delete(pid);
  console.log(`[flow] vigilancia detenida (${pid})${why ? `: ${why}` : ''}`);
  const p = projects.get(pid);
  if (p) projects.notify(p);
}

async function scan(pid, w) {
  if (w.busy) return;
  w.busy = true;
  try {
    const p = projects.get(pid);
    if (!p || !isFlowWaiting(p)) return stopWatch(pid, 'el proyecto ya no espera imágenes');
    let files;
    try { files = listImages(w.folder); w.error = null; } catch (e) { w.error = `No se puede leer la carpeta: ${e.code || e.message}`; return; }
    const ready = [];
    for (const { file, name, st } of files) {
      const sig = `${st.size}:${Math.round(st.mtimeMs)}`;
      if (w.seen.get(file) === sig) continue;
      // La descarga ha terminado cuando el tamaño no cambia entre dos revisiones.
      if (w.sizes.get(file) !== sig) { w.sizes.set(file, sig); continue; }
      w.seen.set(file, sig); w.sizes.delete(file);
      ready.push({ path: file, name, mtime: st.mtimeMs });
    }
    w.lastScan = Date.now();
    if (ready.length) {
      const r = await importImages(pid, ready, { via: 'carpeta' });
      w.imported += r.results.filter(x => x.result === 'ok').length;
      console.log(`[flow] ${ready.length} archivo(s) nuevos en ${w.folder} → ${r.results.map(x => `${x.name}: ${x.result}${x.scene ? ` (escena ${x.scene})` : ''}`).join(', ')}`);
    } else if (Date.now() - (w.lastNotify || 0) > 5000) { w.lastNotify = Date.now(); projects.notify(p); }
  } catch (e) {
    w.error = e.message;
    console.error('[flow]', e.message);
  } finally { w.busy = false; }
}
