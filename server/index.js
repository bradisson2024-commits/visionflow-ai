import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { YoutubeTranscript } from 'youtube-transcript';
import { cfg, providers, UserError } from './config.js';
import { bus, projects, projectDir, mediaUrl, mediaPath, channels, characters, customStyles, recoverInterrupted } from './store.js';
import { categories, findIdea } from './catalog.js';
import { allStyles, getStyle } from './styles.js';
import { listVoices, synthesize, previewVoice } from './providers/tts.js';
import { transcribe } from './providers/stt.js';
import { generateImage } from './providers/image.js';
import { writeScript, rewriteScript, designStyle, proposeCharacters, modifyCharacterSheet, describeCharacterImage, publishMetadata } from './ai.js';
import { characterImagePrompt, characterEditPrompt } from './characters.js';
import { runTask } from './tasks.js';
import { runPipeline, newJob, isRunning, generateSceneImage, STAGES } from './pipeline.js';
import { composePrompt, sceneCount } from './scenes.js';
import { ffmpeg, probeDuration, hasAudioStream } from './ffmpeg.js';
import { ensureThumb, thumbFile, placeholderSvg } from './thumbs.js';
import { importImages, startWatch, stopWatch, watchStatus, swapScenes, clearScene, promptsText, completeness, defaultFolder } from './flow.js';

fs.mkdirSync(cfg.dataDir, { recursive: true });
recoverInterrupted();

const app = express();
app.use(express.json({ limit: '2mb' }));
const upload = multer({ dest: path.join(cfg.dataDir, 'uploads'), limits: { fileSize: 500 * 1024 * 1024 } });
const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function loadProject(req) {
  const p = projects.get(req.params.id);
  if (!p) throw new UserError('Proyecto no encontrado', 404);
  return p;
}
/** Vista pública del proyecto (sin datos internos). */
const view = p => ({ ...p, running: isRunning(p.id), flowWatch: watchStatus(p.id) });

// ── Configuración / catálogo ───────────────────────────
app.get('/api/config', (req, res) => res.json({
  appName: cfg.appName, providers: providers(), defaultVoiceName: cfg.defaultVoiceName,
  stages: STAGES.map(s => ({ key: s.key, label: s.label })), wordsPerMinute: cfg.wordsPerMinute,
}));
app.get('/api/catalog', (req, res) => res.json(categories.map(c => ({ ...c, count: c.ideas.length }))));
app.get('/api/styles', (req, res) => res.json(allStyles()));

app.get('/api/thumb/:kind/:key', ah(async (req, res) => {
  const { kind, key } = req.params;
  let prompt, label, aspect = '16:9';
  if (kind === 'style') {
    const s = allStyles().find(x => x.id === key); if (!s) return res.sendStatus(404);
    prompt = `${s.prompt}. ${s.sample}. No text.`; label = s.name;
    if (s.thumb && fs.existsSync(mediaPath(s.thumb))) return res.sendFile(mediaPath(s.thumb));
  } else if (kind === 'idea') {
    const i = findIdea(key); if (!i) return res.sendStatus(404);
    prompt = `Editorial cinematic illustration for a YouTube video thumbnail about: "${i.title}". ${i.desc}. Rich detail, dramatic lighting, no text.`; label = i.title;
  } else return res.sendStatus(404);
  const auto = kind === 'style' ? cfg.autoStyleThumbs : cfg.autoIdeaThumbs;
  const file = fs.existsSync(thumbFile(kind, key)) ? thumbFile(kind, key) : auto ? await ensureThumb(kind, key, prompt, aspect) : null;
  if (file) { res.set('Cache-Control', 'public, max-age=86400'); return res.sendFile(file); }
  res.set('Cache-Control', 'no-store').type('image/svg+xml').send(placeholderSvg(label, key));
}));

// ── Voces ──────────────────────────────────────────────
app.get('/api/voices', ah(async (req, res) => res.json(await listVoices())));
app.get('/api/voices/:vid/preview', ah(async (req, res) => {
  const v = (await listVoices()).find(x => x.id === req.params.vid);
  if (!v) throw new UserError('Voz no encontrada', 404);
  if (v.previewUrl) return res.redirect(v.previewUrl);
  const f = path.join(cfg.dataDir, 'voice-previews', `${v.id.replace(/[^a-z0-9]/gi, '_')}.mp3`);
  if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); await previewVoice(v.id, f, `Hola, soy ${v.name}. Así sonará la narración de tu vídeo.`); }
  res.sendFile(f);
}));

// ── Proyectos ──────────────────────────────────────────
app.get('/api/projects', (req, res) => res.json(projects.list().slice(0, 50).map(p => ({ id: p.id, title: p.title, updatedAt: p.updatedAt, status: p.job?.status || 'draft' }))));
app.post('/api/projects', (req, res) => {
  const idea = req.body.ideaId ? findIdea(req.body.ideaId) : null;
  const p = projects.create({
    title: idea?.title || 'Nuevo vídeo', idea, format: '16:9', inputMethod: idea ? 'idea' : 'paste',
    language: req.body.language || 'es', ideaText: idea ? `${idea.title}. ${idea.desc}` : '', durationMin: idea?.minutes || 10,
    script: '', scriptOriginal: '', voiceId: null, voiceName: null, audio: null,
    styleId: 'personaje-2d', secondsPerImage: 6, character: { mode: 'auto' }, reviewImages: false,
    music: null, step: 1, tasks: {}, job: null,
  });
  res.json(view(p));
});
app.get('/api/projects/:id', ah(async (req, res) => res.json(view(loadProject(req)))));
// Progreso en tiempo real (Server-Sent Events): se envía el proyecto cada vez que cambia (máx. ~5 veces/s).
app.get('/api/projects/:id/stream', ah(async (req, res) => {
  const p = loadProject(req);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  let timer = null, last = 0;
  const send = () => { timer = null; last = Date.now(); res.write(`data: ${JSON.stringify(view(projects.get(p.id)))}\n\n`); };
  const onChange = id => {
    if (id !== p.id || timer) return;
    timer = setTimeout(send, Math.max(0, 200 - (Date.now() - last)));
  };
  bus.on('change', onChange);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  send();
  req.on('close', () => { bus.off('change', onChange); clearInterval(ping); if (timer) clearTimeout(timer); });
}));

const EDITABLE = ['title', 'format', 'inputMethod', 'language', 'ideaText', 'durationMin', 'script', 'voiceId', 'voiceName', 'styleId', 'secondsPerImage', 'reviewImages', 'imageSource', 'flowPrompts', 'step', 'youtubeUrl', 'channelId'];
app.patch('/api/projects/:id', ah(async (req, res) => {
  const p = loadProject(req);
  if (p.job?.status === 'running') throw new UserError('El vídeo se está generando');
  for (const k of EDITABLE) if (k in req.body) p[k] = req.body[k];
  if ('script' in req.body && p.audio && !p.audio.uploaded && req.body.script !== p.audio.script) p.audio = { ...p.audio, stale: true };
  if (req.body.musicVolume != null && p.music) p.music.volume = Number(req.body.musicVolume);
  if (req.body.removeMusic) p.music = null;
  if (p.secondsPerImage) p.secondsPerImage = Math.min(20, Math.max(2, Number(p.secondsPerImage)));
  if (p.durationMin) p.durationMin = Math.min(60, Math.max(5, Number(p.durationMin)));
  projects.save(p); res.json(view(p));
}));

// Paso 1 · guion desde una idea
app.post('/api/projects/:id/script', ah(async (req, res) => {
  const p = loadProject(req);
  const idea = String(req.body.ideaText ?? p.ideaText ?? '').slice(0, 3000).trim();
  if (!idea) throw new UserError('Escribe tu idea o tema');
  if (!providers().llm) throw new UserError('No hay modelo de texto configurado (GEMINI_API_KEY, ANTHROPIC_API_KEY u OPENAI_API_KEY).', 503);
  Object.assign(p, { ideaText: idea, language: req.body.language || p.language, durationMin: Number(req.body.durationMin || p.durationMin) });
  runTask(p, 'script', async prog => {
    const text = await writeScript({ idea, language: p.language, minutes: p.durationMin }, prog);
    p.script = text; p.scriptOriginal = text;
    if (p.title === 'Nuevo vídeo') p.title = idea.split(/[.\n]/)[0].slice(0, 90);
  });
  res.json(view(p));
}));

// Paso 1 · desde YouTube (subtítulos reales del vídeo)
app.post('/api/projects/:id/youtube', ah(async (req, res) => {
  const p = loadProject(req);
  const url = String(req.body.url || '').trim();
  if (!/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//.test(url)) throw new UserError('Introduce una URL de YouTube válida');
  p.youtubeUrl = url;
  const mode = req.body.mode === 'rewrite' ? 'rewrite' : 'transcript';
  runTask(p, 'youtube', async prog => {
    prog(0.1, 'Obteniendo los subtítulos del vídeo');
    let items;
    try { items = await YoutubeTranscript.fetchTranscript(url, { lang: p.language }); }
    catch { items = await YoutubeTranscript.fetchTranscript(url).catch(e => { throw new Error(`No se pudieron obtener los subtítulos: ${e.message}`); }); }
    const decode = s => s.replace(/&amp;#39;|&#39;/g, "'").replace(/&amp;quot;|&quot;/g, '"').replace(/&amp;/g, '&');
    const source = items.map(i => decode(i.text)).join(' ').replace(/\s+/g, ' ').trim();
    if (!source) throw new Error('El vídeo no tiene subtítulos disponibles');
    let text = source;
    if (mode === 'rewrite') {
      prog(0.4, 'Reescribiendo como guion original');
      text = await rewriteScript({ source, language: p.language, minutes: req.body.durationMin ? Number(req.body.durationMin) : null, extra: req.body.instructions });
    }
    p.script = text; p.scriptOriginal = text;
  });
  res.json(view(p));
}));

// Paso 1 · subir audio (se usa como narración y se transcribe)
app.post('/api/projects/:id/audio', upload.single('file'), ah(async (req, res) => {
  const p = loadProject(req);
  if (!req.file) throw new UserError('Sube un archivo de audio');
  const dir = path.join(projectDir(p.id), 'audio');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'narration.mp3');
  try {
    if (!(await hasAudioStream(req.file.path))) throw new UserError('El archivo no contiene audio');
    await ffmpeg(['-i', req.file.path, '-vn', '-ar', '44100', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '160k', out]);
  } catch (e) { throw e instanceof UserError ? e : new UserError('Formato de audio no compatible'); }
  finally { fs.rmSync(req.file.path, { force: true }); }
  const duration = await probeDuration(out);
  p.audio = { url: mediaUrl(out, Date.now()), duration, uploaded: true, fileName: req.file.originalname, ready: false };
  p.voiceId = null; p.voiceName = 'Audio subido';
  runTask(p, 'audio', async prog => {
    prog(0.2, 'Transcribiendo el audio');
    const t = await transcribe(out, p.language);
    const tf = path.join(dir, 'words.json');
    fs.writeFileSync(tf, JSON.stringify(t.words));
    p.script = t.text.trim(); p.scriptOriginal = p.script;
    p.audio.transcriptFile = tf; p.audio.ready = true; p.audio.script = p.script;
  });
  res.json(view(p));
}));

// Paso 1 · generar voz
app.post('/api/projects/:id/voice', ah(async (req, res) => {
  const p = loadProject(req);
  const script = String(req.body.script ?? p.script ?? '').trim();
  if (!script) throw new UserError('El guion está vacío');
  if (script.replace(/\s/g, '').length < 20) throw new UserError('El guion es demasiado corto');
  const voiceId = req.body.voiceId || p.voiceId;
  if (!voiceId) throw new UserError('Elige una voz');
  p.script = script; p.voiceId = voiceId; p.voiceName = req.body.voiceName || p.voiceName;
  runTask(p, 'voice', async prog => {
    const r = await synthesize(script, voiceId, path.join(projectDir(p.id), 'audio'), prog);
    p.audio = { url: mediaUrl(r.file, Date.now()), duration: r.duration, chunks: r.chunks, script, ready: true, voiceId };
  });
  res.json(view(p));
}));

// Paso 2 · estilos con IA
app.post('/api/styles/custom', ah(async (req, res) => {
  const description = String(req.body.description || '').trim().slice(0, 1500);
  if (description.length < 5) throw new UserError('Describe el estilo');
  const s = await designStyle(description);
  const style = customStyles.add({ name: s.name, prompt: s.prompt, sample: s.sample, description });
  if (providers().image) await ensureThumb('style', style.id, `${style.prompt}. ${style.sample}. No text.`);
  res.json({ ...style, custom: true });
}));

// Paso 2 · personaje
app.post('/api/projects/:id/character/samples', ah(async (req, res) => {
  const p = loadProject(req);
  if (!p.script) throw new UserError('Primero necesitas un guion');
  const style = getStyle(p.styleId);
  p.character = { ...p.character, mode: 'auto', samples: [], selected: null };
  runTask(p, 'samples', async prog => {
    prog(0.1, 'Analizando el guion y el estilo');
    const opts = await proposeCharacters({ script: p.script, styleName: style.name, title: p.title });
    let done = 0;
    prog(0.3, 'Creando las muestras');
    p.character.samples = await Promise.all(opts.map(async (o, i) => {
      const f = path.join(projectDir(p.id), 'character', `sample-${i + 1}-${Date.now()}.png`);
      await generateImage({ prompt: characterImagePrompt(style, o.sheet), aspect: '1:1', out: f });
      prog(0.3 + 0.7 * ++done / opts.length, `Muestra ${done} de ${opts.length}`);
      return { name: o.name, sheet: o.sheet, image: mediaUrl(f), styleId: style.id };
    }));
    p.character.selected = 0;
  });
  res.json(view(p));
}));

app.post('/api/projects/:id/character/modify', ah(async (req, res) => {
  const p = loadProject(req);
  const i = Number(req.body.index ?? p.character?.selected ?? 0);
  const sample = p.character?.samples?.[i];
  const instruction = String(req.body.instruction || '').trim().slice(0, 500);
  if (!sample) throw new UserError('Elige primero una muestra');
  if (!instruction) throw new UserError('Escribe qué quieres cambiar');
  const style = getStyle(p.styleId);
  runTask(p, 'samples', async prog => {
    prog(0.2, 'Aplicando el cambio a la muestra');
    const sheet = await modifyCharacterSheet(sample.sheet, instruction);
    const f = path.join(projectDir(p.id), 'character', `sample-${i + 1}-${Date.now()}.png`);
    await generateImage({ prompt: characterEditPrompt(style, sheet, instruction), aspect: '1:1', refs: [mediaPath(sample.image)], out: f });
    p.character.samples[i] = { ...sample, sheet, image: mediaUrl(f), previous: sample.image };
    p.character.selected = i;
  });
  res.json(view(p));
}));

app.post('/api/projects/:id/character/upload', upload.single('file'), ah(async (req, res) => {
  const p = loadProject(req);
  if (!req.file || !/^image\//.test(req.file.mimetype)) throw new UserError('Sube una imagen (PNG, JPG o WebP)');
  const dir = path.join(projectDir(p.id), 'character');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `upload-${Date.now()}.png`);
  await ffmpeg(['-i', req.file.path, '-vf', "scale='min(1536,iw)':-2", '-frames:v', '1', f]);
  fs.rmSync(req.file.path, { force: true });
  p.character = { mode: 'upload', upload: mediaUrl(f), ref: mediaUrl(f), name: p.character?.name || '', sheet: '' };
  if (providers().llm) runTask(p, 'samples', async prog => {
    prog(0.3, 'Analizando la imagen de referencia');
    const d = await describeCharacterImage(f);
    p.character.sheet = d.sheet; p.character.name ||= d.name;
  });
  else projects.save(p);
  res.json(view(p));
}));

app.post('/api/projects/:id/character/confirm', ah(async (req, res) => {
  const p = loadProject(req);
  const { mode, name, save, index, savedId } = req.body;
  const style = getStyle(p.styleId);
  if (mode === 'none') p.character = { mode: 'none' };
  else if (mode === 'auto') {
    const s = p.character?.samples?.[Number(index ?? p.character.selected ?? 0)];
    if (!s) throw new UserError('Genera y elige una muestra');
    p.character = { ...p.character, mode: 'auto', name: name || s.name, sheet: s.sheet, ref: s.image, selected: Number(index ?? 0), save: !!save, savedId: null, confirmed: true };
  } else if (mode === 'upload') {
    if (!p.character?.ref) throw new UserError('Sube una imagen de referencia');
    p.character = { ...p.character, mode: 'upload', name: name || p.character.name || 'Mi personaje', save: !!save, savedId: null, confirmed: true };
  } else if (mode === 'channel') {
    const c = characters.get(savedId);
    if (!c) throw new UserError('Personaje no encontrado');
    p.character = { mode: 'channel', name: c.name, sheet: c.sheet, ref: c.ref, savedId: c.id, confirmed: true };
  } else throw new UserError('Modo de personaje no válido');
  if (p.character.save && !p.character.savedId && p.character.sheet) {
    const c = characters.add({ name: p.character.name, sheet: p.character.sheet, ref: p.character.ref, styleId: style.id, styleName: style.name });
    p.character.savedId = c.id;
  }
  projects.save(p); res.json(view(p));
}));

app.get('/api/characters', (req, res) => res.json(characters.all()));
app.delete('/api/characters/:cid', (req, res) => { characters.remove(req.params.cid); res.json({ ok: true }); });

// Canales: preajustes de estilo + duración + personaje + voz
app.get('/api/channels', (req, res) => res.json(channels.all()));
app.post('/api/channels', ah(async (req, res) => {
  const p = projects.get(req.body.projectId);
  if (!p) throw new UserError('Proyecto no encontrado', 404);
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!name) throw new UserError('Ponle nombre al canal');
  let characterId = p.character?.savedId || null;
  if (!characterId && p.character?.sheet && p.character?.ref) {
    const st = getStyle(p.styleId);
    characterId = characters.add({ name: p.character.name, sheet: p.character.sheet, ref: p.character.ref, styleId: st.id, styleName: st.name }).id;
    p.character.savedId = characterId; projects.save(p);
  }
  res.json(channels.add({ name, styleId: p.styleId, secondsPerImage: p.secondsPerImage, characterMode: p.character?.mode || 'auto', characterId, voiceId: p.voiceId, voiceName: p.voiceName, format: p.format }));
}));
app.post('/api/projects/:id/apply-channel', ah(async (req, res) => {
  const p = loadProject(req);
  const ch = channels.get(req.body.channelId);
  if (!ch) throw new UserError('Canal no encontrado', 404);
  p.styleId = ch.styleId; p.secondsPerImage = ch.secondsPerImage; p.channelId = ch.id;
  const c = ch.characterId && characters.get(ch.characterId);
  p.character = c ? { mode: 'channel', name: c.name, sheet: c.sheet, ref: c.ref, savedId: c.id, confirmed: true } : { mode: ch.characterMode === 'none' ? 'none' : 'auto' };
  projects.save(p); res.json(view(p));
}));
app.delete('/api/channels/:cid', (req, res) => { channels.remove(req.params.cid); res.json({ ok: true }); });

// Paso 3 · música opcional
app.post('/api/projects/:id/music', upload.single('file'), ah(async (req, res) => {
  const p = loadProject(req);
  if (!req.file) throw new UserError('Sube un archivo de audio');
  const out = path.join(projectDir(p.id), 'audio', 'music.mp3');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  try { await ffmpeg(['-i', req.file.path, '-vn', '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', out]); }
  catch { throw new UserError('Formato de audio no compatible'); }
  finally { fs.rmSync(req.file.path, { force: true }); }
  p.music = { url: mediaUrl(out, Date.now()), name: req.file.originalname, volume: 0.12, duration: await probeDuration(out) };
  projects.save(p); res.json(view(p));
}));

// Paso 3 · generar
app.post('/api/projects/:id/generate', ah(async (req, res) => {
  const p = loadProject(req);
  if (isRunning(p.id)) return res.json(view(p));
  if (!p.audio?.ready || p.audio.stale) throw new UserError('Genera la voz antes de crear el vídeo');
  if (req.body.imageSource) p.imageSource = req.body.imageSource === 'flow' ? 'flow' : 'auto';
  if (req.body.flowPrompts) p.flowPrompts = req.body.flowPrompts === 'ai' ? 'ai' : 'fast';
  if (!providers().image && p.imageSource !== 'flow') throw new UserError('No hay motor de imágenes configurado (GEMINI_API_KEY, OPENAI_API_KEY o FAL_KEY). Puedes crear las imágenes con Google Flow.', 503);
  if (!providers().llm) throw new UserError('No hay modelo de texto configurado.', 503);
  p.reviewImages = !!req.body.reviewImages;
  stopWatch(p.id);
  p.job = newJob(); p.scenes = []; p.output = null; p.step = 4;
  projects.save(p);
  runPipeline(p.id);
  res.json(view(p));
}));
app.post('/api/projects/:id/retry', ah(async (req, res) => {
  const p = loadProject(req);
  if (!p.job || isRunning(p.id)) return res.json(view(p));
  for (const s of p.job.stages) if (s.status === 'error') { s.status = 'pending'; s.detail = ''; }
  runPipeline(p.id);
  res.json(view(p));
}));
app.post('/api/projects/:id/assemble', ah(async (req, res) => {
  const p = loadProject(req);
  if (p.job?.status !== 'review') throw new UserError('El proyecto no está en revisión');
  if (p.scenes.some(s => s.status !== 'done')) throw new UserError('Hay escenas sin imagen');
  p.job.reviewApproved = true;
  stopWatch(p.id, 'montaje');
  p.job.stages.find(s => s.key === 'images').status = 'done';
  runPipeline(p.id);
  res.json(view(p));
}));
app.post('/api/projects/:id/scenes/:n/regenerate', ah(async (req, res) => {
  const p = loadProject(req);
  if (p.job?.status !== 'review' && p.job?.status !== 'error') throw new UserError('Solo se pueden regenerar escenas en revisión');
  const s = p.scenes.find(x => x.n === Number(req.params.n));
  if (!s) throw new UserError('Escena no encontrada', 404);
  if (s.status === 'running') return res.json(view(p));
  if (typeof req.body.prompt === 'string' && req.body.prompt.trim() && req.body.prompt.trim() !== s.prompt) { s.prompt = req.body.prompt.trim(); s.promptEdited = true; }
  else if (req.body.description) {
    s.description = String(req.body.description); s.promptEdited = false;
    const style = getStyle(p.styleId);
    s.prompt = composePrompt({ scene: s, style, character: p.character?.sheet && p.character.mode !== 'none' ? p.character : null, bible: p.bible, prev: p.scenes[s.n - 2], aspect: p.format });
  }
  generateSceneImage(p, s).catch(e => { s.status = 'error'; s.error = e.message; projects.save(p); });
  res.json(view(p));
}));

// ── Google Flow (sin API pública: el usuario genera allí y 3 Clics importa las imágenes) ──
const flowProject = req => {
  const p = loadProject(req);
  if (p.imageSource !== 'flow' || p.job?.status !== 'review') throw new UserError('El proyecto no está esperando imágenes de Google Flow');
  return p;
};
app.get('/api/flow/default-folder', (req, res) => res.json({ folder: defaultFolder() }));
app.get('/api/projects/:id/flow/prompts.txt', ah(async (req, res) => {
  const p = loadProject(req);
  if (!p.scenes?.some(s => s.prompt)) throw new UserError('Aún no hay prompts', 404);
  const name = (p.title || 'prompts').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 50) || 'prompts';
  res.attachment(`${name}-prompts-flow.txt`).type('text/plain; charset=utf-8').send('\ufeff' + promptsText(p));
}));
// Importación masiva: varias imágenes o una carpeta entera en una sola subida.
app.post('/api/projects/:id/flow/import', upload.array('files', 2000), ah(async (req, res) => {
  const p = flowProject(req);
  let meta = [];
  try { meta = JSON.parse(req.body.meta || '[]'); } catch { /* sin metadatos */ }
  const files = (req.files || []).map((f, i) => ({ path: f.path, name: path.basename(meta[i]?.name || Buffer.from(f.originalname, 'latin1').toString('utf8')), mtime: Number(meta[i]?.lastModified) || i }));
  if (!files.length) throw new UserError('No llegó ninguna imagen');
  const scene = Number(req.body.scene) || null;
  if (scene && files.length === 1) files[0].name = `${scene}${path.extname(files[0].name)}`; // reemplazo de una escena concreta
  try { res.json({ ...(await importImages(p.id, files, { via: scene ? 'reemplazo' : 'subida' })), project: view(projects.get(p.id)) }); }
  finally { for (const f of files) fs.rm(f.path, { force: true }, () => {}); }
}));
app.post('/api/projects/:id/flow/watch', ah(async (req, res) => {
  const p = flowProject(req);
  if (req.body.stop) stopWatch(p.id, 'detenida por el usuario');
  else startWatch(p.id, req.body.folder);
  res.json(view(projects.get(p.id)));
}));
app.post('/api/projects/:id/flow/swap', ah(async (req, res) => {
  const p = flowProject(req);
  swapScenes(p, Number(req.body.a), Number(req.body.b));
  res.json(view(p));
}));
app.post('/api/projects/:id/flow/clear', ah(async (req, res) => {
  const p = flowProject(req);
  clearScene(p, Number(req.body.n));
  res.json(view(p));
}));
app.get('/api/projects/:id/flow/check', ah(async (req, res) => res.json(completeness(loadProject(req)))));

// Final
app.get('/api/projects/:id/download', ah(async (req, res) => {
  const p = loadProject(req);
  const f = p.output?.url && mediaPath(p.output.url);
  if (!f || !fs.existsSync(f)) throw new UserError('El vídeo aún no existe', 404);
  const name = (p.title || 'video').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'video';
  res.download(f, `${name}.mp4`);
}));
app.post('/api/projects/:id/publish-metadata', ah(async (req, res) => {
  const p = loadProject(req);
  p.publish = await publishMetadata({ script: p.script, title: p.title, language: p.language });
  projects.save(p); res.json(p.publish);
}));

// Estáticos
app.use('/media', express.static(cfg.dataDir, { fallthrough: false, maxAge: '1h' }));
app.use(express.static(path.resolve('public')));
app.get(/^\/(?!api|media).*/, (req, res) => res.sendFile(path.resolve('public/index.html')));

app.use((err, req, res, next) => {
  const status = err.status && err.status < 600 ? (err instanceof UserError ? err.status : 502) : 500;
  if (!(err instanceof UserError)) console.error(err);
  res.status(status).json({ error: err.message || 'Error' });
});

app.listen(cfg.port, () => {
  const pv = providers();
  console.log(`${cfg.appName} → http://localhost:${cfg.port}`);
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter(a => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map(a => `http://${a.address}:${cfg.port}`);
  if (lan.length) console.log(`En el celular (mismo Wi-Fi) → ${lan.join('  ó  ')}`);
  console.log(`Proveedores · texto: ${pv.llm || '—'} · voz: ${pv.tts.join(', ') || '—'} · transcripción: ${pv.stt || '—'} · imágenes: ${pv.image || '—'}`);
});
