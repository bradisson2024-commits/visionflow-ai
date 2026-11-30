// Thumbnail Lab: miniaturas basadas en el vídeo REAL del usuario + investigación de YouTube.
//
//  1. Subida por partes (8 MB) con reanudación: válida para móviles y vídeos pesados. Se valida formato y tamaño
//     antes de subir y, al terminar, FFprobe comprueba que es un vídeo legible (duración, resolución, audio).
//  2. Análisis (FUENTE A): fotogramas repartidos por TODO el vídeo en orden temporal (muestreo, se declara) +
//     transcripción de la narración por tramos con sus tiempos. Gemini sólo puede citar fotogramas y frases que
//     existen: el servidor descarta cualquier momento o concepto que no apunte a un fotograma o tiempo real.
//  3. Investigación (FUENTE B): búsquedas en YouTube construidas con el tema real del vídeo, métricas públicas
//     (vistas, vistas/día, vistas/suscriptor; el CTR no es público) y análisis visual de las miniaturas.
//  4. Tres propuestas distintas (curiosidad, emoción, patrón ganador) que cruzan A y B; cada imagen se genera con
//     los fotogramas reales citados como referencia. La miniatura final se exporta a 1280×720.
import fs from 'node:fs';
import { config } from '../config.js';
import { sql } from '../db/index.js';
import { AppError } from '../core/errors.js';
import { enqueue, defineJob } from '../core/jobs.js';
import { emit } from '../core/events.js';
import { charge } from '../core/credits.js';
import { call } from '../core/http.js';
import { put, localPath, scratch, remove } from '../core/storage.js';
import * as gemini from '../services/gemini.js';
import * as yt from '../services/youtube.js';
import { ffmpeg, probe, grayPixels } from '../services/ffmpeg.js';
import { transcribeAudio } from './writer.js';

export const FORMATS = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm' };
export const CHUNK_BYTES = 8 * 1024 * 1024;
export const THUMB_W = 1280, THUMB_H = 720;
export const YT_MAX_BYTES = 2 * 1024 * 1024; // límite de YouTube para miniaturas personalizadas
const AUDIO_WINDOW = 120; // tramos de 2 min: se transcriben en paralelo y cada respuesta llega en segundos
const FRAME_WORKERS = 3, AUDIO_WORKERS = 3, GEMINI_TIMEOUT = 150000;

/** Ejecuta `fn` sobre `items` con `n` tareas a la vez; se detiene si `abort.stopped`. */
async function parallel(items, n, fn, abort) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      if (abort?.stopped) throw new Cancelled();
      const k = next++;
      out[k] = await fn(items[k], k);
    }
  }));
  return out;
}
export const EMOTIONS = ['miedo', 'curiosidad', 'sorpresa', 'tristeza', 'indignación', 'esperanza', 'misterio', 'alegría', 'tensión', 'asombro', 'nostalgia', 'humor', 'inspiración'];
export const PROPOSAL_TYPES = {
  curiosidad: { n: 1, label: 'Máxima curiosidad', goal: 'una pregunta visual que el espectador quiera resolver (sin revelar la respuesta)' },
  emocion: { n: 2, label: 'Máximo impacto emocional', goal: 'la emoción más fuerte que REALMENTE contiene el vídeo' },
  patron: { n: 3, label: 'Concepto visual ganador', goal: 'el patrón visual más interesante encontrado en YouTube, adaptado al contenido real del vídeo como composición original' },
};
const RUNNING = ['analizando', 'investigando', 'creando'];

export const limits = () => ({
  maxBytes: config.thumbMaxMb * 1024 * 1024, maxMinutes: config.thumbMaxMinutes, maxFrames: config.thumbMaxFrames,
  maxAudioMinutes: config.thumbMaxAudioMinutes, formats: Object.keys(FORMATS), chunkBytes: CHUNK_BYTES, output: `${THUMB_W}×${THUMB_H}`,
});

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const clean = (s, n = 400) => (s == null ? null : String(s).replace(/\s+/g, ' ').trim().slice(0, n) || null);
const list = (a, n = 8, len = 300) => (Array.isArray(a) ? a.map((x) => clean(x, len)).filter(Boolean).slice(0, n) : []);

export async function own(user, id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) throw new AppError(404, 'Thumbnail Lab no encontrado');
  const [l] = await sql`select * from thumb_labs where id = ${id} and owner_id = ${user.id}`;
  if (!l) throw new AppError(404, 'Thumbnail Lab no encontrado');
  return l;
}

/** Estado estable según lo que ya existe (para volver tras cancelar o fallar). */
const stable = (l) => (l.proposals?.length ? 'listo' : l.research ? 'investigado' : l.analysis ? 'analizado' : l.video?.duration ? 'subido' : 'subiendo');

async function changed(l, extra = {}) { emit(l.owner_id, 'thumb', { labId: l.id, ...extra }); }

export async function full(user, id) {
  const l = await own(user, id);
  const [job] = l.job_id ? await sql`select id, kind, status, progress, message from jobs where id = ${l.job_id}` : [];
  return { ...l, job: job || null, limits: limits() };
}

export async function listLabs(user) {
  return sql`select id, title, status, video->>'filename' as filename, (video->>'duration')::float as duration, video->>'poster' as poster,
    jsonb_array_length(proposals) as proposals, final->>'key' as final_key, updated_at from thumb_labs where owner_id = ${user.id} order by updated_at desc limit 50`;
}

// ------------------------------------------------------------------ 1. subida por partes
function checkMeta({ filename, size }) {
  const ext = (/\.([a-z0-9]+)$/i.exec(String(filename || '')) || [])[1]?.toLowerCase();
  if (!ext || !FORMATS[ext]) throw new AppError(400, `Formato no admitido («${filename || 'sin nombre'}»). Usa ${Object.keys(FORMATS).map((x) => x.toUpperCase()).join(', ')}.`);
  size = Number(size);
  if (!(size > 0)) throw new AppError(400, 'El archivo está vacío.');
  const max = limits().maxBytes;
  if (size > max) throw new AppError(413, `El vídeo pesa ${(size / 1048576).toFixed(0)} MB y el límite es ${config.thumbMaxMb} MB. Expórtalo con menos calidad (p. ej. 1080p) e inténtalo de nuevo.`);
  return { ext, size };
}

/** Crea un laboratorio (o reinicia el vídeo de uno existente) y prepara la subida. */
export async function startUpload(user, { filename, size, mime, title, notes }, labId = null) {
  const { ext, size: bytes } = checkMeta({ filename, size });
  const name = clean(filename, 200);
  let l;
  if (labId) {
    l = await own(user, labId);
    if (RUNNING.includes(l.status)) throw new AppError(409, 'Espera a que termine (o cancela) el trabajo en curso antes de cambiar el vídeo.');
    await remove(`miniaturas/${l.id}`);
  } else {
    [l] = await sql`insert into thumb_labs(owner_id, title, notes) values (${user.id}, ${clean(title, 120) || name.replace(/\.[^.]+$/, '')}, ${clean(notes, 1500)}) returning *`;
  }
  const video = { filename: name, ext, size: bytes, mime: FORMATS[ext], browserMime: clean(mime, 80), received: 0, key: `miniaturas/${l.id}/video/original.${ext}` };
  fs.rmSync(scratch(video.key), { force: true });
  [l] = await sql`update thumb_labs set video = ${sql.json(video)}, status = 'subiendo', frames = '[]', transcript = null, coverage = null, analysis = null, research = null,
    proposals = '[]', selected = null, final = null, error = null, cancel = false, job_id = null, updated_at = now() where id = ${l.id} returning *`;
  return { ...l, limits: limits() };
}

export async function appendChunk(user, id, offset, buffer) {
  const l = await own(user, id);
  if (l.status !== 'subiendo') throw new AppError(409, 'Este vídeo ya se subió.');
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AppError(400, 'Parte vacía.');
  const f = scratch(l.video.key);
  const have = fs.existsSync(f) ? fs.statSync(f).size : 0;
  if (Number(offset) !== have) throw new AppError(409, `Parte fuera de orden: el servidor tiene ${have} bytes.`, { payload: { received: have } });
  if (have + buffer.length > l.video.size) throw new AppError(400, 'El archivo es mayor de lo anunciado.');
  fs.appendFileSync(f, buffer);
  const received = have + buffer.length;
  await sql`update thumb_labs set video = jsonb_set(video, '{received}', ${sql.json(received)}), updated_at = now() where id = ${l.id}`;
  return { received, size: l.video.size };
}

function streamInfo(meta) {
  const v = (meta.streams || []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = (meta.streams || []).find((s) => s.codec_type === 'audio');
  const duration = Number(meta.format?.duration || v?.duration);
  const rot = Math.abs(Number(v?.side_data_list?.find((x) => x.rotation != null)?.rotation ?? v?.tags?.rotate ?? 0)) % 180;
  const [w, h] = rot === 90 ? [v?.height, v?.width] : [v?.width, v?.height];
  return { v, a, duration, width: w || null, height: h || null };
}

export async function completeUpload(user, id) {
  const l = await own(user, id);
  if (l.status !== 'subiendo') return full(user, id);
  const f = scratch(l.video.key);
  const have = fs.existsSync(f) ? fs.statSync(f).size : 0;
  if (have !== l.video.size) throw new AppError(409, `Faltan datos: recibidos ${have} de ${l.video.size} bytes.`, { payload: { received: have } });
  const fail = async (msg) => {
    await remove(`miniaturas/${l.id}/video`);
    await sql`update thumb_labs set status = 'error', error = ${msg}, video = ${sql.json({ ...l.video, received: 0, rejected: true })}, updated_at = now() where id = ${l.id}`;
    throw new AppError(422, msg);
  };
  let info;
  try { info = streamInfo(await probe(f)); } catch { return fail('El archivo no es un vídeo legible o está dañado. Se ha descartado; sube otro archivo.'); }
  if (!info.v) return fail('El archivo no contiene pista de vídeo. Se ha descartado; sube otro archivo.');
  if (!(info.duration > 0)) return fail('No se pudo medir la duración del vídeo. Se ha descartado; vuelve a exportarlo en MP4.');
  if (info.duration > config.thumbMaxMinutes * 60) return fail(`El vídeo dura ${mmss(info.duration)} y el límite de procesamiento es ${config.thumbMaxMinutes} min. Se ha descartado.`);
  const poster = `miniaturas/${l.id}/poster.jpg`;
  try { await ffmpeg(['-ss', (info.duration * 0.1).toFixed(2), '-i', f, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', scratch(poster)]); await put(poster, scratch(poster), 'image/jpeg'); } catch { /* sin póster */ }
  const video = { ...l.video, received: have, duration: info.duration, width: info.width, height: info.height, vcodec: info.v.codec_name, acodec: info.a?.codec_name || null, hasAudio: !!info.a, poster, uploadedAt: new Date().toISOString() };
  const [u] = await sql`update thumb_labs set video = ${sql.json(video)}, status = 'subido', error = null, updated_at = now() where id = ${l.id} returning *`;
  await changed(u, { status: 'subido' });
  return full(user, id);
}

export async function deleteVideo(user, id) {
  const l = await own(user, id);
  if (RUNNING.includes(l.status)) throw new AppError(409, 'Cancela primero el trabajo en curso.');
  await remove(`miniaturas/${l.id}`);
  await sql`update thumb_labs set video = '{}', status = 'subiendo', frames = '[]', transcript = null, coverage = null, analysis = null, research = null, proposals = '[]', selected = null, final = null, error = null, updated_at = now() where id = ${l.id}`;
  return { ok: true };
}

export async function deleteLab(user, id) {
  const l = await own(user, id);
  await sql`update thumb_labs set cancel = true where id = ${l.id}`;
  if (l.job_id) await sql`update jobs set status = 'cancelado', message = 'Laboratorio eliminado' where id = ${l.job_id} and status = 'en_cola'`;
  await remove(`miniaturas/${l.id}`);
  await sql`delete from thumb_labs where id = ${l.id}`;
  return { ok: true };
}

export async function update(user, id, b) {
  const l = await own(user, id);
  const set = {};
  if (b.title !== undefined) set.title = clean(b.title, 120) || l.title;
  if (b.notes !== undefined) set.notes = clean(b.notes, 1500);
  if (b.selected !== undefined) {
    const n = Number(b.selected);
    if (!l.proposals.some((p) => p.n === n)) throw new AppError(400, 'Propuesta no válida');
    set.selected = n;
  }
  if (!Object.keys(set).length) return full(user, id);
  await sql`update thumb_labs set ${sql(set)}, updated_at = now() where id = ${l.id}`;
  return full(user, id);
}

// ------------------------------------------------------------------ trabajos: lanzar, progreso y cancelación
class Cancelled extends Error {}

async function launch(user, l, kind, status, payload = {}) {
  if (RUNNING.includes(l.status)) throw new AppError(409, 'Ya hay un trabajo en curso en este vídeo.');
  const j = await enqueue(kind, { labId: l.id, ...payload }, { ownerId: user.id });
  const [u] = await sql`update thumb_labs set status = ${status}, job_id = ${j.id}, cancel = false, error = null, updated_at = now() where id = ${l.id} returning *`;
  await changed(u, { status });
  return full(user, l.id);
}

export async function cancel(user, id) {
  const l = await own(user, id);
  if (!RUNNING.includes(l.status)) return full(user, id);
  await sql`update thumb_labs set cancel = true where id = ${l.id}`;
  const queued = l.job_id ? await sql`update jobs set status = 'cancelado', message = 'Cancelado por el usuario', finished_at = now() where id = ${l.job_id} and status = 'en_cola' returning id` : [];
  if (queued.length) {
    const [u] = await sql`update thumb_labs set status = ${stable(l)}, cancel = false, updated_at = now() where id = ${l.id} returning *`;
    await changed(u, { status: u.status, message: 'Cancelado antes de empezar. Tu vídeo sigue cargado.' });
  }
  return full(user, id);
}

/** Envuelve un trabajo del laboratorio: progreso en vivo, cancelación entre pasos y estado coherente si falla. */
function labJob(kind, fn, concurrency = 2) {
  defineJob(kind, async (job, { progress }) => {
    const [l] = await sql`select * from thumb_labs where id = ${job.payload.labId}`;
    if (!l) return 'El laboratorio ya no existe.';
    const ctx = {
      lab: l,
      step: async (v, msg) => { await progress(v, msg); await changed(l, { status: l.status, progress: v, message: msg }); },
      check: async () => { const [r] = await sql`select cancel from thumb_labs where id = ${l.id}`; if (!r || r.cancel) throw new Cancelled(); },
      abort: { stopped: false },
    };
    /**
     * Espera una operación larga (Gemini, FFmpeg…) mostrando el tiempo que lleva y atendiendo «Cancelar» al momento:
     * cada 3 s actualiza el mensaje y comprueba si el usuario canceló, sin esperar a que la operación termine.
     */
    ctx.wait = (promise, v, label) => new Promise((resolve, reject) => {
      const t0 = Date.now();
      let settled = false;
      const finish = (fn, x) => { if (settled) return; settled = true; clearInterval(timer); fn(x); };
      const timer = setInterval(async () => {
        try {
          const [r] = await sql`select cancel from thumb_labs where id = ${l.id}`;
          if (!r || r.cancel) { ctx.abort.stopped = true; return finish(reject, new Cancelled()); }
          if (!settled) await ctx.step(typeof v === 'function' ? v() : v, `${typeof label === 'function' ? label() : label} · ${Math.round((Date.now() - t0) / 1000)} s`);
        } catch { /* el aviso de progreso nunca rompe el trabajo */ }
      }, 3000);
      promise.then((x) => finish(resolve, x), (e) => { ctx.abort.stopped = true; finish(reject, e); });
    });
    try {
      const msg = await fn(job, ctx);
      await changed(l, { status: 'hecho', message: msg });
      return msg;
    } catch (e) {
      const [cur] = await sql`select * from thumb_labs where id = ${l.id}`;
      if (!cur) return 'El laboratorio ya no existe.';
      if (e instanceof Cancelled) {
        await sql`update thumb_labs set status = ${stable(cur)}, cancel = false, error = null, updated_at = now() where id = ${l.id}`;
        await sql`update jobs set status = 'cancelado' where id = ${job.id}`;
        const m = 'Cancelado. Tu vídeo sigue cargado y no se ha perdido nada de lo anterior.';
        await changed(l, { status: 'cancelado', message: m });
        return m;
      }
      await sql`update thumb_labs set status = ${stable(cur)}, error = ${e.message}, updated_at = now() where id = ${l.id}`;
      await changed(l, { status: 'error', message: e.message });
      throw e;
    }
  }, { concurrency });
}

/**
 * Al arrancar el servidor: los trabajos del laboratorio que estaban «en curso» se interrumpieron porque Cénit se cerró.
 * Se marcan como interrumpidos y el laboratorio vuelve a su estado estable (el vídeo y lo ya terminado se conservan),
 * para que el usuario pueda reintentar enseguida en lugar de esperar a que la cola los recupere.
 * Sólo lo llama el proceso que ejecuta la cola (RUN_WORKER=true).
 */
export async function recoverInterrupted() {
  const stuck = await sql`select l.* from thumb_labs l join jobs j on j.id = l.job_id
    where l.status in ('analizando','investigando','creando') and j.status = 'en_curso'`;
  for (const l of stuck) {
    const msg = 'Se interrumpió porque Cénit Studio se cerró antes de terminar. Tu vídeo sigue cargado: vuelve a pulsar el botón para reintentarlo.';
    await sql`update jobs set status = 'error', message = ${msg}, finished_at = now() where id = ${l.job_id}`;
    await sql`update thumb_labs set status = ${stable(l)}, cancel = false, error = ${msg}, updated_at = now() where id = ${l.id}`;
  }
  return stuck.length;
}

// ------------------------------------------------------------------ 2. análisis del vídeo (FUENTE A)
/** Momentos repartidos por todo el vídeo, en orden temporal. */
export function framePlan(duration, max = config.thumbMaxFrames) {
  const n = Math.max(1, Math.min(max, Math.max(8, Math.round(duration / 15)), Math.floor(duration * 2)));
  const seg = duration / n;
  return { n, seg, times: Array.from({ length: n }, (_, i) => Math.min(duration - 0.05, (i + 0.5) * seg)) };
}

/** Tramos de audio a transcribir: todo el audio si cabe en el límite; si no, tramos repartidos (se declara). */
export function audioPlan(duration, maxMinutes = config.thumbMaxAudioMinutes) {
  const max = maxMinutes * 60;
  if (duration <= max) {
    const w = [];
    for (let s = 0; s < duration; s += AUDIO_WINDOW) w.push([s, Math.min(duration, s + AUDIO_WINDOW)]);
    return { full: true, windows: w };
  }
  const n = Math.max(1, Math.floor(max / AUDIO_WINDOW));
  const step = n > 1 ? (duration - AUDIO_WINDOW) / (n - 1) : 0;
  return { full: false, windows: Array.from({ length: n }, (_, k) => [Math.round(k * step), Math.round(k * step) + AUDIO_WINDOW]) };
}

function detail(buf) {
  const px = [...buf];
  const mean = px.reduce((a, b) => a + b, 0) / px.length;
  return { mean, std: Math.sqrt(px.reduce((a, b) => a + (b - mean) ** 2, 0) / px.length) };
}

async function grab(file, t, out) {
  await ffmpeg(['-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=720:-2', '-q:v', '4', out], { timeout: 120000 });
  if (!fs.existsSync(out) || !fs.statSync(out).size) throw new Error('sin fotograma');
  return detail(await grayPixels(out));
}

/** Un fotograma del tramo i; si sale negro, en blanco o en plena transición, prueba otro instante del mismo tramo. */
async function grabFrame(l, file, duration, plan, i) {
  const key = `miniaturas/${l.id}/fotogramas/${String(i + 1).padStart(3, '0')}.jpg`;
  const out = scratch(key);
  let t = plan.times[i], d;
  try { d = await grab(file, t, out); } catch { d = null; }
  if (!d || d.std < 7) {
    for (const dt of [-plan.seg / 3, plan.seg / 3]) {
      const t2 = Math.max(0, Math.min(duration - 0.05, plan.times[i] + dt));
      const tmp = scratch(`${key}.alt.jpg`);
      let d2; try { d2 = await grab(file, t2, tmp); } catch { d2 = null; }
      if (d2 && (!d || d2.std > d.std)) { fs.renameSync(tmp, out); d = d2; t = t2; } else fs.rmSync(tmp, { force: true });
      if (d && d.std >= 7) break;
    }
  }
  if (!d) return null; // instante ilegible: se omite y queda reflejado en la cobertura
  await put(key, out, 'image/jpeg');
  return { t: Math.round(t * 10) / 10, key, lowDetail: d.std < 7 };
}

/** Fotogramas repartidos por todo el vídeo, varios a la vez; se devuelven en orden temporal. */
async function extractFrames(l, file, duration, abort, onDone) {
  const plan = framePlan(duration);
  const got = await parallel(plan.times, FRAME_WORKERS, async (_, i) => { const f = await grabFrame(l, file, duration, plan, i); onDone(); return f; }, abort);
  const frames = got.filter(Boolean).map((f, k) => ({ i: k + 1, ...f }));
  if (!frames.length) throw new AppError(422, 'No se pudo extraer ningún fotograma del vídeo.');
  return { frames, plan };
}

/** Narración en tramos de 2 min transcritos en paralelo; los tiempos se pasan a la escala del vídeo completo. */
async function transcribe(l, file, duration, abort, onDone) {
  const plan = audioPlan(duration);
  const done = [], failed = [];
  const parts = await parallel(plan.windows, AUDIO_WORKERS, async ([a, b], k) => {
    const out = scratch(`miniaturas/${l.id}/audio/${k}.mp3`);
    try {
      try { await ffmpeg(['-ss', String(a), '-t', String(b - a), '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', out], { timeout: 300000 }); }
      catch { failed.push({ from: a, to: b, why: 'no se pudo extraer el audio' }); return []; }
      if (abort.stopped) throw new Cancelled();
      const ch = await charge(l.owner_id, 'texto.analisis', 1, { thumbLab: l.id, transcribe: [a, b] });
      try {
        const t = await transcribeAudio(fs.readFileSync(out), 'audio/mpeg', { timeout: GEMINI_TIMEOUT, attempts: 2 });
        done.push([a, b]);
        return t.segments.filter((s) => s.start + a < b + 1).map((s) => ({ start: Math.round((s.start + a) * 10) / 10, end: Math.round(Math.min(s.end + a, b) * 10) / 10, text: s.text }));
      } catch (e) {
        if (e.status === 422) { done.push([a, b]); return []; } // tramo sin voz: analizado, sin narración
        await ch.refund(e.message);
        failed.push({ from: a, to: b, why: e.message.slice(0, 200) });
        return [];
      }
    } finally { fs.rmSync(out, { force: true }); onDone(); }
  }, abort);
  done.sort((x, y) => x[0] - y[0]);
  failed.sort((x, y) => x.from - y.from);
  return { segments: parts.flat().sort((x, y) => x.start - y.start), done, failed, full: plan.full && !failed.length };
}

const transcriptText = (segs, max = 60000) => {
  let s = segs.map((x) => `[${mmss(x.start)}] ${x.text}`).join('\n');
  const cut = s.length > max;
  if (cut) s = s.slice(0, max);
  return { text: s, cut };
};

/** Imágenes en orden con su etiqueta «Fotograma k (mm:ss)». */
async function frameParts(frames) {
  const parts = [];
  for (const f of frames) {
    parts.push({ text: `Fotograma ${f.i} (${mmss(f.t)}):` });
    parts.push({ mime: 'image/jpeg', data: fs.readFileSync(await localPath(f.key)).toString('base64') });
  }
  return parts;
}

/** Ajusta la respuesta del modelo a lo que existe de verdad en el vídeo (fotogramas y tiempos reales). */
export function normalizeReport(r, frames, segments, duration) {
  const valid = (k) => Number.isInteger(Number(k)) && frames.some((f) => f.i === Number(k));
  const frameAt = (k) => frames.find((f) => f.i === Number(k));
  const inVideo = (t) => Number.isFinite(Number(t)) && Number(t) >= 0 && Number(t) <= duration + 1;
  const nearSeg = (t) => segments.find((s) => Math.abs(s.start - t) < 15 || (t >= s.start && t <= s.end));
  const discarded = [];
  const momentos = (Array.isArray(r.momentos) ? r.momentos : []).map((m) => {
    const f = valid(m.fotograma) ? frameAt(m.fotograma) : null;
    const t = f ? f.t : inVideo(m.tiempo) && nearSeg(Number(m.tiempo)) ? Number(m.tiempo) : null;
    if (t == null) { discarded.push(clean(m.descripcion, 120)); return null; }
    return { tipo: ['impacto', 'tension', 'sorpresa'].includes(m.tipo) ? m.tipo : 'impacto', fotograma: f?.i ?? null, tiempo: t, descripcion: clean(m.descripcion, 300), evidencia: clean(m.evidencia, 20) || (f ? 'visual' : 'narracion'), cita: clean(m.cita, 240), potencial: Math.max(1, Math.min(5, Math.round(Number(m.potencial_miniatura) || 3))) };
  }).filter((m) => m && m.descripcion).sort((a, b) => a.tiempo - b.tiempo);
  const framesOf = (a) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter(valid))];
  const elementos = (Array.isArray(r.elementos) ? r.elementos : []).map((e) => ({ nombre: clean(e.nombre, 80), tipo: clean(e.tipo, 20) || 'objeto', fotogramas: framesOf(e.fotogramas) }))
    .filter((e) => e.nombre && (e.fotogramas.length || segments.some((s) => s.text.toLowerCase().includes(e.nombre.toLowerCase().split(' ')[0])))).slice(0, 16);
  const imagenes = (Array.isArray(r.imagenes_representativas) ? r.imagenes_representativas : []).filter((x) => valid(x.fotograma)).map((x) => ({ fotograma: Number(x.fotograma), tiempo: frameAt(x.fotograma).t, por_que: clean(x.por_que, 240) })).slice(0, 8);
  const mc = r.mejor_concepto || {};
  let mcFrames = framesOf(mc.fotogramas);
  if (!mcFrames.length) mcFrames = imagenes.slice(0, 2).map((x) => x.fotograma);
  if (!mcFrames.length && momentos.find((m) => m.fotograma)) mcFrames = [momentos.find((m) => m.fotograma).fotograma];
  const tr = r.texto_recomendado || {};
  const emo = clean(r.emocion_principal, 30)?.toLowerCase() || 'curiosidad';
  let queries = list(r.busquedas_youtube, 3, 100);
  if (!queries.length) queries = [clean(r.tema, 100)].filter(Boolean);
  return {
    titulo_sugerido: clean(r.titulo_sugerido, 120), tema: clean(r.tema, 300), idea_principal: clean(r.idea_principal, 500), historia: clean(r.historia, 900),
    problema: clean(r.problema, 400), promesa: clean(r.promesa, 400), emocion_principal: emo, emociones_secundarias: list(r.emociones_secundarias, 4, 30),
    nicho: clean(r.nicho, 80), idioma: (clean(r.idioma, 5) || 'es').slice(0, 2).toLowerCase(),
    momentos, elementos, imagenes_representativas: imagenes, curiosidad: list(r.curiosidad, 6), revelaciones_a_evitar: list(r.revelaciones_a_evitar, 6),
    mejor_concepto: { descripcion: clean(mc.descripcion, 500), fotogramas: mcFrames, por_que: clean(mc.por_que, 400) },
    no_mostrar: list(r.no_mostrar, 8), texto_recomendado: { usar: tr.usar !== false && !!clean(tr.frase, 60), frase: clean(tr.frase, 60), alternativas: list(tr.alternativas, 4, 60), por_que: clean(tr.por_que, 300) },
    busquedas_youtube: queries, limitaciones: list(r.limitaciones, 6), descartados: discarded.filter(Boolean),
  };
}

export async function requestAnalysis(user, id) {
  const l = await own(user, id);
  if (!l.video?.duration) throw new AppError(400, 'Sube primero el vídeo (y espera a que termine la subida).');
  return launch(user, l, 'miniatura.analizar', 'analizando');
}

labJob('miniatura.analizar', async (job, { lab: l, step, check, wait, abort }) => {
  const file = await localPath(l.video.key).catch(() => null);
  if (!file || !fs.existsSync(file)) throw new AppError(410, 'El archivo de vídeo ya no está en el servidor: vuelve a subirlo.');
  const D = l.video.duration;
  await step(0.02, `Preparando el análisis de ${mmss(D)} de vídeo…`);
  await check();
  await remove(`miniaturas/${l.id}/fotogramas`);
  // Fotogramas y narración a la vez (son independientes); el progreso combina ambos.
  const nf = framePlan(D).n, na = l.video.hasAudio ? audioPlan(D).windows.length : 0;
  let df = 0, da = 0;
  const prog = () => 0.03 + 0.72 * (na ? 0.35 * (df / nf) + 0.65 * (da / na) : df / nf);
  const label = () => `Fotogramas ${df}/${nf}${na ? ` · Narración: ${da}/${na} tramos de 2 min transcritos` : ''}`;
  const tick = () => step(prog(), label()).catch(() => {});
  const [{ frames, plan }, tr] = await wait(Promise.all([
    extractFrames(l, file, D, abort, () => { df++; tick(); }),
    na ? transcribe(l, file, D, abort, () => { da++; tick(); }) : Promise.resolve({ segments: [], done: [], failed: [], full: true }),
  ]), prog, label);
  await check();
  const words = tr.segments.reduce((a, s) => a + s.text.split(/\s+/).length, 0);
  const transcribedSec = tr.done.reduce((a, [x, y]) => a + (y - x), 0);
  const tt = transcriptText(tr.segments);
  const coverage = {
    method: 'muestreo de fotogramas + transcripción de la narración',
    duration: D, frames: frames.length, framesPlanned: plan.n, intervalSec: Math.round(plan.seg * 10) / 10,
    framesNote: `Se analizaron ${frames.length} fotogramas repartidos por todo el vídeo (uno cada ~${Math.round(plan.seg)} s), no cada fotograma.`,
    audio: l.video.hasAudio ? { present: true, transcribedSec: Math.round(Math.min(transcribedSec, D)), full: tr.full, ranges: tr.done, failed: tr.failed, words, speech: tr.segments.length > 0 } : { present: false },
    audioNote: !l.video.hasAudio ? 'El vídeo no tiene pista de audio: el análisis se basa sólo en las imágenes.'
      : !tr.segments.length && !tr.failed.length ? 'No se detectó narración ni voz en el audio: el análisis se basa en las imágenes.'
      : tr.full ? `Narración transcrita completa (${words} palabras).`
      : `Sólo se transcribieron ${mmss(Math.min(transcribedSec, D))} de ${mmss(D)} de audio${tr.failed.length ? ` (fallaron ${tr.failed.length} tramo(s))` : ` (límite de ${config.thumbMaxAudioMinutes} min, tramos repartidos)`}.`,
    transcriptCut: tt.cut, complete: false,
  };
  await step(0.78, 'Comprendiendo el vídeo: tema, historia, emoción y momentos clave…');
  const ch = await charge(l.owner_id, 'texto.analisis', 1, { thumbLab: l.id, report: true });
  let report;
  try {
    const r = await wait(gemini.ask({
      json: true, pro: true, temperature: 0.3, timeout: 240000, attempts: 2, op: 'miniatura.análisis',
      system: 'Analizas el vídeo del creador para diseñar su miniatura de YouTube. Sólo describes lo que se VE en los fotogramas o se OYE en la transcripción. Nunca inventas escenas, personajes, objetos, acontecimientos ni afirmaciones. Cada momento cita un fotograma real (número) o un tiempo real de la transcripción. Si algo no se puede saber con los fotogramas y la narración, lo dices en «limitaciones». Respondes en español.',
      parts: await frameParts(frames),
      prompt: `Vídeo: «${l.video.filename}» · duración ${mmss(D)} · ${l.video.width}×${l.video.height}.
${l.notes ? `Contexto que da el creador (úsalo sólo si coincide con lo que se ve u oye): ${l.notes}\n` : ''}Arriba tienes ${frames.length} fotogramas en orden temporal, repartidos por TODO el vídeo (muestreo: uno cada ~${Math.round(plan.seg)} s).
${tt.text ? `TRANSCRIPCIÓN DE LA NARRACIÓN${tr.full ? '' : ' (PARCIAL: sólo algunos tramos)'}${tt.cut ? ' (recortada)' : ''}:\n"""\n${tt.text}\n"""` : 'No hay narración transcrita: básate sólo en las imágenes.'}

Devuelve JSON:
{"titulo_sugerido": string, "tema": string (de qué trata realmente), "idea_principal": string (qué debe comprender el espectador), "historia": string (narrativa en 2–4 frases),
 "problema": string, "promesa": string (qué promete el vídeo al espectador), "emocion_principal": una de ${JSON.stringify(EMOTIONS)} u otra, "emociones_secundarias": [string],
 "nicho": string, "idioma": código ISO de 2 letras del vídeo,
 "momentos": [{"tipo": "impacto"|"tension"|"sorpresa", "fotograma": número de fotograma o null, "tiempo": segundos, "descripcion": string, "evidencia": "visual"|"narracion"|"ambos", "cita": frase literal de la transcripción o null, "potencial_miniatura": 1-5}],
 "elementos": [{"nombre": string, "tipo": "personaje"|"objeto"|"escena"|"lugar"|"texto", "fotogramas": [número]}],
 "imagenes_representativas": [{"fotograma": número, "por_que": string}],
 "curiosidad": [información que despierta curiosidad SIN revelar el desenlace], "revelaciones_a_evitar": [lo que la miniatura no debe destripar],
 "mejor_concepto": {"descripcion": idea visual más potente para la miniatura, "fotogramas": [números en los que se basa], "por_que": string},
 "no_mostrar": [elementos que distraen, confunden o revelan demasiado],
 "texto_recomendado": {"usar": boolean, "frase": frase de 2–5 palabras o null, "alternativas": [string], "por_que": string},
 "busquedas_youtube": [3 búsquedas concretas en el idioma del vídeo para encontrar vídeos de YouTube sobre ESTE mismo tema],
 "limitaciones": [qué no se pudo comprobar]}`,
    }), 0.8, 'Comprendiendo el vídeo: tema, historia, emoción y momentos clave');
    report = normalizeReport(r.data, frames, tr.segments, D);
  } catch (e) { await ch.refund(e.message); throw e; }
  if (!report.tema) throw new AppError(502, 'La IA no devolvió un informe utilizable. Vuelve a intentarlo.');
  await check();
  await sql`update thumb_labs set frames = ${sql.json(frames)}, transcript = ${sql.json({ segments: tr.segments })}, coverage = ${sql.json(coverage)}, analysis = ${sql.json(report)},
    research = null, proposals = '[]', selected = null, final = null, status = 'analizado', error = null, title = ${l.title === l.video.filename.replace(/\.[^.]+$/, '') && report.titulo_sugerido ? report.titulo_sugerido : l.title}, updated_at = now() where id = ${l.id}`;
  return `Vídeo analizado: ${frames.length} fotogramas${l.video.hasAudio ? ` y ${words} palabras de narración` : ''}.`;
}, 2);

// ------------------------------------------------------------------ 3. investigación de YouTube (FUENTE B)
const rank = (arr, get) => {
  const vals = arr.map(get).filter((x) => x != null).sort((a, b) => a - b);
  return (x) => { const v = get(x); if (v == null || !vals.length) return 0; let k = 0; while (k < vals.length && vals[k] <= v) k++; return k / vals.length; };
};

/** Métricas públicas y puntuación de rendimiento (relativa al conjunto encontrado). No hay CTR: YouTube no lo publica. */
export function scoreReferences(videos, channels, now = Date.now()) {
  const subs = new Map(channels.map((c) => [c.id, c]));
  const rows = videos.map((v) => {
    const c = subs.get(v.channel_id);
    const days = Math.max(1, (now - Date.parse(v.published_at)) / 86400e3);
    return { ...v, channel_title: v.channel_title || c?.title || null, subscribers: c?.subscribers ?? null, days: Math.round(days), viewsPerDay: v.views != null ? Math.round(v.views / days) : null, viewsPerSub: c?.subscribers ? Math.round((v.views / c.subscribers) * 100) / 100 : null };
  });
  const rD = rank(rows, (x) => x.viewsPerDay), rS = rank(rows, (x) => x.viewsPerSub), rV = rank(rows, (x) => x.views);
  for (const x of rows) {
    x.score = Math.round((0.4 * rD(x) + 0.35 * (x.viewsPerSub != null ? rS(x) : rD(x)) + 0.25 * rV(x)) * 100);
    x.why = [x.viewsPerDay != null && `${x.viewsPerDay.toLocaleString('es')} vistas/día`, x.viewsPerSub != null && `${x.viewsPerSub}× vistas por suscriptor`, `${(x.views || 0).toLocaleString('es')} vistas en ${x.days} días`].filter(Boolean);
  }
  return rows.sort((a, b) => b.score - a.score);
}

export async function requestResearch(user, id, body = {}) {
  const l = await own(user, id);
  if (!l.analysis) throw new AppError(400, 'Primero hay que analizar tu vídeo: la búsqueda se basa en su contenido real.');
  const queries = list(body.queries?.length ? body.queries : l.analysis.busquedas_youtube, 3, 100);
  if (!queries.length) throw new AppError(400, 'Indica al menos una búsqueda.');
  return launch(user, l, 'miniatura.investigar', 'investigando', { queries });
}

async function thumbBytes(url) {
  const res = await call('YouTube imágenes', 'miniatura', url, {}, { raw: true, attempts: 2, timeout: 20000 });
  return Buffer.from(await res.arrayBuffer());
}

labJob('miniatura.investigar', async (job, { lab: l, step, check, wait }) => {
  const a = l.analysis;
  const lang = a.idioma || 'es';
  const vertical = l.video.duration <= 180 && l.video.height > l.video.width;
  const found = new Map();
  let units = 0;
  for (const [k, q] of job.payload.queries.entries()) {
    await check();
    await step(0.05 + (0.25 * k) / job.payload.queries.length, `Buscando en YouTube: «${q}»…`);
    const r = await yt.searchVideos({ q, language: lang, order: 'relevance', max: 25 });
    units += r.units;
    r.ids.forEach((vid) => found.set(vid, [...(found.get(vid) || []), q]));
  }
  if (!found.size) throw new AppError(404, 'YouTube no devolvió vídeos para esas búsquedas. Cámbialas y vuelve a intentarlo.');
  await step(0.32, `Midiendo el rendimiento público de ${found.size} vídeos…`);
  const vids = await yt.videos([...found.keys()]);
  const chans = await yt.channels({ ids: [...new Set(vids.map((v) => v.channel_id))] });
  units += Math.ceil(vids.length / 50) + Math.ceil(chans.length / 50);
  const sameFormat = vids.filter((v) => (vertical ? v.is_short : !v.is_short));
  const pool = scoreReferences(sameFormat.length >= 4 ? sameFormat : vids, chans).filter((v) => v.thumbnail).slice(0, 20);
  await check();
  const parts = [];
  let k = 0;
  for (const v of pool) {
    k++;
    await step(0.35 + (0.25 * k) / pool.length, `Descargando miniaturas de referencia (${k}/${pool.length})…`);
    try {
      const buf = await thumbBytes(v.thumbnail);
      parts.push({ text: `Referencia ${k}: «${v.title}» — canal ${v.channel_title || '?'} · ${(v.views || 0).toLocaleString('es')} vistas · ${v.viewsPerDay} vistas/día${v.viewsPerSub != null ? ` · ${v.viewsPerSub} vistas/suscriptor` : ''}` });
      parts.push({ mime: 'image/jpeg', data: buf.toString('base64') });
      v.k = k; v.imageAnalyzed = true;
    } catch { v.k = k; v.imageAnalyzed = false; parts.push({ text: `Referencia ${k}: «${v.title}» (miniatura no disponible: analiza sólo el título)` }); }
  }
  await check();
  await step(0.65, 'Analizando estilos, emociones y composiciones de las miniaturas…');
  const ch = await charge(l.owner_id, 'texto.analisis', 1, { thumbLab: l.id, research: true });
  let r;
  try {
    r = (await wait(gemini.ask({
      json: true, pro: true, temperature: 0.3, timeout: 240000, attempts: 2, op: 'miniatura.referencias', parts,
      system: 'Analizas miniaturas de YouTube de vídeos destacados para extraer patrones visuales. Describes sólo lo que se ve en cada miniatura. No afirmas datos que no tienes: el CTR de otros canales NO es público, nunca lo menciones como conocido. Respondes en español.',
      prompt: `VÍDEO DEL CREADOR (FUENTE A): tema «${a.tema}»; idea principal «${a.idea_principal}»; emoción «${a.emocion_principal}»; nicho «${a.nicho || '—'}».
Arriba hay ${pool.length} vídeos de YouTube encontrados con búsquedas sobre ese tema (${job.payload.queries.map((q) => `«${q}»`).join(', ')}), ordenados por rendimiento público (vistas/día y vistas/suscriptor).
Devuelve JSON:
{"referencias": [{"k": número, "relacionada": boolean (¿trata del mismo tema o uno muy cercano?), "estilo": string, "emocion": string, "composicion": string, "elementos_que_atraen": [string], "texto_en_miniatura": string o null, "colores": [string]}],
 "patrones": [{"id": "P1", "nombre": string, "descripcion": string, "referencias": [k de las miniaturas RELACIONADAS que lo usan], "por_que_funciona": string}],
 "estilos_repetidos": [string], "emociones": [string], "composiciones": [string], "elementos_atencion": [string], "enfoques_creadores": [cómo cuentan visualmente otros creadores este tema], "que_evitar": [string], "resumen": string}
Un patrón sólo cuenta si aparece en al menos 2 miniaturas relacionadas.`,
    }), 0.7, 'Analizando estilos, emociones y composiciones de las miniaturas')).data;
  } catch (e) { await ch.refund(e.message); throw e; }
  const meta = new Map((Array.isArray(r.referencias) ? r.referencias : []).map((x) => [Number(x.k), x]));
  const refs = pool.map((v) => {
    const m = meta.get(v.k) || {};
    return { k: v.k, id: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, title: v.title, channel_id: v.channel_id, channel_title: v.channel_title, thumbnail: v.thumbnail, published_at: v.published_at, duration_sec: v.duration_sec, is_short: v.is_short,
      views: v.views, likes: v.likes, subscribers: v.subscribers, viewsPerDay: v.viewsPerDay, viewsPerSub: v.viewsPerSub, score: v.score, why: v.why, queries: found.get(v.id) || [], imageAnalyzed: v.imageAnalyzed,
      related: m.relacionada !== false, style: clean(m.estilo, 200), emotion: clean(m.emocion, 60), composition: clean(m.composicion, 300), attention: list(m.elementos_que_atraen, 6, 120), text: clean(m.texto_en_miniatura, 80), colors: list(m.colores, 5, 30) };
  });
  const related = new Set(refs.filter((x) => x.related && x.imageAnalyzed).map((x) => x.k));
  const patterns = (Array.isArray(r.patrones) ? r.patrones : []).map((p) => {
    const used = [...new Set((Array.isArray(p.referencias) ? p.referencias : []).map(Number).filter((x) => related.has(x)))];
    return { name: clean(p.nombre, 100), description: clean(p.descripcion, 400), refs: used, frequency: used.length, why: clean(p.por_que_funciona, 300) };
  }).filter((p) => p.name && p.frequency >= 2).sort((x, y) => y.frequency - x.frequency).map((p, i) => ({ id: `P${i + 1}`, ...p }));
  const research = {
    queries: job.payload.queries, language: lang, format: vertical ? 'shorts' : 'largos', fetchedAt: new Date().toISOString(), quotaUnits: units,
    candidates: found.size, references: refs.filter((x) => x.related).slice(0, 12), discarded: refs.filter((x) => !x.related).map((x) => ({ k: x.k, title: x.title, url: x.url })),
    patterns, styles: list(r.estilos_repetidos), emotions: list(r.emociones), compositions: list(r.composiciones), attention: list(r.elementos_atencion), approaches: list(r.enfoques_creadores), avoid: list(r.que_evitar), summary: clean(r.resumen, 800),
    note: 'Rendimiento estimado con datos públicos (vistas, vistas por día y vistas por suscriptor), comparados entre los vídeos encontrados. YouTube no publica el CTR ni las impresiones de otros canales.',
  };
  if (!research.references.length) throw new AppError(422, 'Ninguno de los vídeos encontrados trata el mismo tema que el tuyo. Cambia las búsquedas e inténtalo de nuevo.');
  await sql`update thumb_labs set research = ${sql.json(research)}, status = ${l.proposals?.length ? 'listo' : 'investigado'}, error = null, updated_at = now() where id = ${l.id}`;
  return `${research.references.length} referencias relacionadas y ${patterns.length} patrones visuales encontrados (${units} unidades de cuota).`;
}, 2);

// ------------------------------------------------------------------ 4. propuestas (FUENTE A + FUENTE B)
const words = (s) => new Set(String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-zñ0-9]+/).filter((w) => w.length > 3));
export function similarity(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return n / (A.size + B.size - n);
}

/** Comprueba que las 3 propuestas se basan en el vídeo real, usan patrones existentes y son distintas entre sí. */
export function validateProposals(list, frames, patterns, duration) {
  const problems = [];
  const byType = {};
  for (const p of Array.isArray(list) ? list : []) if (PROPOSAL_TYPES[p.tipo] && !byType[p.tipo]) byType[p.tipo] = p;
  const out = [];
  for (const [tipo, def] of Object.entries(PROPOSAL_TYPES)) {
    const p = byType[tipo];
    if (!p) { problems.push(`falta la propuesta «${tipo}»`); continue; }
    const fr = [...new Set((p.representa?.fotogramas || []).map(Number).filter((k) => frames.some((f) => f.i === k)))].slice(0, 3);
    const times = (p.representa?.tiempos || []).map(Number).filter((t) => Number.isFinite(t) && t >= 0 && t <= duration + 1).slice(0, 3);
    if (!fr.length) problems.push(`la propuesta «${tipo}» no cita ningún fotograma real del vídeo`);
    const pats = [...new Set((p.patrones || []).map(String).filter((id) => patterns.some((x) => x.id === id)))];
    if (tipo === 'patron' && !pats.length) problems.push('la propuesta «patron» debe usar al menos un patrón encontrado en YouTube (P1, P2…)');
    if (!clean(p.prompt_imagen, 2000)) problems.push(`la propuesta «${tipo}» no tiene prompt de imagen`);
    out.push({ n: def.n, tipo, label: def.label, title: clean(p.titulo, 100), concept: clean(p.concepto, 600), represents: { description: clean(p.representa?.descripcion, 400), frames: fr, times, quote: clean(p.representa?.cita, 200) },
      patterns: pats, why: clean(p.por_que_atrae, 500), text: clean(p.texto, 40), composition: clean(p.composicion, 500), prompt: clean(p.prompt_imagen, 2000), differences: clean(p.diferencias, 500) });
  }
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const s = similarity(`${out[i].concept} ${out[i].composition}`, `${out[j].concept} ${out[j].composition}`);
    if (s > 0.55) problems.push(`las propuestas ${out[i].n} y ${out[j].n} son casi iguales: cambia idea y composición de una de ellas`);
  }
  return { proposals: out, problems };
}

/** Fotogramas que verá el director creativo: los citados en el informe y, hasta completar, otros repartidos. */
export function pickFrames(a, frames, max = 16) {
  const want = new Set([...a.mejor_concepto.fotogramas, ...a.imagenes_representativas.map((x) => x.fotograma), ...a.momentos.map((m) => m.fotograma).filter(Boolean)]);
  const chosen = frames.filter((f) => want.has(f.i)).slice(0, max);
  const rest = frames.filter((f) => !want.has(f.i));
  const room = Math.min(max - chosen.length, rest.length);
  for (let k = 0; k < room; k++) chosen.push(rest[Math.floor((k * rest.length) / room)]);
  return chosen.sort((x, y) => x.i - y.i);
}

async function renderProposalImage(l, p, { force = 'ia' } = {}) {
  const key = `miniaturas/${l.id}/propuestas/${p.n}-${Date.now()}.png`;
  const out = scratch(key);
  const fit = ['-frames:v', '1', '-vf', `scale=${THUMB_W}:${THUMB_H}:force_original_aspect_ratio=increase,crop=${THUMB_W}:${THUMB_H}`];
  const cited = p.represents.frames.map((k) => l.frames.find((f) => f.i === k)).filter(Boolean);
  if (force === 'ia') {
    const ch = await charge(l.owner_id, 'imagen.generar', 1, { thumbLab: l.id, proposal: p.n });
    try {
      const refs = [];
      for (const f of cited) refs.push({ label: `Fotograma real del vídeo del creador (${mmss(f.t)}): respeta sus personajes, objetos, lugar y aspecto`, mime: 'image/jpeg', data: fs.readFileSync(await localPath(f.key)).toString('base64') });
      const els = (l.analysis.elementos || []).map((e) => e.nombre).slice(0, 10).join(', ');
      const img = await gemini.image({ aspect: '16:9', refs, prompt: `${p.prompt}. YouTube thumbnail, 16:9, bold and simple composition with one clear focal point, strong contrast, readable at very small size. Base it ONLY on what appears in the reference frames from the creator's real video${els ? ` (real elements: ${els})` : ''}; do not add events, people or objects that are not in the video. Leave clean space for a short headline that will be added later: do NOT render any text, letters, numbers, logos or watermarks.` });
      const raw = `${out}.raw`;
      fs.writeFileSync(raw, img.buffer);
      try { await ffmpeg(['-i', raw, ...fit, out]); } finally { fs.rmSync(raw, { force: true }); }
      await put(key, out, 'image/png');
      return { key, source: 'ia', note: `Generada con IA a partir de ${cited.length} fotograma(s) real(es) de tu vídeo.` };
    } catch (e) {
      await ch.refund(e.message);
      if (!cited.length) throw e;
      const r = await renderProposalImage(l, p, { force: 'fotograma' });
      return { ...r, note: `La IA de imágenes no estuvo disponible (${e.message.slice(0, 160)}). Base: fotograma real ${mmss(cited[0].t)} de tu vídeo; puedes reintentar la imagen con IA.`, aiError: e.message.slice(0, 300) };
    }
  }
  const f = force.frame ? l.frames.find((x) => x.i === force.frame) : cited[0];
  if (!f) throw new AppError(400, 'Fotograma no válido');
  // Fotograma original a máxima calidad desde el vídeo (no la copia reducida del análisis)
  const video = await localPath(l.video.key).catch(() => null);
  if (video && fs.existsSync(video)) await ffmpeg(['-ss', String(f.t), '-i', video, ...fit, out]);
  else await ffmpeg(['-i', await localPath(f.key), ...fit, out]);
  await put(key, out, 'image/png');
  return { key, source: 'fotograma', frame: f.i, note: `Fotograma real de tu vídeo (${mmss(f.t)}).` };
}

export async function requestProposals(user, id, body = {}) {
  const l = await own(user, id);
  if (!l.analysis) throw new AppError(400, 'Primero hay que analizar tu vídeo: las miniaturas no se crean sin analizarlo.');
  if (!l.research) throw new AppError(400, 'Primero busca referencias en YouTube: las propuestas combinan tu vídeo con esa investigación.');
  return launch(user, l, 'miniatura.crear', 'creando', { feedback: clean(body.feedback, 600) });
}

labJob('miniatura.crear', async (job, { lab: l, step, check, wait, abort }) => {
  const a = l.analysis, R = l.research;
  const chosen = pickFrames(a, l.frames);
  const tt = transcriptText(l.transcript?.segments || [], 20000);
  const prev = (l.proposals || []).map((p) => `${p.n}. ${p.title}: ${p.concept}`).join('\n');
  await step(0.05, 'Cruzando tu vídeo con los patrones de YouTube…');
  const ch = await charge(l.owner_id, 'texto.guion', 1, { thumbLab: l.id, strategy: true });
  let v;
  try {
    const parts = await frameParts(chosen);
    const base = `FUENTE A — EL VÍDEO DEL CREADOR (lo que REALMENTE contiene):
${JSON.stringify({ tema: a.tema, idea_principal: a.idea_principal, historia: a.historia, problema: a.problema, promesa: a.promesa, emocion_principal: a.emocion_principal, emociones_secundarias: a.emociones_secundarias, momentos: a.momentos, elementos: a.elementos, mejor_concepto: a.mejor_concepto, curiosidad: a.curiosidad, revelaciones_a_evitar: a.revelaciones_a_evitar, no_mostrar: a.no_mostrar, texto_recomendado: a.texto_recomendado })}
Fotogramas disponibles (arriba, con su número y tiempo): ${chosen.map((f) => `${f.i} (${mmss(f.t)})`).join(', ')}.
${tt.text ? `Narración:\n"""\n${tt.text}\n"""` : 'Sin narración.'}

FUENTE B — INVESTIGACIÓN DE YOUTUBE (vídeos destacados del mismo tema):
Patrones: ${JSON.stringify(R.patterns.map((p) => ({ id: p.id, nombre: p.name, descripcion: p.description, frecuencia: `${p.frequency} miniaturas`, por_que: p.why })))}
Estilos repetidos: ${R.styles.join('; ') || '—'} · Emociones: ${R.emotions.join('; ') || '—'} · Composiciones: ${R.compositions.join('; ') || '—'} · Enfoques: ${R.approaches.join('; ') || '—'} · Evitar: ${R.avoid.join('; ') || '—'}
Referencias: ${JSON.stringify(R.references.slice(0, 10).map((x) => ({ titulo: x.title, estilo: x.style, composicion: x.composition, texto: x.text })))}

${prev ? `Propuestas anteriores que el creador quiere cambiar (haz otras distintas):\n${prev}\n` : ''}${job.payload.feedback ? `Indicaciones del creador: ${job.payload.feedback}\n` : ''}
Crea EXACTAMENTE 3 propuestas ORIGINALES (nunca copies una miniatura de referencia):
1. tipo "curiosidad": ${PROPOSAL_TYPES.curiosidad.goal}.
2. tipo "emocion": ${PROPOSAL_TYPES.emocion.goal}.
3. tipo "patron": ${PROPOSAL_TYPES.patron.goal}.
Prioridad: 1) representar correctamente el vídeo, 2) crear curiosidad, 3) usar patrones atractivos de YouTube, 4) composición sencilla y clara, 5) originalidad con potencial de clic.
Las tres deben tener idea, composición y enfoque DIFERENTES. Ninguna puede mostrar escenas, personas, objetos o hechos que no estén en los fotogramas o la narración.
JSON: {"propuestas": [{"tipo": "curiosidad"|"emocion"|"patron", "titulo": string, "concepto": string,
 "representa": {"descripcion": qué escena, mensaje o idea del vídeo representa, "fotogramas": [números de fotogramas reales en los que se basa], "tiempos": [segundos], "cita": frase de la narración o null},
 "patrones": ["P1"…] usados como inspiración, "por_que_atrae": string, "texto": texto corto (máx. 4 palabras) o null si no necesita, "composicion": distribución de elementos, plano, colores y dónde va el texto,
 "prompt_imagen": prompt en INGLÉS para el generador de imágenes (sin texto escrito en la imagen), "diferencias": en qué se diferencia de las otras dos}]}`;
    let tries = 0, problems = [];
    for (;;) {
      await check();
      const r = await wait(gemini.ask({ json: true, pro: true, temperature: 0.8, timeout: 240000, attempts: 2, op: 'miniatura.propuestas', parts,
        system: 'Eres director creativo de miniaturas de YouTube. Diseñas miniaturas originales que representan fielmente el vídeo real del creador y aprovechan los patrones visuales que funcionan en su nicho, sin copiar ninguna miniatura. Respondes en español (salvo el prompt de imagen, en inglés).',
        prompt: problems.length ? `${base}\n\nTu respuesta anterior tenía estos problemas, corrígelos: ${problems.join('; ')}.` : base }), 0.1 + tries * 0.05, 'Diseñando tres conceptos a partir de tu vídeo y de YouTube');
      v = validateProposals(r.data?.propuestas, chosen, R.patterns, l.video.duration);
      problems = v.problems;
      if (!problems.length) break;
      if (++tries >= 3) throw new AppError(502, `La IA no produjo tres propuestas fieles y distintas: ${problems.join('; ')}. Vuelve a generarlas.`);
      await step(0.1 + tries * 0.05, 'Corrigiendo las propuestas para que se basen en tu vídeo y sean distintas…');
    }
  } catch (e) { await ch.refund(e.message); throw e; }
  // Las tres imágenes se generan a la vez.
  await check();
  let ready = 0;
  const imgLabel = () => `Generando las imágenes de las 3 propuestas (${ready}/3 listas)`;
  const proposals = await wait(parallel(v.proposals, 3, async (p) => {
    const img = await renderProposalImage({ ...l, analysis: a }, p);
    ready++;
    return { ...p, image: img, frameRefs: p.represents.frames.map((k) => l.frames.find((f) => f.i === k)).filter(Boolean), patternRefs: p.patterns.map((id) => R.patterns.find((x) => x.id === id)).filter(Boolean) };
  }, abort), () => 0.3 + 0.2 * ready, imgLabel);
  await check();
  await sql`update thumb_labs set proposals = ${sql.json(proposals)}, selected = null, final = null, status = 'listo', error = null, updated_at = now() where id = ${l.id}`;
  const fallback = proposals.filter((p) => p.image.source !== 'ia').length;
  return `Tres propuestas listas${fallback ? ` (${fallback} con fotograma real como base porque la IA de imágenes falló)` : ''}.`;
}, 1);

/** Regenera sólo la imagen de una propuesta: con IA o desde un fotograma real elegido. */
export async function redoProposalImage(user, id, n, { mode = 'ia', frame } = {}) {
  const l = await own(user, id);
  if (RUNNING.includes(l.status)) throw new AppError(409, 'Espera a que termine el trabajo en curso.');
  const p = l.proposals.find((x) => x.n === Number(n));
  if (!p) throw new AppError(404, 'Propuesta no encontrada');
  if (mode !== 'ia' && frame != null && !l.frames.some((f) => f.i === Number(frame))) throw new AppError(400, 'Fotograma no válido');
  const img = await renderProposalImage(l, p, { force: mode === 'ia' ? 'ia' : { frame: frame != null ? Number(frame) : p.represents.frames[0] } });
  const proposals = l.proposals.map((x) => (x.n === p.n ? { ...x, image: img } : x));
  await sql`update thumb_labs set proposals = ${sql.json(proposals)}, updated_at = now() where id = ${l.id}`;
  return full(user, id);
}

/** Imagen hecha fuera (p. ej. Google Flow) para una propuesta: se ajusta a 1280×720. */
export async function uploadProposalImage(user, id, n, buffer) {
  const l = await own(user, id);
  const p = l.proposals.find((x) => x.n === Number(n));
  if (!p) throw new AppError(404, 'Propuesta no encontrada');
  const key = `miniaturas/${l.id}/propuestas/${p.n}-subida-${Date.now()}.png`;
  const raw = scratch(`${key}.raw`);
  fs.writeFileSync(raw, buffer);
  try { await ffmpeg(['-i', raw, '-frames:v', '1', '-vf', `scale=${THUMB_W}:${THUMB_H}:force_original_aspect_ratio=increase,crop=${THUMB_W}:${THUMB_H}`, scratch(key)]); }
  catch { throw new AppError(400, 'El archivo no es una imagen válida.'); } finally { fs.rmSync(raw, { force: true }); }
  await put(key, scratch(key), 'image/png');
  const proposals = l.proposals.map((x) => (x.n === p.n ? { ...x, image: { key, source: 'subida', note: 'Imagen subida por ti.' } } : x));
  await sql`update thumb_labs set proposals = ${sql.json(proposals)}, updated_at = now() where id = ${l.id}`;
  return full(user, id);
}

// ------------------------------------------------------------------ 5. miniatura final 1280×720
/** Guarda la miniatura editada (lienzo del navegador) verificada a 1280×720 y por debajo de 2 MB (límite de YouTube). */
export async function saveFinal(user, id, { buffer, edit }) {
  const l = await own(user, id);
  if (l.selected == null) throw new AppError(400, 'Selecciona primero una propuesta.');
  const key = `miniaturas/${l.id}/miniatura-final-${Date.now()}.jpg`;
  const raw = scratch(`${key}.raw`);
  fs.writeFileSync(raw, buffer);
  const out = scratch(key);
  try {
    for (const q of [2, 4, 6, 9, 13]) {
      await ffmpeg(['-i', raw, '-frames:v', '1', '-vf', `scale=${THUMB_W}:${THUMB_H}:force_original_aspect_ratio=increase,crop=${THUMB_W}:${THUMB_H},format=yuvj420p`, '-q:v', String(q), out]);
      if (fs.statSync(out).size <= YT_MAX_BYTES) break;
    }
  } catch { throw new AppError(400, 'La imagen editada no es válida.'); } finally { fs.rmSync(raw, { force: true }); }
  const meta = await probe(out);
  const s = meta.streams?.[0] || {};
  if (s.width !== THUMB_W || s.height !== THUMB_H) throw new AppError(500, 'La miniatura no quedó a 1280×720.');
  await put(key, out, 'image/jpeg');
  let e = null; try { e = typeof edit === 'string' ? JSON.parse(edit) : edit || null; } catch { /* sin datos de edición */ }
  const final = { key, width: s.width, height: s.height, bytes: fs.statSync(out).size, proposal: l.selected, edit: e, at: new Date().toISOString() };
  await sql`update thumb_labs set final = ${sql.json(final)}, updated_at = now() where id = ${l.id}`;
  return final;
}

