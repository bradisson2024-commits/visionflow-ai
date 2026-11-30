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
import { generateImage } from '../providers/image.js';
import { generateMusicTrack, MUSIC_MOODS } from '../providers/audio.js';
import { probeDuration } from '../media.js';
import { animateImage } from '../providers/veo.js';
import { animateLocal } from '../providers/comfyvideo.js';
import { renderVideo, makeThumbnail } from './render.js';
import { registerHandler } from '../jobs.js';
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
  for (const [kind, provider, label] of checks) {
    if (kind === 'image' && provider === 'comfyui') ctx.log('Comprobando ComfyUI (se arranca automáticamente si hace falta)…');
    const r = await checkProvider(kind, provider, { wait: true });
    const name = PROVIDER_INFO[kind]?.[provider]?.label || provider;
    if (r.ready) ctx.log(`✓ ${label}: ${name} — ${r.message}`);
    else problems.push(`${label} (${name}): ${r.message}.${r.fix ? ' ' + r.fix : ''}`);
  }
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

async function pool(items, limit, fn, signal) {
  let i = 0;
  const errors = [];
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      if (signal?.aborted) return;
      const item = items[i++];
      try { await fn(item); } catch (e) { if (signal?.aborted) return; errors.push({ item, error: e }); }
    }
  });
  await Promise.all(workers);
  if (signal?.aborted) throw signal.reason || new Error('Cancelado');
  return errors;
}

// ---------- Etapas ----------

async function stageScenes(p, ctx) {
  const style = getStyle(p.style_id);
  ctx.stage('scenes', 1, 'Dividiendo en escenas');
  const cast = projectCast(p.id, p.style_id);
  const saved = [...cast.values()].map(c => ({ key: c.char_key, name: c.name, description: c.description, role: c.role }));
  // Frases con tiempos (de la voz o de la transcripción); si aún no hay voz, las del guion.
  const timeline = p.narration.enabled ? parseJSON(p.timeline_json, null)?.sentences || null : null;
  const sentences = timeline?.length ? timeline.map(t => t.text) : splitSentences(p.script);
  let total = 1;
  const result = await analyzeScript({
    title: p.title, script: p.script, sentences, style, savedCharacters: saved, language: p.narration.language || getSettings().language, signal: ctx.signal,
    onProgress: (d, t) => { if (t !== total) { total = t; ctx.stage('scenes', t, 'Dividiendo en escenas'); } ctx.tick(d, t, d < t ? (t > 1 ? `Partes de la historia analizadas: ${d} de ${t}` : 'La IA está leyendo la narración…') : 'Escenas definidas'); },
  });
  const speed = p.narration.speed || 1;
  tx(() => {
    run('DELETE FROM scenes WHERE project_id = ?', p.id);
    // Personajes nuevos detectados → se guardan en la biblioteca de Personajes para reutilizarlos.
    for (const c of result.characters) {
      if (c.saved || cast.has(c.key)) continue;
      const cid = uid('chr_');
      run('INSERT INTO characters(id, name, description, role, origin_project_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?)', cid, c.name, c.description, c.role, p.id, now(), now());
      run('INSERT INTO project_characters(project_id, character_id, char_key) VALUES(?,?,?)', p.id, cid, c.key);
    }
    for (const s of result.scenes) {
      const tStart = timeline?.[s.from]?.start ?? null, tEnd = timeline?.[s.to]?.end ?? null;
      run(`INSERT INTO scenes(id, project_id, idx, narration, visual_description, characters_json, action, location, emotion, shot, camera, lighting, image_prompt, est_duration, t_start, t_end, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid('scn_'), p.id, s.idx, s.narration, s.visual_description, JSON.stringify(s.characters), s.action, s.location, s.emotion, s.shot, s.camera, s.lighting, null,
        tStart != null && tEnd != null ? tEnd - tStart : estimateSeconds(s.narration, speed), tStart, tEnd, now());
    }
  });
  setProject(p.id, { analysis_json: JSON.stringify({ summary: result.summary, analyzed_at: now(), style_id: p.style_id }) });
  ctx.tick(total, total, `${result.scenes.length} escenas`);
  ctx.log(`Narración dividida en ${result.scenes.length} escenas${timeline ? ' (con sus tiempos exactos)' : ''}; ${result.characters.length} personajes.`);
}

/** Etapa 4: un prompt visual distinto para cada escena, escrito a partir de su fragmento de narración. */
async function stagePrompts(p, ctx) {
  const scenes = loadScenes(p.id);
  const todo = scenes.filter(s => !s.image_prompt);
  ctx.stage('prompts', Math.max(1, todo.length), 'Generando prompts con IA');
  if (!todo.length) { ctx.tick(1, 1, 'Prompts ya generados'); return; }
  const cast = [...projectCast(p.id, p.style_id).values()].map(c => ({ key: c.char_key, name: c.name, description: c.description }));
  const prompts = await generatePrompts({
    scenes: todo, style: getStyle(p.style_id), cast, language: p.narration.language || getSettings().language, signal: ctx.signal,
    onProgress: (d, t) => ctx.tick(Math.min(todo.length, Math.round((d / t) * todo.length)), todo.length, `Prompts escritos: ${Math.min(todo.length, Math.round((d / t) * todo.length))} de ${todo.length}`),
  });
  tx(() => { for (const s of todo) run('UPDATE scenes SET image_prompt = ?, updated_at = ? WHERE id = ?', prompts.get(s.idx), now(), s.id); });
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
  const errors = await pool(missing, Number(getSettings().image_concurrency) || 3, async c => {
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

async function stageImages(p, ctx) {
  const scenes = loadScenes(p.id);
  const todo = scenes.filter(s => !(s.image_path && fs.existsSync(s.image_path)));
  ctx.stage('images', scenes.length);
  let done = scenes.length - todo.length;
  ctx.tick(done, scenes.length);
  const errors = await pool(todo, Number(getSettings().image_concurrency) || 3, async s => {
    try {
      const t0 = Date.now();
      await generateSceneImage(p, s, { signal: ctx.signal, onProgress: msg => ctx.tick(done, scenes.length, `Escena ${s.idx + 1}: ${msg}`) });
      ctx.metric?.('image', Date.now() - t0);
    } catch (e) {
      run('UPDATE scenes SET image_error = ? WHERE id = ?', e.message, s.id);
      throw e;
    }
    ctx.tick(++done, scenes.length, `Imagen ${done}/${scenes.length}`);
  }, ctx.signal);
  if (errors.length) {
    throw new Error(`${errors.length} imagen(es) no se pudieron generar (escena ${errors.map(e => e.item.idx + 1).join(', ')}): ${errors[0].error.message}`);
  }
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

async function stageAnimate(p, ctx) {
  const all = loadScenes(p.id);
  const targets = scenesToAnimate(p, all);
  if (!targets.length) return;
  const todo = targets.filter(sc => !(sc.video_path && fs.existsSync(sc.video_path)));
  const provider = getSettings().animation_provider || 'comfyui';
  ctx.stage('animating', targets.length, `Generando animación (${provider === 'veo' ? 'Veo' : 'LTX-Video local'})`);
  let done = targets.length - todo.length;
  ctx.tick(done, targets.length);
  for (const sc of todo) { // de una en una: es costoso y tiene límites de uso
    ctx.throwIfAborted();
    try {
      await generateSceneVideo(p, sc, { signal: ctx.signal, onProgress: m => ctx.tick(done, targets.length, `Escena ${sc.idx + 1}: ${m}`) });
    } catch (e) {
      run('UPDATE scenes SET video_error = ? WHERE id = ?', e.message, sc.id);
      throw e;
    }
    ctx.tick(++done, targets.length, `Escena ${sc.idx + 1} animada`);
    ctx.log(`Escena ${sc.idx + 1} animada (${provider === 'veo' ? 'Veo' : 'LTX-Video en ComfyUI'}).`);
  }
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
  const res = await renderVideo({
    workDir: dir,
    scenes: scenes.map(sc => ({ image: sc.image_path, video: scenesToAnimate(p, [sc]).length && sc.video_path && fs.existsSync(sc.video_path) ? sc.video_path : null, audio: p.narration.enabled ? sc.audio_path : null, duration: sc.duration, camera: sc.camera })),
    outPath: tmp,
    aspect: p.options.aspect || '16:9',
    resolution: p.options.resolution || s.resolution,
    fps: Number(s.fps) || 30,
    transition: p.options.transition || s.transition,
    motion: (p.options.camera_motion ?? s.camera_motion) !== 'off',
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

/** Crear video completo. payload.reanalyze fuerza un nuevo análisis del guion. */
async function produce(projectId, payload, ctx) {
  let p = loadProject(projectId);
  const upload = p.narration.enabled && p.narration.mode === 'upload';
  if (!upload && !p.script.trim()) throw new Error('El guion está vacío.');
  getStyle(p.style_id);
  setProject(p.id, { status: 'processing', error: null });

  let haveScenes = loadScenes(p.id).length > 0;
  const reviewFirst = p.options.review_storyboard && !payload.approved;
  await preflight(p, ctx, { analysis: payload.reanalyze || !haveScenes || loadScenes(p.id).some(s => !s.image_prompt), images: !reviewFirst, voice: true, music: !reviewFirst });

  // 1–2. Voz y tiempos (o audio subido + transcripción).
  if (p.narration.enabled) {
    if (!upload) await stageVoice(p, ctx, haveScenes && !payload.reanalyze ? loadScenes(p.id) : null);
    p = loadProject(projectId);
    if (!upload || !haveScenes || payload.reanalyze) await stageTranscribe(p, ctx);
    p = loadProject(projectId);
  }
  // 3. Escenas.
  if (payload.reanalyze || !haveScenes) await stageScenes(p, ctx);
  p = loadProject(projectId);
  // 4. Prompts.
  await stagePrompts(p, ctx);
  // Personajes (referencias, solo si el generador las usa) y revisión opcional.
  await stageCharacters(p, ctx);
  if (reviewFirst) {
    setProject(p.id, { status: 'storyboard' });
    ctx.stage('storyboard', 0);
    return { stage: 'storyboard' };
  }
  // 5–6. Imágenes y animación.
  await stageImages(p, ctx);
  await stageAnimate(loadProject(projectId), ctx);
  // 7. Ensamblar: narración por escena, tiempos y música.
  p = loadProject(projectId);
  if (p.narration.enabled) await assembleSceneAudio(p, loadScenes(p.id), ctx);
  const scenes = sceneDurations(p);
  const total = scenes.reduce((a, s) => a + s.duration, 0);
  const musicPath = await stageMusic(p, ctx, total);
  // 8. Render.
  p = loadProject(projectId);
  await stageRender(p, ctx, scenes, musicPath);
  return { stage: 'done' };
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
