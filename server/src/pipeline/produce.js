// Orquestación completa, en el orden del flujo de Vimo:
// 1 Sintetizar voz → 2 Transcribir/tiempos → 3 Dividir en escenas → 4 Generar prompts →
// 5 Generar imágenes → 6 Generar animación → 7 Ensamblar video (narración + música) → 8 Renderizado.
// Cada etapa es idempotente: si se interrumpe, al reanudar solo se genera lo que falta.
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, now, uid, tx, parseJSON, projectDir, mediaSubdir } from '../db.js';
import { getSettings, isPaidVoice } from '../settings.js';
import { getStyle, styleBlock } from '../styles.js';
import { analyzeScript, buildScenePrompt, buildCompactPrompt, seedFrom, estimateSeconds, generatePrompts, splitSentences } from './analyze.js';
import { stageVoice, stageTranscribe, assembleSceneAudio, clearSceneVoice } from './narration.js';
import { generateImage, imageConcurrency } from '../providers/image.js';
import { generateMusicTrack, MUSIC_MOODS } from '../providers/audio.js';
import { probeDuration } from '../media.js';
import { animateImage } from '../providers/veo.js';
import { animateLocal } from '../providers/comfyvideo.js';
import { renderVideo, makeThumbnail, ensureSceneClip, frameSize, mixAudioTrack } from './render.js';
import { registerHandler, bus, STAGES } from '../jobs.js';
import { LIMITS, eachLimited } from './limiter.js';
import { checkProvider, PROVIDER_INFO } from '../providers/status.js';

/**
 * Antes de empezar se comprueba que cada servicio necesario esté realmente disponible
 * (clave configurada o servicio local respondiendo). Si falta algo, se detiene con un
 * mensaje claro en lugar de fallar a mitad del proceso.
 */
async function preflight(p, ctx, { analysis, images, voice, music }) {
  const s = getSettings();
  const checks = [];
  if (analysis) checks.push(['llm', s.llm_provider, 'Análisis del guion']);
  if (images) checks.push(['image', s.image_provider, 'Imágenes']);
  if (voice && p.narration.enabled && p.narration.mode === 'upload') checks.push(['stt', 'whisper', 'Transcripción']);
  else if (voice && p.narration.enabled) {
    const vp = p.narration.provider || s.tts_provider;
    if (s.free_only !== 'off' && isPaidVoice(vp)) throw new Error('La voz de este proyecto es de OpenAI (de pago) y el modo gratuito está activado. Pulsa «Editar», elige una voz gratis en Narración (Piper) y vuelve a crear el video.');
    checks.push(['tts', vp, 'Voz']);
  }
  if (music && p.music?.mode === 'generate') checks.push(['music', s.music_provider || 'local', 'Música']);
  if (images && p.options?.animate && p.options.animate !== 'none') checks.push(['video', s.animation_provider || 'comfyui', 'Animación']);
  checks.push(['render', 'ffmpeg', 'Montaje']);
  const problems = [];
  // Todas las comprobaciones a la vez (antes, una detrás de otra).
  await Promise.all(checks.map(async ([kind, provider, label]) => {
    if (kind === 'image' && provider === 'comfyui') ctx.log('Comprobando ComfyUI (se arranca automáticamente si hace falta)…');
    const r = await checkProvider(kind, provider, { wait: true });
    const name = PROVIDER_INFO[kind]?.[provider]?.label || provider;
    if (r.ready) ctx.log(`✓ ${label}: ${name} — ${r.message}`);
    else problems.push(`${label} (${name}): ${r.message}.${r.fix ? ' ' + r.fix : ''}`);
  }));
  if (problems.length) throw new Error('Faltan servicios por conectar → ' + problems.join(' · '));
}

export function loadProject(id) {
  const p = get('SELECT * FROM projects WHERE id = ?', id);
  if (!p) throw Object.assign(new Error('Proyecto no encontrado'), { status: 404 });
  p.narration = parseJSON(p.narration_json, {});
  p.music = parseJSON(p.music_json, {});
  p.options = parseJSON(p.options_json, {});
  p.analysis = parseJSON(p.analysis_json, null);
  return p;
}

export function loadScenes(projectId) {
  return all('SELECT * FROM scenes WHERE project_id = ? ORDER BY idx', projectId).map(s => ({ ...s, characters: parseJSON(s.characters_json, []) }));
}

/** Personajes del proyecto: key → { id, name, description, role, ref (ruta de referencia en el estilo actual) } */
export function projectCast(projectId, styleId) {
  const rows = all(`SELECT c.*, pc.char_key, r.image_path AS ref FROM project_characters pc
    JOIN characters c ON c.id = pc.character_id
    LEFT JOIN character_refs r ON r.character_id = c.id AND r.style_id = ?
    WHERE pc.project_id = ?`, styleId, projectId);
  return new Map(rows.map(r => [r.char_key, r]));
}

function setProject(id, fields) {
  const keys = Object.keys(fields);
  run(`UPDATE projects SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map(k => fields[k]), now(), id);
}

// ---------- Etapas ----------

/** Guarda en la biblioteca de Personajes los personajes nuevos detectados (para reutilizarlos y crear su referencia). */
function saveNewCharacters(p, characters) {
  const cast = projectCast(p.id, p.style_id);
  let added = 0;
  tx(() => {
    for (const c of characters) {
      if (c.saved || cast.has(c.key)) continue;
      const cid = uid('chr_');
      run('INSERT INTO characters(id, name, description, role, origin_project_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?)', cid, c.name, c.description, c.role, p.id, now(), now());
      run('INSERT INTO project_characters(project_id, character_id, char_key) VALUES(?,?,?)', p.id, cid, c.key);
      cast.set(c.key, { char_key: c.key }); added++;
    }
  });
  return added;
}

async function stageScenes(p, ctx, { onCast } = {}) {
  const style = getStyle(p.style_id);
  ctx.stage('scenes', 1, 'Dividiendo en escenas');
  const cast = projectCast(p.id, p.style_id);
  const saved = [...cast.values()].map(c => ({ key: c.char_key, name: c.name, description: c.description, role: c.role }));
  // Audio subido: frases y tiempos de la transcripción. Voz IA: las frases del guion (las mismas que sintetiza la voz,
  // que ahora se genera A LA VEZ que este análisis); sus tiempos se aplican en cuanto la voz termina (applyTimeline).
  const upload = p.narration.enabled && p.narration.mode === 'upload';
  const timeline = upload ? parseJSON(p.timeline_json, null)?.sentences || null : null;
  const sentences = timeline?.length ? timeline.map(t => t.text) : splitSentences(p.script);
  let total = 1;
  const result = await analyzeScript({
    title: p.title, script: p.script, sentences, style, savedCharacters: saved, language: p.narration.language || getSettings().language, signal: ctx.signal,
    onCast: async list => { saveNewCharacters(p, list.map(c => ({ ...c, saved: saved.some(x => x.key === c.key) }))); await onCast?.(); },
    onProgress: (d, t) => { if (t !== total) { total = t; ctx.stage('scenes', t, 'Dividiendo en escenas'); } ctx.tick(d, t, d < t ? (t > 1 ? `Partes de la historia analizadas: ${d} de ${t}` : 'La IA está leyendo la narración…') : 'Escenas definidas'); },
  });
  const speed = p.narration.speed || 1;
  // Personajes nuevos detectados → se guardan en la biblioteca de Personajes para reutilizarlos.
  saveNewCharacters(p, result.characters);
  tx(() => {
    run('DELETE FROM scenes WHERE project_id = ?', p.id);
    for (const s of result.scenes) {
      const tStart = timeline?.[s.from]?.start ?? null, tEnd = timeline?.[s.to]?.end ?? null;
      run(`INSERT INTO scenes(id, project_id, idx, narration, visual_description, characters_json, action, location, emotion, shot, camera, lighting, image_prompt, est_duration, t_start, t_end, sent_from, sent_to, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid('scn_'), p.id, s.idx, s.narration, s.visual_description, JSON.stringify(s.characters), s.action, s.location, s.emotion, s.shot, s.camera, s.lighting, null,
        tStart != null && tEnd != null ? tEnd - tStart : estimateSeconds(s.narration, speed), tStart, tEnd, s.from, s.to, now());
    }
  });
  setProject(p.id, { analysis_json: JSON.stringify({ summary: result.summary, analyzed_at: now(), style_id: p.style_id }) });
  ctx.tick(total, total, `${result.scenes.length} escenas`);
  ctx.log(`Narración dividida en ${result.scenes.length} escenas${timeline ? ' (con sus tiempos exactos)' : ''}; ${result.characters.length} personajes.`);
}

/** Etapa 4: un prompt visual distinto para cada escena, escrito a partir de su fragmento de narración. */
async function stagePrompts(p, ctx, onReady) {
  const scenes = loadScenes(p.id);
  const todo = scenes.filter(s => !s.image_prompt);
  ctx.stage('prompts', Math.max(1, todo.length), 'Generando prompts con IA');
  if (!todo.length) { ctx.tick(1, 1, 'Prompts ya generados'); return; }
  const cast = [...projectCast(p.id, p.style_id).values()].map(c => ({ key: c.char_key, name: c.name, description: c.description }));
  const byIdx = new Map(todo.map(s => [s.idx, s]));
  let written = 0;
  await generatePrompts({
    scenes: todo, style: getStyle(p.style_id), cast, language: p.narration.language || getSettings().language, signal: ctx.signal,
    // Cada bloque se guarda en cuanto llega y sus escenas pasan ya a generar imagen.
    onChunk: chunk => {
      tx(() => { for (const [idx, prompt] of chunk) run('UPDATE scenes SET image_prompt = ?, updated_at = ? WHERE id = ?', prompt, now(), byIdx.get(idx).id); });
      written += chunk.size;
      ctx.tick(written, todo.length, `Prompts escritos: ${written} de ${todo.length}`);
      for (const [idx, prompt] of chunk) onReady?.({ ...byIdx.get(idx), image_prompt: prompt });
    },
  });
  ctx.log(`Prompts generados para ${todo.length} escenas.`);
}

export async function generateCharacterRef(character, style, { signal } = {}) {
  const dir = mediaSubdir('characters');
  const out = path.join(dir, `${character.id}_${style.id}.png`);
  const prompt = [
    styleBlock(style),
    `CHARACTER REFERENCE SHEET of a single character, ${character.name}: ${character.description}.`,
    'Full body, standing, front three-quarter view, neutral pose, calm neutral expression, plain light neutral background, the whole figure visible, clear silhouette, consistent proportions. Only this character. No text, no labels.',
  ].join('\n');
  const compact = `${style.prompt}, character reference sheet of one single character, ${character.name}: ${character.description}, full body, standing, front three-quarter view, neutral pose, plain light neutral background, whole figure visible`;
  await generateImage({ prompt, compact, seed: seedFrom(character.id + style.id), aspect: '1:1', outPath: out, signal });
  run(`INSERT INTO character_refs(character_id, style_id, image_path, created_at) VALUES(?,?,?,?)
       ON CONFLICT(character_id, style_id) DO UPDATE SET image_path = excluded.image_path, created_at = excluded.created_at`, character.id, style.id, out, now());
  run('UPDATE characters SET updated_at = ? WHERE id = ?', now(), character.id);
  return out;
}

/** ¿El generador de imágenes elegido usa imágenes de referencia de personaje? */
function imageProviderUsesRefs() {
  const s = getSettings();
  if (['openai', 'gemini', 'replicate'].includes(s.image_provider)) return true;
  if (s.image_provider === 'comfyui') return (s.comfyui_workflow || '').includes('{{ref_image}}');
  return false; // Pollinations y ComfyUI estándar: la consistencia va en el texto (ficha + semilla)
}

async function stageCharacters(p, ctx) {
  const style = getStyle(p.style_id);
  if (!imageProviderUsesRefs()) {
    ctx.stage('characters', 0, 'Personajes (ficha visual en cada escena)');
    ctx.log('Este generador no usa imágenes de referencia: la consistencia se mantiene con la misma ficha visual y semilla en cada escena (más rápido).');
    return;
  }
  const used = new Set(loadScenes(p.id).flatMap(s => s.characters));
  const cast = projectCast(p.id, p.style_id);
  const missing = [...cast.values()].filter(c => used.has(c.char_key) && !(c.ref && fs.existsSync(c.ref)));
  ctx.stage('characters', missing.length);
  let done = 0;
  const errors = await eachLimited(missing, imageConcurrency(), async c => {
    await generateCharacterRef(c, style, ctx);
    ctx.tick(++done, missing.length, `Referencia de ${c.name}`);
    ctx.log(`Referencia de personaje creada: ${c.name}`);
  }, ctx.signal);
  if (errors.length) throw new Error(`No se pudo crear la referencia de ${errors.map(e => e.item.name).join(', ')}: ${errors[0].error.message}`);
}

export async function generateSceneImage(p, scene, { signal, onProgress } = {}) {
  const style = getStyle(p.style_id);
  const cast = projectCast(p.id, p.style_id);
  const chars = scene.characters.map(k => cast.get(k)).filter(Boolean);
  const aspect = p.options.aspect || '16:9';
  const prompt = buildScenePrompt({ styleText: styleBlock(style), scene, characters: chars, aspect });
  const refs = chars.map(c => c.ref).filter(r => r && fs.existsSync(r));
  const out = path.join(projectDir(p.id), 'images', `scene_${String(scene.idx).padStart(4, '0')}.png`);
  const compact = buildCompactPrompt({ style, scene, characters: chars });
  // Semilla estable por proyecto: mismas condiciones → mismo aspecto general en todas las escenas.
  const seed = (seedFrom(p.id) + scene.idx * 7919) % 2147483647;
  await generateImage({ prompt, compact, seed, refs, aspect, outPath: out, signal, onProgress });
  // Imagen nueva → la animación anterior ya no corresponde.
  run('UPDATE scenes SET image_path = ?, image_error = NULL, video_path = NULL, video_error = NULL, updated_at = ? WHERE id = ?', out, now(), scene.id);
  return out;
}

// ---------- Animación de escenas con Veo (opcional, de pago) ----------
const CAMERA_EN = { zoom_in: 'slow push-in camera move', zoom_out: 'slow pull-back camera move', pan_left: 'slow pan to the left', pan_right: 'slow pan to the right', pan_up: 'slow tilt up', pan_down: 'slow tilt down', static: 'static camera' };

export function scenesToAnimate(p, scenes) {
  const mode = p.options.animate || 'none';
  if (mode === 'none') return [];
  return scenes.filter(sc => mode === 'all' || (mode === 'first' && sc.idx === 0) || (mode === 'marked' && sc.animate));
}

export async function generateSceneVideo(p, scene, { signal, onProgress } = {}) {
  if (!scene.image_path || !fs.existsSync(scene.image_path)) throw new Error('La escena aún no tiene imagen para animar.');
  const out = path.join(projectDir(p.id), 'videos', `scene_${String(scene.idx).padStart(4, '0')}.mp4`);
  const prompt = `Animate this exact illustration, keeping the same art style, colors and characters. ${scene.image_prompt}. ${CAMERA_EN[scene.camera] || 'subtle camera move'}, natural subtle character motion, cinematic. No text, no captions.`;
  const provider = getSettings().animation_provider || 'comfyui';
  const file = provider === 'veo'
    ? await animateImage({ image: scene.image_path, prompt, aspect: p.options.aspect || '16:9', outPath: out, signal, onProgress })
    : await animateLocal({ image: scene.image_path, prompt, aspect: p.options.aspect || '16:9', outPath: out, seed: (seedFrom(p.id) + scene.idx) % 2147483647, signal, onProgress });
  run('UPDATE scenes SET video_path = ?, video_error = NULL, updated_at = ? WHERE id = ?', file, now(), scene.id);
  return file;
}

function sceneDurations(p) {
  const pad = Number(getSettings().scene_padding) || 0.35;
  const scenes = loadScenes(p.id);
  for (const s of scenes) {
    // Audio subido: la escena dura exactamente su tramo del audio original (ya incluye las pausas reales).
    const d = p.narration.enabled && s.audio_duration
      ? (p.narration.mode === 'upload' ? s.audio_duration : s.audio_duration + 0.12 + pad)
      : Math.max(3, s.est_duration || estimateSeconds(s.narration));
    run('UPDATE scenes SET duration = ? WHERE id = ?', d, s.id);
    s.duration = d;
  }
  return scenes;
}

async function stageMusic(p, ctx, total) {
  const m = p.music || {};
  if (!m.mode || m.mode === 'none') { ctx.stage('music', 0, 'Sin música'); return null; }
  if (m.mode === 'track') {
    ctx.stage('music', 1);
    const t = get('SELECT * FROM music_tracks WHERE id = ?', m.track_id);
    if (!t || !fs.existsSync(t.path)) throw new Error('La pista de música seleccionada ya no existe.');
    ctx.tick(1, 1, t.name);
    return t.path;
  }
  // mode === 'generate': música IA a la medida del video (máx. 10 min; si el video es más largo se repite).
  ctx.stage('music', 1);
  const mood = MUSIC_MOODS.find(x => x.id === m.mood) || MUSIC_MOODS.find(x => x.id === 'historia');
  const prompt = m.prompt?.trim() || mood.prompt;
  const seconds = Math.min(600, Math.ceil(total) + 3);
  const provider = getSettings().music_provider || 'local';
  const cacheKey = `${provider}|${mood.id}|${prompt}|${seconds}`;
  if (p.music_path && fs.existsSync(p.music_path) && m.generated_for === cacheKey) { ctx.tick(1, 1); return p.music_path; }
  const id = uid('mus_');
  const out = path.join(mediaSubdir('music'), `${id}.mp3`);
  await generateMusicTrack({ mood: mood.id, prompt, seconds, outPath: out, signal: ctx.signal });
  const d = await probeDuration(out);
  run('INSERT INTO music_tracks(id, name, mood, prompt, source, path, duration, created_at) VALUES(?,?,?,?,?,?,?,?)', id, `${mood.name} — ${p.title}`, mood.id, prompt, provider === 'local' ? 'local' : 'ai', out, d, now());
  setProject(p.id, { music_path: out, music_json: JSON.stringify({ ...m, generated_for: cacheKey, generated_track_id: id }) });
  ctx.tick(1, 1, 'Música creada');
  ctx.log(`Música ${provider === 'local' ? 'compuesta localmente (gratis)' : 'IA creada'} (${Math.round(d)} s${d < total ? ', se repetirá en bucle' : ''}).`);
  return out;
}

async function stageRender(p, ctx, scenes, musicPath) {
  const s = getSettings();
  ctx.stage('montage', scenes.length);
  const avatar = p.options.avatar_id ? get('SELECT * FROM avatars WHERE id = ?', p.options.avatar_id) : null;
  const dir = projectDir(p.id);
  const out = path.join(dir, 'video.mp4');
  const tmp = path.join(dir, 'video.tmp.mp4');
  let rendering = false;
  const ro = renderOpts(p);
  const res = await renderVideo({
    workDir: dir,
    owner: p.id,
    scenes: scenes.map(sc => sceneForRender(p, sc)),
    outPath: tmp,
    aspect: p.options.aspect || '16:9',
    resolution: p.options.resolution || s.resolution,
    fps: ro.fps,
    transition: ro.transition,
    motion: ro.motion,
    music: musicPath,
    musicVolume: Number(p.music.volume ?? s.music_volume),
    ducking: s.music_ducking !== 'off',
    avatar: avatar?.image_path && fs.existsSync(avatar.image_path) ? avatar.image_path : null,
    signal: ctx.signal,
    onClip: (d, t) => ctx.tick(d, t, `Escena ${d}/${t} montada`),
    onRenderProgress: f => {
      if (!rendering) { rendering = true; ctx.stage('render', 0); }
      ctx.fraction(f, `${Math.round(f * 100)} %`);
    },
  });
  fs.renameSync(tmp, out);
  const thumb = path.join(dir, 'thumbnail.jpg');
  await makeThumbnail(scenes[0].image_path, thumb);
  setProject(p.id, { status: 'done', error: null, video_path: out, narration_path: res.narration, duration: res.duration });
  ctx.log(`Video renderizado: ${res.duration.toFixed(1)} s.`);
}

// ---------- Tareas ----------

// ---------- Motor de producción en paralelo ----------
//
// Antes: voz → escenas → prompts → personajes → TODAS las imágenes → narración → música → TODOS los clips → render.
// Ahora cada trabajo empieza en cuanto tiene los datos que necesita (dependencias reales):
//   · La voz y la división en escenas se hacen A LA VEZ (ambas parten de las mismas frases del guion).
//   · Los prompts llegan por bloques; cada escena pasa a generar su imagen en cuanto tiene su prompt.
//   · Las referencias de personaje se generan a la vez que los prompts; una escena solo espera a SUS personajes.
//   · Las imágenes se reparten entre los trabajadores del proveedor: al terminar una, empieza la siguiente.
//   · Cuando la voz está lista: narración por escena, duraciones y música, mientras siguen las imágenes.
//   · Cada escena con imagen y duración se convierte YA en su clip (FFmpeg), en paralelo con las imágenes pendientes.
//   · Al final solo queda unir clips y mezclar el audio.
const TRACKS = [
  ['voice', 'Voz'], ['transcribe', 'Tiempos'], ['scenes', 'Escenas'], ['prompts', 'Prompts'], ['characters', 'Personajes'],
  ['images', 'Imágenes'], ['animating', 'Animación'], ['montage', 'Narración por escena'], ['music', 'Música'], ['clips', 'Clips'], ['render', 'Render'],
];
const UI_STAGE = { clips: 'montage', characters: 'images' }; // etapa de la interfaz (8 pasos) que representa cada pista

/** Progreso de varias pistas a la vez, resumido en la etapa principal + un mensaje con todas las pistas. */
function makeBoard(ctx) {
  const tracks = new Map();
  let timer = null, closed = false;
  const label = n => TRACKS.find(t => t[0] === n)?.[1] || n;
  const names = {};
  const get = (n, title) => {
    let t = tracks.get(n);
    if (!t) {
      const full = title || names[n] || STAGES[n] || label(n);
      t = { name: n, title: full, total: 0, done: 0, msg: null, finished: false, t0: Date.now(), end: ctx.span(n, full) };
      tracks.set(n, t);
      ctx.log(`▶ ${full}`);
    }
    return t;
  };
  const flush = () => {
    clearTimeout(timer); timer = null;
    if (closed) return;
    const list = TRACKS.map(([n]) => tracks.get(n)).filter(Boolean);
    if (!list.length) return;
    const cur = list.find(t => !t.finished) || list.at(-1);
    const parts = list.filter(t => t.total || t.finished).map(t => `${label(t.name)} ${t.finished ? '✓' : `${t.done}/${t.total}`}`);
    const stage = UI_STAGE[cur.name] || cur.name;
    ctx.show(stage, STAGES[stage] || label(cur.name), cur.done, cur.total, [cur.msg, parts.join(' · ')].filter(Boolean).join(' — '));
  };
  const schedule = () => { if (!timer && !closed) timer = setTimeout(flush, 250); };
  return {
    start(n, total, msg) { const t = get(n); if (total != null) t.total = total; if (msg) t.msg = msg; schedule(); return t; },
    add(n, k = 1, msg) { const t = get(n); t.done += k; if (msg) t.msg = msg; schedule(); },
    finish(n, msg) {
      const t = get(n);
      if (t.finished) return;
      t.finished = true; t.done = Math.max(t.done, t.total); if (msg) t.msg = msg; t.end();
      ctx.log(`✓ ${t.title} (${((Date.now() - t.t0) / 1000).toFixed(1)} s)`);
      schedule();
    },
    /** Título de una pista antes de que empiece (p. ej. «Generando animación (Veo)»). */
    name(n, title) { names[n] = title; },
    flush,
    close() { flush(); closed = true; clearTimeout(timer); },
    /** ctx para las etapas existentes (stageVoice, stageScenes…): su progreso va a su propia pista. */
    ctxFor(n) {
      return {
        signal: ctx.signal, log: l => ctx.log(l), throwIfAborted: () => ctx.throwIfAborted(), metric: ctx.metric, span: ctx.span,
        stage: (_s, total, msg) => { const t = get(n, msg); t.total = total || t.total; t.done = 0; if (msg) t.msg = msg; schedule(); },
        tick: (done, total, msg) => { const t = get(n); t.done = done; t.total = total; if (msg) t.msg = msg; schedule(); },
        fraction: (f, msg) => { const t = get(n); t.total = 100; t.done = Math.round(f * 100); if (msg) t.msg = msg; schedule(); },
      };
    },
  };
}

/** Opciones de render: las mismas para los clips adelantados y para el render final (si no, la caché no serviría). */
function renderOpts(p) {
  const s = getSettings();
  const [W, H] = frameSize(p.options.aspect || '16:9', p.options.resolution || s.resolution);
  return { W, H, fps: Number(s.fps) || 30, transition: p.options.transition || s.transition, motion: (p.options.camera_motion ?? s.camera_motion) !== 'off' };
}

function sceneForRender(p, sc) {
  return {
    image: sc.image_path,
    video: scenesToAnimate(p, [sc]).length && sc.video_path && fs.existsSync(sc.video_path) ? sc.video_path : null,
    audio: p.narration.enabled ? sc.audio_path : null,
    duration: sc.duration, camera: sc.camera,
  };
}

/** Voz IA: cuando termina la síntesis, cada escena recibe el inicio/fin exactos de sus frases. */
function applyTimeline(projectId) {
  const tl = parseJSON(loadProject(projectId).timeline_json, null)?.sentences;
  if (!tl?.length) return;
  tx(() => {
    for (const s of loadScenes(projectId)) {
      const a = tl[s.sent_from], b = tl[s.sent_to];
      if (s.sent_from == null || s.sent_to == null || !a || !b) continue;
      run('UPDATE scenes SET t_start = ?, t_end = ?, est_duration = ? WHERE id = ?', a.start, b.end, b.end - a.start, s.id);
    }
  });
}

const hasImage = s => !!(s.image_path && fs.existsSync(s.image_path));
/** Promesa «observada»: si falla, no tumba el proceso mientras otra parte la espera más tarde. */
const settle = pr => { pr.catch(() => {}); return pr; };

/** Crear video completo. payload.reanalyze fuerza un nuevo análisis del guion. */
async function produce(projectId, payload, ctx) {
  let p = loadProject(projectId);
  const upload = p.narration.enabled && p.narration.mode === 'upload';
  if (!upload && !p.script.trim()) throw new Error('El guion está vacío.');
  getStyle(p.style_id);
  setProject(p.id, { status: 'processing', error: null });

  const haveScenes = loadScenes(p.id).length > 0;
  const needScenes = !!payload.reanalyze || !haveScenes;
  const reviewFirst = p.options.review_storyboard && !payload.approved;
  const endPre = ctx.span('preflight', 'Comprobando servicios');
  await preflight(p, ctx, { analysis: needScenes || loadScenes(p.id).some(s => !s.image_prompt), images: !reviewFirst, voice: true, music: !reviewFirst });
  endPre();
  LIMITS.images.setMax(imageConcurrency());
  LIMITS.animation.setMax((getSettings().animation_provider || 'comfyui') === 'veo' ? 2 : 1);

  const sig = ctx.signal;
  const board = makeBoard(ctx);
  const inflight = [];
  const launch = pr => { const x = settle(pr); inflight.push(x); return x; };
  try {
    // 1. Audio subido: primero la transcripción (las escenas se cortan con sus tiempos).
    if (upload && needScenes) {
      await stageTranscribe(p, board.ctxFor('transcribe'));
      board.finish('transcribe');
      p = loadProject(projectId);
    }
    // 2. Voz IA y división en escenas A LA VEZ.
    const voiceP = launch(p.narration.enabled && !upload ? (async () => {
      await stageVoice(p, board.ctxFor('voice'), needScenes ? null : loadScenes(p.id));
      board.finish('voice');
      await stageTranscribe(loadProject(projectId), board.ctxFor('transcribe')); // voz IA: tiempos exactos de la síntesis (instantáneo)
      board.finish('transcribe');
    })() : Promise.resolve());
    // Referencias de personaje (si el generador las usa): empiezan en cuanto se conoce el reparto, que en guiones
    // largos llega antes que las escenas; una escena solo espera a las referencias de SUS personajes.
    const refs = new Map();
    const usesRefs = imageProviderUsesRefs();
    const startRefs = onlyUsed => {
      if (!usesRefs) return;
      const style = getStyle(p.style_id);
      const used = onlyUsed ? new Set(loadScenes(projectId).flatMap(s => s.characters)) : null;
      const missing = [...projectCast(p.id, p.style_id).values()].filter(c => !refs.has(c.char_key) && (!used || used.has(c.char_key)) && !(c.ref && fs.existsSync(c.ref)));
      if (!missing.length) return;
      board.start('characters', (board.start('characters').total || 0) + missing.length);
      for (const c of missing) {
        refs.set(c.char_key, launch(LIMITS.images.run(p.id, async () => {
          await generateCharacterRef(c, style, { signal: sig });
          board.add('characters', 1, `Referencia de ${c.name}`);
          ctx.log(`Referencia de personaje creada: ${c.name}`);
        }, sig)));
      }
    };
    const scenesP = launch((async () => {
      if (needScenes) await stageScenes(p, board.ctxFor('scenes'), { onCast: () => startRefs(false) });
      board.finish('scenes');
    })());
    await scenesP;
    p = loadProject(projectId);
    const scenes = loadScenes(p.id);
    if (!scenes.length) throw new Error('El análisis no devolvió escenas.');
    if (usesRefs) { startRefs(true); launch(Promise.all(refs.values()).then(() => board.finish('characters'))); }
    else ctx.log('Este generador no usa imágenes de referencia: la consistencia se mantiene con la misma ficha visual y semilla en cada escena (más rápido).');

    // 3. Narración por escena, duraciones y música: en cuanto la voz está lista (mientras siguen las imágenes).
    const audioP = launch((async () => {
      await voiceP;
      if (p.narration.enabled && !upload) applyTimeline(projectId);
      const pp = loadProject(projectId);
      if (pp.narration.enabled) await assembleSceneAudio(pp, loadScenes(projectId), board.ctxFor('montage'));
      board.finish('montage');
      return sceneDurations(pp);
    })());
    const musicP = reviewFirst ? null : launch((async () => {
      const ds = await audioP;
      const pp = loadProject(projectId);
      const path_ = await stageMusic(pp, board.ctxFor('music'), ds.reduce((a, s) => a + s.duration, 0));
      board.finish('music');
      // La mezcla final de audio (narración + música) no necesita las imágenes: se deja hecha ya.
      const endMix = ctx.span('audiomix', 'Mezcla de audio');
      await mixAudioTrack({ workDir: projectDir(projectId), scenes: ds.map(sc => sceneForRender(pp, sc)), music: path_, musicVolume: Number(pp.music.volume ?? getSettings().music_volume), ducking: getSettings().music_ducking !== 'off', signal: sig, owner: projectId });
      endMix();
      return path_;
    })());

    // 5–6. Por escena: imagen → (animación) → clip. Cada escena avanza por su cuenta.
    const toAnimate = new Set(scenesToAnimate(p, scenes).map(s => s.id));
    const ro = renderOpts(p);
    const workDir = projectDir(p.id);
    const animName = (getSettings().animation_provider || 'comfyui') === 'veo' ? 'Veo' : 'LTX-Video en ComfyUI';
    board.name('animating', `Generando animación (${animName === 'Veo' ? 'Veo' : 'LTX-Video local'})`);
    board.name('clips', 'Preparando clips de escena');
    if (!reviewFirst) {
      board.start('images', scenes.length);
      board.add('images', scenes.filter(hasImage).length);
      if (toAnimate.size) board.start('animating', toAnimate.size);
      board.start('clips', scenes.length);
    }
    const started = new Set(), sceneTasks = [];
    const fresh = id => loadScenes(projectId).find(x => x.id === id);
    const sceneFlow = async s => {
      try {
        if (!hasImage(s)) {
          await Promise.all(s.characters.map(k => refs.get(k)).filter(Boolean));
          await LIMITS.images.run(p.id, async () => {
            const t0 = Date.now();
            try { await generateSceneImage(p, s, { signal: sig, onProgress: m => board.start('images', null, `Escena ${s.idx + 1}: ${m}`) }); }
            catch (e) { run('UPDATE scenes SET image_error = ? WHERE id = ?', e.message, s.id); throw e; }
            ctx.metric('image', Date.now() - t0);
          }, sig);
          board.add('images', 1, `Imagen de la escena ${s.idx + 1} lista`);
          bus.emit('project', p.id); // la imagen se muestra en cuanto está lista
        }
        if (toAnimate.has(s.id)) {
          const sc = fresh(s.id);
          if (!(sc.video_path && fs.existsSync(sc.video_path))) {
            await LIMITS.animation.run(p.id, async () => {
              try { await generateSceneVideo(p, sc, { signal: sig, onProgress: m => board.start('animating', null, `Escena ${s.idx + 1}: ${m}`) }); }
              catch (e) { run('UPDATE scenes SET video_error = ? WHERE id = ?', e.message, s.id); throw e; }
            }, sig);
            ctx.log(`Escena ${s.idx + 1} animada (${animName}).`);
          }
          board.add('animating', 1, `Escena ${s.idx + 1} animada`);
        }
        // Clip de la escena en cuanto se conoce su duración (voz).
        const ordered = await audioP;
        const pos = ordered.findIndex(x => x.id === s.id);
        const sc = { ...fresh(s.id), duration: ordered[pos].duration };
        await LIMITS.cpu.run(p.id, () => ensureSceneClip({ scene: sceneForRender(p, sc), index: pos, workDir, ...ro, signal: sig }), sig);
        board.add('clips', 1);
      } catch (e) { e.sceneIdx = s.idx; throw e; }
    };
    const go = s => { if (reviewFirst || started.has(s.id)) return; started.add(s.id); sceneTasks.push(launch(sceneFlow(s))); };
    for (const s of scenes) if (s.image_prompt) go(s);
    const promptsP = launch((async () => {
      await stagePrompts(p, board.ctxFor('prompts'), go);
      board.finish('prompts');
    })());

    if (reviewFirst) {
      await promptsP;
      await Promise.all(refs.values());
      await voiceP;
      board.close();
      setProject(p.id, { status: 'storyboard' });
      ctx.stage('storyboard', 0);
      return { stage: 'storyboard' };
    }

    await promptsP;
    for (const s of loadScenes(projectId)) go(s); // por si alguna escena ya tenía prompt pero no se había lanzado
    const results = await Promise.allSettled(sceneTasks);
    ctx.throwIfAborted();
    const failed = results.filter(r => r.status === 'rejected').map(r => r.reason);
    await audioP;
    const musicPath = await musicP;
    if (failed.length) {
      const idxs = failed.map(e => e.sceneIdx).filter(i => i != null).sort((a, b) => a - b).map(i => i + 1);
      throw new Error(`${failed.length} escena(s) no se pudieron completar (escena ${idxs.join(', ')}): ${failed[0].message}`);
    }
    board.finish('images'); board.finish('clips');
    if (toAnimate.size) board.finish('animating');

    // 7–8. Render final: los clips ya están hechos; se unen y se mezcla la narración con la música.
    p = loadProject(projectId);
    await stageRender(p, board.ctxFor('render'), sceneDurations(p), musicPath);
    board.finish('render');
    board.close();
    return { stage: 'done' };
  } catch (e) {
    board.close();
    await Promise.allSettled(inflight); // no se deja trabajo suelto al fallar o cancelar
    throw e;
  }
}

/** Solo storyboard: escenas + prompts (con audio subido, primero se transcribe). */
async function storyboard(projectId, payload, ctx) {
  let p = loadProject(projectId);
  const upload = p.narration.enabled && p.narration.mode === 'upload';
  if (!upload && !p.script.trim()) throw new Error('El guion está vacío.');
  getStyle(p.style_id);
  setProject(p.id, { status: 'processing', error: null });
  await preflight(p, ctx, { analysis: true, voice: upload });
  if (upload) { await stageTranscribe(p, ctx); p = loadProject(projectId); }
  await stageScenes(p, ctx);
  await stagePrompts(loadProject(projectId), ctx);
  setProject(p.id, { status: 'storyboard' });
  ctx.stage('storyboard', 0);
  return { stage: 'storyboard' };
}

/** Regenerar la imagen de una escena concreta. */
async function sceneImage(projectId, { scene_id }, ctx) {
  const p = loadProject(projectId);
  const scene = loadScenes(projectId).find(s => s.id === scene_id);
  if (!scene) throw new Error('Escena no encontrada');
  await stageCharacters(p, ctx);
  ctx.stage('images', 1, `Regenerando imagen de la escena ${scene.idx + 1}`);
  await generateSceneImage(p, scene, ctx);
  ctx.tick(1, 1);
  markOutdated(p);
  return { stage: 'done' };
}

/** Regenerar la narración de una escena concreta. */
/** Animar (o volver a animar) una escena concreta con Veo. */
async function sceneVideo(projectId, { scene_id }, ctx) {
  const p = loadProject(projectId);
  const scene = loadScenes(projectId).find(s => s.id === scene_id);
  if (!scene) throw new Error('Escena no encontrada');
  ctx.stage('animating', 1, `Animando la escena ${scene.idx + 1}`);
  try { await generateSceneVideo(p, scene, { signal: ctx.signal, onProgress: m => ctx.tick(0, 1, m) }); }
  catch (e) { run('UPDATE scenes SET video_error = ? WHERE id = ?', e.message, scene.id); throw e; }
  ctx.tick(1, 1);
  markOutdated(p);
  return { stage: 'done' };
}

async function sceneAudio(projectId, { scene_id }, ctx) {
  const p = loadProject(projectId);
  const scenes = loadScenes(projectId);
  const scene = scenes.find(s => s.id === scene_id);
  if (!scene) throw new Error('Escena no encontrada');
  if (p.narration.mode === 'upload') throw new Error('Esta narración es tu audio subido: no se puede regenerar con voz IA.');
  clearSceneVoice(p, scene);
  await assembleSceneAudio(p, [scene], ctx);
  markOutdated(p);
  return { stage: 'done' };
}

/** Si el video ya estaba renderizado y se cambia algo, queda pendiente de volver a renderizar. */
function markOutdated(p) {
  const cur = loadProject(p.id).status;
  setProject(p.id, { status: cur === 'done' || cur === 'outdated' ? 'outdated' : cur, error: null });
}

/**
 * Extensión: continúa un video existente con un nuevo fragmento de guion.
 * Se analizan solo las frases nuevas (con los mismos personajes y estilo), se añaden
 * las escenas al final y se vuelve a renderizar el video completo.
 */
async function extend(projectId, { text }, ctx) {
  let p = loadProject(projectId);
  if (!text?.trim()) throw new Error('Escribe el texto con el que quieres continuar el video.');
  if (p.narration.mode === 'upload') throw new Error('La extensión necesita voz IA: este proyecto usa tu audio subido.');
  const style = getStyle(p.style_id);
  setProject(p.id, { status: 'processing', error: null });
  ctx.stage('analyzing', 1, 'Analizando la continuación');
  const cast = projectCast(p.id, p.style_id);
  const saved = [...cast.values()].map(c => ({ key: c.char_key, name: c.name, description: c.description, role: c.role }));
  const prevScenes = loadScenes(p.id);
  const context = prevScenes.slice(-3).map(s => s.narration).join(' ');
  const result = await analyzeScript({ title: `${p.title} (continuación; contexto previo: «${context.slice(-600)}»)`, script: text, style, savedCharacters: saved, language: p.narration.language || getSettings().language, signal: ctx.signal });
  ctx.tick(1, 1);
  const offset = prevScenes.length;
  ctx.stage('scenes', result.scenes.length, 'Añadiendo escenas');
  tx(() => {
    for (const c of result.characters) {
      if (c.saved || cast.has(c.key)) continue;
      const cid = uid('chr_');
      run('INSERT INTO characters(id, name, description, role, origin_project_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?)', cid, c.name, c.description, c.role, p.id, now(), now());
      run('INSERT INTO project_characters(project_id, character_id, char_key) VALUES(?,?,?)', p.id, cid, c.key);
    }
    for (const s of result.scenes) {
      run(`INSERT INTO scenes(id, project_id, idx, narration, visual_description, characters_json, action, location, emotion, shot, camera, lighting, image_prompt, est_duration, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid('scn_'), p.id, offset + s.idx, s.narration, s.visual_description, JSON.stringify(s.characters), s.action, s.location, s.emotion, s.shot, s.camera, s.lighting, null,
        estimateSeconds(s.narration, p.narration.speed || 1), now());
    }
    setProject(p.id, { script: p.script.trimEnd() + '\n\n' + text.trim() });
  });
  ctx.tick(result.scenes.length, result.scenes.length, `${result.scenes.length} escenas nuevas`);
  return produce(projectId, { approved: true }, ctx);
}

registerHandler('produce', produce);
registerHandler('extend', extend);
registerHandler('storyboard', storyboard);
registerHandler('scene_image', sceneImage);
registerHandler('scene_audio', sceneAudio);
registerHandler('scene_video', sceneVideo);
