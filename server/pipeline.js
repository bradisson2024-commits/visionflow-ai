import fs from 'node:fs';
import path from 'node:path';
import { db, uid, now, hash, userDir } from './db.js';
import { emit } from './bus.js';
import { createLimiter, createInflight, retry } from './limiter.js';
import { getStyle, FORMATS, buildImagePrompt } from './styles.js';
import { generateScript } from './script.js';
import { generateImage, imageConcurrency } from './providers/image.js';
import { synthesize, WORKERS as TTS_WORKERS } from './tts/kokoro.js';
import { renderSegment, renderFinal, buildNarration, sceneFrames, DEFAULT_MONTAGE, musicFile, FPS } from './render.js';
import { config } from './config.js';

/*
 * Motor de producción por reconciliación:
 *  - Cada recurso (voz, imagen, segmento, vídeo final) tiene una CLAVE calculada a partir de lo que lo define.
 *  - reconcile() compara las claves deseadas con las guardadas y lanza SOLO lo que falta, en paralelo:
 *      voz e imágenes a la vez, y cada segmento de vídeo en cuanto su imagen y su voz están listas.
 *  - Nada se regenera si su clave no cambió (idempotencia); las tareas en curso no se duplican.
 *  - Tras un reinicio del servidor basta con volver a reconciliar para continuar.
 */

const imageLimiter = createLimiter(imageConcurrency());
const ttsLimiter = createLimiter(TTS_WORKERS);
const renderLimiter = createLimiter(config.renderConcurrency);
const inflight = createInflight();

const J = (s, d = {}) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
export const projectDir = pid => userDir('projects', pid);

export function getProject(id) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  if (!p) return null;
  return { ...p, montage: { ...DEFAULT_MONTAGE, ...J(p.montage) }, timings: J(p.timings), source: J(p.source, null), seo: J(p.seo, null), thumbs: J(p.thumbs, []) };
}
export const getScenes = pid => db.prepare('SELECT * FROM scenes WHERE project_id = ? ORDER BY idx').all(pid);
const exists = f => !!f && fs.existsSync(f);

function setTimings(pid, patch) {
  const p = getProject(pid); if (!p) return;
  const t = { ...p.timings };
  for (const [k, v] of Object.entries(patch)) if (v === 'now') t[k] = now() - (t.start || now()); else t[k] = v;
  db.prepare('UPDATE projects SET timings = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(t), now(), pid);
}
function updateProject(pid, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE projects SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map(k => (typeof fields[k] === 'object' && fields[k] !== null ? JSON.stringify(fields[k]) : fields[k])), now(), pid);
  emit(pid, 'project', { project: publicProject(getProject(pid)) });
}
function updateScene(sid, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE scenes SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => fields[k]), sid);
  const s = db.prepare('SELECT * FROM scenes WHERE id = ?').get(sid);
  if (s) emit(s.project_id, 'scene', { scene: publicScene(s) });
  return s;
}

const url = f => (f ? '/files/' + path.relative(config.dataDir, f).split(path.sep).join('/') : null);
export function publicScene(s) {
  return {
    id: s.id, idx: s.idx, part: s.part, narration: s.narration, visual: s.visual, prompt: s.prompt,
    est_seconds: s.est_seconds, min_seconds: s.min_seconds, variant: s.variant, image_custom: !!s.image_custom,
    image: url(s.image_path), image_status: s.image_status, image_error: s.image_error, image_ms: s.image_ms, image_provider: s.image_provider,
    audio: url(s.audio_path), audio_status: s.audio_status, audio_error: s.audio_error, audio_ms: s.audio_ms,
    seconds: s.audio_samples ? sceneFrames(s) / FPS : null, segment: url(s.seg_path),
  };
}
export function publicProject(p) {
  if (!p) return null;
  return { ...p, video: p.video_path && exists(p.video_path) ? url(p.video_path) + '?v=' + (p.video_key || '') : null, video_path: undefined, user_id: undefined,
    thumbs: (p.thumbs || []).filter(exists).map(url) };
}

// ---------- claves ----------
const fmtOf = p => FORMATS[p.format] || FORMATS['16:9'];
const fullPrompt = (p, s) => buildImagePrompt(getStyle(p.style_id), p.character, s.prompt);
// Semilla distinta por escena (estable aunque se reordene) + variante al regenerar. El personaje se mantiene por su ficha maestra.
const sceneSeed = (p, s) => (p.seed + parseInt(hash(s.id).slice(0, 6), 16) + s.variant * 7919) % 2147483647;
const imageKey = (p, s) => (s.image_custom ? s.image_key : hash('img', fullPrompt(p, s), sceneSeed(p, s), fmtOf(p).imgW, fmtOf(p).imgH));
const audioKey = (p, s) => hash('tts', s.narration, p.voice, p.speed);
function segKey(p, scenes, i) {
  const s = scenes[i], n = scenes[i + 1], m = p.montage;
  return hash('seg3', s.image_key, s.audio_samples, s.min_seconds, m.transition === 'crossfade' && n ? n.image_key : null,
    i === 0, i === scenes.length - 1, m.transition, m.motion, m.quality, p.format, i % 4, m.subtitles, m.subtitles !== 'none' ? s.narration : null);
}

// ---------- tareas ----------
function runAudio(p, s, key) {
  return inflight(`a:${s.id}:${key}`, () => ttsLimiter.run(async () => {
    const cur = db.prepare('SELECT * FROM scenes WHERE id = ?').get(s.id);
    if (!cur || audioKey(getProject(p.id), cur) !== key) return; // obsoleta: el texto cambió mientras esperaba
    updateScene(s.id, { audio_status: 'running', audio_error: null });
    const out = path.join(projectDir(p.id), `audio_${s.id}_${key}.wav`);
    try {
      const r = await retry(() => synthesize({ text: cur.narration, voice: p.voice, speed: p.speed, out }), { tries: 2 });
      const old = cur.audio_path;
      updateScene(s.id, { audio_path: out, audio_key: key, audio_samples: r.samples, audio_status: 'done', audio_ms: r.ms });
      if (old && old !== out) fs.rmSync(old, { force: true });
    } catch (e) {
      updateScene(s.id, { audio_status: 'error', audio_error: e.message });
    }
  }, s.idx)).finally(() => schedule(p.id));
}

function runImage(p, s, key) {
  return inflight(`i:${s.id}:${key}`, () => imageLimiter.run(async () => {
    const proj = getProject(p.id);
    const cur = db.prepare('SELECT * FROM scenes WHERE id = ?').get(s.id);
    if (!proj || !cur || imageKey(proj, cur) !== key) return;
    // Reutiliza una imagen idéntica ya generada (misma clave) en cualquier escena del proyecto
    const twin = db.prepare("SELECT image_path FROM scenes WHERE project_id = ? AND image_key = ? AND image_status = 'done' AND id != ?").get(p.id, key, s.id);
    if (twin && exists(twin.image_path)) {
      updateScene(s.id, { image_path: twin.image_path, image_key: key, image_status: 'done', image_ms: 0, image_error: null });
      return;
    }
    updateScene(s.id, { image_status: 'running', image_error: null });
    const fmt = fmtOf(proj);
    const out = path.join(projectDir(p.id), `img_${s.id}_${key}.jpg`);
    try {
      const r = await retry(() => generateImage({ prompt: fullPrompt(proj, cur), width: fmt.imgW, height: fmt.imgH, seed: sceneSeed(proj, cur), falSize: fmt.fal, out,
        onWait: sec => { updateScene(s.id, { image_status: 'waiting', image_error: `Cuota del proveedor gratuito: espera ${sec} s` }); setTimeout(() => updateScene(s.id, { image_status: 'running', image_error: null }), sec * 1000); } }),
        { tries: 4, base: 800, onRetry: (e, n) => emit(p.id, 'log', { msg: `Imagen ${cur.idx + 1}: reintento ${n} (${e.message})` }) });
      const old = cur.image_path;
      updateScene(s.id, { image_path: out, image_key: key, image_status: 'done', image_ms: r.ms - (r.waitMs || 0), image_provider: r.provider });
      if (old && old !== out && !db.prepare('SELECT 1 FROM scenes WHERE image_path = ?').get(old)) fs.rmSync(old, { force: true });
    } catch (e) {
      updateScene(s.id, { image_status: 'error', image_error: e.message });
    }
  }, s.idx)).finally(() => schedule(p.id));
}

function runSegment(p, scenes, i, key) {
  const s = scenes[i];
  return inflight(`s:${s.id}:${key}`, () => renderLimiter.run(async () => {
    const proj = getProject(p.id);
    const list = getScenes(p.id);
    const j = list.findIndex(x => x.id === s.id);
    if (j < 0 || segKey(proj, list, j) !== key) return;
    const out = path.join(projectDir(p.id), `seg_${s.id}_${key}.mp4`);
    try {
      await renderSegment({ scene: list[j], next: list[j + 1], idx: j, isFirst: j === 0, isLast: j === list.length - 1, montage: proj.montage, fmt: fmtOf(proj), out });
      const old = list[j].seg_path;
      updateScene(s.id, { seg_path: out, seg_key: key });
      if (old && old !== out) fs.rmSync(old, { force: true });
    } catch (e) {
      emit(p.id, 'log', { msg: `Error al montar escena ${j + 1}: ${e.message}` });
      updateProject(p.id, { error: `Montaje escena ${j + 1}: ${e.message}` });
    }
  }, i)).finally(() => schedule(p.id));
}

function runFinal(p, scenes, key) {
  return inflight(`v:${p.id}:${key}`, async () => {
    const t = now();
    updateProject(p.id, { status: 'rendering' });
    try {
      const dir = projectDir(p.id);
      const narration = path.join(dir, 'narration.wav');
      buildNarration(scenes, narration);
      const proj = getProject(p.id);
      let music = null;
      if (proj.montage.music && proj.montage.music !== 'none') {
        music = proj.montage.music === 'custom' ? proj.montage.musicPath : await musicFile(proj.montage.music);
        if (music && !exists(music)) music = null;
      }
      const out = path.join(dir, `video_${key}.mp4`);
      await renderFinal({ segments: scenes.map(s => s.seg_path), narration, music, musicVolume: proj.montage.musicVolume, out });
      const fresh = getProject(p.id);
      if (fresh.video_path && fresh.video_path !== out) fs.rmSync(fresh.video_path, { force: true });
      updateProject(p.id, { video_path: out, video_key: key, status: 'ready', error: null });
      const tm = getProject(p.id).timings;
      setTimings(p.id, { final_ms: now() - t, ...(tm.total_ms ? {} : { total_ms: 'now' }) });
      emit(p.id, 'project', { project: publicProject(getProject(p.id)) });
    } catch (e) {
      updateProject(p.id, { status: 'error', error: 'Montaje final: ' + e.message });
    }
  }).finally(() => schedule(p.id));
}

// ---------- reconciliación ----------
const scheduled = new Set();
export function schedule(pid) {
  if (scheduled.has(pid)) return;
  scheduled.add(pid);
  setImmediate(() => { scheduled.delete(pid); try { reconcile(pid); } catch (e) { console.error('reconcile', e); } });
}

export function reconcile(pid) {
  const p = getProject(pid);
  if (!p || p.status === 'script' || p.status === 'error_script') return;
  const scenes = getScenes(pid);
  if (!scenes.length) return;
  let allAudio = true, allImages = true, anyError = false;

  for (const s of scenes) {
    const ak = audioKey(p, s);
    if (s.audio_key !== ak || !exists(s.audio_path)) {
      allAudio = false;
      if (s.audio_status === 'error') anyError = true;
      else runAudio(p, s, ak);
    }
    const ik = imageKey(p, s);
    if (s.image_key !== ik || !exists(s.image_path)) {
      allImages = false;
      if (s.image_status === 'error') anyError = true;
      else if (!s.image_custom) runImage(p, s, ik);
    }
  }
  const t = p.timings;
  if (p.status !== 'writing') {
    if (allAudio && !t.tts_ms && t.start) setTimings(pid, { tts_ms: 'now' });
    if (allImages && !t.images_ms && t.start) setTimings(pid, { images_ms: 'now' });
  }

  // Segmentos: cada escena se monta en cuanto su imagen + voz (+ imagen siguiente) están listas
  let allSegs = true;
  const ready = s => s && s.image_key === imageKey(p, s) && exists(s.image_path) && s.audio_key === audioKey(p, s) && exists(s.audio_path);
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    if (!ready(s)) { allSegs = false; continue; }
    const needNext = p.montage.transition === 'crossfade' && i < scenes.length - 1;
    if (needNext && !(scenes[i + 1].image_key === imageKey(p, scenes[i + 1]) && exists(scenes[i + 1].image_path))) { allSegs = false; continue; }
    const k = segKey(p, scenes, i);
    if (s.seg_key !== k || !exists(s.seg_path)) { allSegs = false; runSegment(p, scenes, i, k); }
  }
  if (p.status === 'writing') return; // el guion aún llega: no se monta el MP4 final todavía
  if (allSegs) {
    if (!t.segments_ms && t.start) setTimings(pid, { segments_ms: 'now' });
    const m = p.montage;
    const vk = hash('video', scenes.map(s => [s.seg_key, s.audio_key, s.audio_samples]), m.music, m.musicVolume, m.musicPath || null);
    if (p.video_key !== vk || !exists(p.video_path)) runFinal(p, scenes, vk);
    else if (p.status !== 'ready') updateProject(pid, { status: 'ready' });
  } else {
    const status = anyError ? 'attention' : 'generating';
    if (p.status !== status) updateProject(pid, { status });
  }
}

// ---------- creación ----------
export function createProject(userId, o) {
  const style = getStyle(o.style_id);
  const id = uid('p_');
  const ts = now();
  db.prepare(`INSERT INTO projects (id, user_id, channel_id, title, niche, topic, style_id, format, duration, scene_seconds, voice, speed,
    character, seed, montage, status, timings, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, userId, o.channel_id || null, o.topic.slice(0, 120), o.niche || null, o.topic, style.id, FORMATS[o.format] ? o.format : '16:9',
      Math.round(o.duration || 60), Number(o.scene_seconds) || 6, o.voice || 'ef_dora', Number(o.speed) || 1,
      null, Math.floor(Math.random() * 1e6), JSON.stringify({ ...DEFAULT_MONTAGE, ...(o.montage || {}) }), 'script',
      JSON.stringify({ start: ts }), o.source ? JSON.stringify(o.source) : null, ts, ts);
  writeScript(id, o.brief).catch(() => {});
  return getProject(id);
}

export async function writeScript(pid, brief) {
  const p = getProject(pid);
  const style = getStyle(p.style_id);
  db.prepare('DELETE FROM scenes WHERE project_id = ?').run(pid);
  updateProject(pid, { status: 'script', error: null, video_key: null });
  setTimings(pid, { start: now() });
  const t = getProject(pid).timings; delete t.script_ms; delete t.images_ms; delete t.tts_ms; delete t.segments_ms; delete t.total_ms; delete t.final_ms; delete t.first_chunk_ms;
  db.prepare('UPDATE projects SET timings = ? WHERE id = ?').run(JSON.stringify(t), pid);
  const ins = db.prepare('INSERT INTO scenes (id, project_id, idx, part, narration, visual, prompt, est_seconds) VALUES (?,?,?,?,?,?,?,?)');
  try {
    // Cada bloque del guion entra en producción en cuanto llega (estado 'writing'); el MP4 final espera al guion completo.
    const s = await generateScript({
      topic: p.topic, niche: p.niche, style, durationSec: p.duration, sceneSeconds: p.scene_seconds, brief,
      onChunk: async (from, list, meta) => {
        db.exec('BEGIN');
        try {
          list.forEach((sc, i) => ins.run(uid('s_'), pid, from + i, sc.part, sc.narration, sc.visual, sc.image_prompt, p.scene_seconds));
          db.prepare('UPDATE projects SET title = ?, character = ?, status = ?, updated_at = ? WHERE id = ?').run(meta.title, meta.character, 'writing', now(), pid);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        if (!getProject(pid).timings.first_chunk_ms) setTimings(pid, { first_chunk_ms: 'now' });
        emit(pid, 'scenes', { scenes: getScenes(pid).map(publicScene) });
        emit(pid, 'project', { project: publicProject(getProject(pid)) });
        schedule(pid);
      },
    });
    getScenes(pid).forEach((sc, i) => db.prepare('UPDATE scenes SET idx = ? WHERE id = ?').run(i, sc.id));
    db.prepare('UPDATE projects SET title = ?, character = ?, status = ?, updated_at = ? WHERE id = ?').run(s.title, s.character, 'generating', now(), pid);
    setTimings(pid, { script_ms: 'now' });
    emit(pid, 'scenes', { scenes: getScenes(pid).map(publicScene) });
    emit(pid, 'project', { project: publicProject(getProject(pid)) });
    schedule(pid);
  } catch (e) {
    if (getScenes(pid).length) { // ya hay escenas: se conservan y se puede seguir editando
      db.prepare("UPDATE projects SET status = 'generating' WHERE id = ?").run(pid);
      updateProject(pid, { error: 'Guion incompleto: ' + e.message + ' (puedes añadir escenas a mano o reescribir el guion)' });
      setTimings(pid, { script_ms: 'now' });
      schedule(pid);
    } else updateProject(pid, { status: 'error_script', error: 'Guion: ' + e.message });
  }
}

/** Al arrancar: las tareas que quedaron "en curso" vuelven a la cola y se reanudan. */
export function recoverAll() {
  db.prepare("UPDATE scenes SET image_status = 'pending' WHERE image_status = 'running'").run();
  db.prepare("UPDATE scenes SET audio_status = 'pending' WHERE audio_status = 'running'").run();
  const rows = db.prepare("SELECT id, status FROM projects WHERE status IN ('generating','rendering','script','writing','attention')").all();
  for (const r of rows) {
    if (r.status === 'script' || r.status === 'writing') {
      const n = db.prepare('SELECT COUNT(*) c FROM scenes WHERE project_id = ?').get(r.id).c;
      if (n) { db.prepare("UPDATE projects SET status = 'generating' WHERE id = ?").run(r.id); schedule(r.id); }
      else writeScript(r.id).catch(() => {});
    } else schedule(r.id);
  }
  return rows.length;
}

export const queueStats = () => ({
  images: { active: imageLimiter.active, pending: imageLimiter.pending, max: imageLimiter.max },
  tts: { active: ttsLimiter.active, pending: ttsLimiter.pending },
  render: { active: renderLimiter.active, pending: renderLimiter.pending, max: renderLimiter.max },
});
export { imageKey, audioKey, fullPrompt };
