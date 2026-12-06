import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { db, uid, now, userDir } from './db.js';
import { bus } from './bus.js';
import { STYLES, NICHES, FORMATS, getStyle } from './styles.js';
import { VOICES, startKokoro, kokoroStatus, synthesize } from './tts/kokoro.js';
import * as P from './pipeline.js';
import { MUSIC_PRESETS, buildSrt } from './render.js';
import { generateSeo, makeThumbnail } from './publish.js';
import { ffmpeg } from './providers/media.js';
import { suggestTopics, promptForNarration } from './script.js';
import { imageProvider, imageConcurrency, PROVIDER_INFO } from './providers/image.js';
import { llmProvider } from './providers/llm.js';
import { findChannels, findViralVideos, youtubeConfigured, YouTubeError } from './providers/youtube.js';
import { startYouTubeAnalysis, startUploadAnalysis, getAnalysis, listAnalyses } from './analyzer.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
const upload = multer({ dest: userDir('uploads'), limits: { fileSize: 1024 * 1024 * 1024 } });

const H = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---------- autenticación (cada usuario ve solo sus proyectos) ----------
const scrypt = (pass, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pass, salt, 32).toString('hex')}`;
const verify = (pass, stored) => { const [salt, h] = stored.split(':'); return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pass, salt, 32)); };
function newSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)').run(token, userId, now());
  res.setHeader('Set-Cookie', `vf=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 90}`);
  return token;
}
function userFrom(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)vf=([^;]+)/);
  const token = m?.[1] || req.headers.authorization?.replace(/^Bearer /, '');
  if (!token) return null;
  return db.prepare('SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token) || null;
}
const auth = (req, res, next) => { req.user = userFrom(req); if (!req.user) return res.status(401).json({ error: 'Inicia sesión' }); next(); };

app.post('/api/auth/register', H(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '') || (password || '').length < 6) throw bad('Correo válido y contraseña de al menos 6 caracteres');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email.toLowerCase())) throw bad('Ese correo ya está registrado');
  const id = uid('u_');
  db.prepare('INSERT INTO users (id, email, name, pass, created_at) VALUES (?,?,?,?,?)').run(id, email.toLowerCase(), name || email.split('@')[0], scrypt(password), now());
  newSession(res, id);
  res.json({ user: { id, email: email.toLowerCase(), name: name || email.split('@')[0] } });
}));
app.post('/api/auth/login', H(async (req, res) => {
  const { email, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').toLowerCase());
  if (!u || !verify(String(password || ''), u.pass)) throw bad('Correo o contraseña incorrectos', 401);
  newSession(res, u.id);
  res.json({ user: { id: u.id, email: u.email, name: u.name } });
}));
app.post('/api/auth/logout', (req, res) => {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)vf=([^;]+)/);
  if (m) db.prepare('DELETE FROM sessions WHERE token = ?').run(m[1]);
  res.setHeader('Set-Cookie', 'vf=; Path=/; Max-Age=0'); res.json({ ok: true });
});
app.get('/api/me', (req, res) => res.json({ user: userFrom(req) }));

// ---------- catálogo y estado ----------
app.get('/api/catalog', (req, res) => res.json({
  styles: STYLES.map(s => ({ id: s.id, name: s.name, desc: s.desc, character: s.character, image: `/styles/${s.id}.jpg`, defaultCharacter: s.defaultCharacter || null })),
  niches: NICHES, voices: VOICES, formats: Object.keys(FORMATS),
  durations: [30, 60, 120, 180, 300, 600], sceneSeconds: [4, 5, 6, 8, 10],
  music: [{ id: 'none', name: 'Sin música' }, ...Object.entries(MUSIC_PRESETS).map(([id, m]) => ({ id, name: m.name })), { id: 'custom', name: 'Subir mi música' }],
}));

app.get('/api/status', auth, (req, res) => {
  const usage = db.prepare('SELECT kind, provider, SUM(count) count, SUM(cost) cost FROM usage GROUP BY kind, provider').all();
  const today = db.prepare('SELECT kind, provider, count, cost FROM usage WHERE day = ?').all(new Date().toISOString().slice(0, 10));
  const ip = imageProvider();
  res.json({
    tts: { engine: 'Kokoro-82M (local, gratis)', ...kokoroStatus() },
    image: { provider: ip, ...PROVIDER_INFO[ip], concurrency: imageConcurrency() },
    llm: { provider: llmProvider(), cost: llmProvider() === 'gemini' ? 'Gemini: cuota gratuita de Google AI Studio' : 'Pollinations texto: gratis, sin clave' },
    youtube: { configured: youtubeConfigured() },
    queue: P.queueStats(), usage, today,
  });
});

// Muestras de voz (generadas una vez con Kokoro y guardadas)
app.get('/api/voices/:id/sample', H(async (req, res) => {
  const v = VOICES.find(x => x.id === req.params.id);
  if (!v) throw bad('Voz no encontrada', 404);
  const speed = Math.min(1.5, Math.max(0.7, Number(req.query.speed) || 1));
  const f = path.join(userDir('samples'), `${v.id}_${speed.toFixed(2)}.wav`);
  if (!fs.existsSync(f)) await synthesize({ text: `Hola, soy ${v.name}. Así sonará la narración de tu vídeo: clara, natural y con buen ritmo.`, voice: v.id, speed, out: f });
  res.sendFile(f);
}));

app.post('/api/topics', auth, H(async (req, res) => res.json({ topics: await suggestTopics({ niche: req.body.niche || 'general', keywords: req.body.keywords }) })));

// ---------- canales (configuración guardada por estilo) ----------
const channelOut = c => c && { ...c, settings: JSON.parse(c.settings || '{}'), style: getStyle(c.style_id).name };
app.get('/api/channels', auth, (req, res) => res.json({ channels: db.prepare('SELECT * FROM channels WHERE user_id = ? ORDER BY updated_at DESC').all(req.user.id).map(channelOut) }));
const CH_FIELDS = ['name', 'niche', 'style_id', 'voice', 'speed', 'scene_seconds', 'format'];
app.post('/api/channels', auth, H(async (req, res) => {
  const b = req.body || {};
  const style = getStyle(b.style_id);
  const id = uid('c_');
  db.prepare('INSERT INTO channels (id, user_id, name, niche, style_id, voice, speed, scene_seconds, format, settings, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, req.user.id, b.name || `Canal ${style.name}`, b.niche || null, style.id, b.voice || 'ef_dora', Number(b.speed) || 1, Number(b.scene_seconds) || 6, FORMATS[b.format] ? b.format : '16:9', JSON.stringify(b.settings || {}), now(), now());
  res.json({ channel: channelOut(db.prepare('SELECT * FROM channels WHERE id = ?').get(id)) });
}));
app.patch('/api/channels/:id', auth, H(async (req, res) => {
  const c = db.prepare('SELECT * FROM channels WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!c) throw bad('Canal no encontrado', 404);
  const b = req.body || {};
  for (const k of CH_FIELDS) if (b[k] !== undefined) {
    const v = k === 'style_id' ? getStyle(b[k]).id : k === 'speed' || k === 'scene_seconds' ? Number(b[k]) : b[k];
    db.prepare(`UPDATE channels SET ${k} = ? WHERE id = ?`).run(v, c.id);
  }
  if (b.settings) db.prepare('UPDATE channels SET settings = ? WHERE id = ?').run(JSON.stringify(b.settings), c.id);
  db.prepare('UPDATE channels SET updated_at = ? WHERE id = ?').run(now(), c.id);
  res.json({ channel: channelOut(db.prepare('SELECT * FROM channels WHERE id = ?').get(c.id)) });
}));
app.delete('/api/channels/:id', auth, (req, res) => {
  db.prepare('DELETE FROM channels WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- proyectos ----------
function ownProject(req) {
  const p = P.getProject(req.params.id);
  if (!p || p.user_id !== req.user.id) throw bad('Proyecto no encontrado', 404);
  return p;
}
function ownScene(req) {
  const s = db.prepare('SELECT s.* FROM scenes s JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND p.user_id = ?').get(req.params.sid, req.user.id);
  if (!s) throw bad('Escena no encontrada', 404);
  return s;
}
const full = pid => ({ project: P.publicProject(P.getProject(pid)), scenes: P.getScenes(pid).map(P.publicScene) });
function reindex(pid) {
  P.getScenes(pid).forEach((s, i) => db.prepare('UPDATE scenes SET idx = ? WHERE id = ?').run(i, s.id));
}
const changed = pid => { bus.emit(`p:${pid}`, { type: 'scenes', scenes: P.getScenes(pid).map(P.publicScene) }); P.schedule(pid); };

app.get('/api/projects', auth, (req, res) => {
  const rows = db.prepare(`SELECT p.id, p.title, p.topic, p.niche, p.style_id, p.format, p.status, p.duration, p.created_at, p.updated_at, p.video_path,
    (SELECT image_path FROM scenes WHERE project_id = p.id AND image_status = 'done' ORDER BY idx LIMIT 1) thumb,
    (SELECT COUNT(*) FROM scenes WHERE project_id = p.id) scenes FROM projects p WHERE user_id = ? ORDER BY updated_at DESC`).all(req.user.id);
  const url = f => (f ? '/files/' + path.relative(config.dataDir, f).split(path.sep).join('/') : null);
  res.json({ projects: rows.map(r => ({ ...r, thumb: url(r.thumb), hasVideo: !!r.video_path, video_path: undefined })) });
});
app.post('/api/projects', auth, H(async (req, res) => {
  const b = req.body || {};
  if (!String(b.topic || '').trim()) throw bad('Escribe el tema del vídeo');
  if (b.voice && !VOICES.some(v => v.id === b.voice)) throw bad('Voz no válida');
  const p = P.createProject(req.user.id, {
    topic: String(b.topic).trim(), niche: b.niche, style_id: b.style_id, format: b.format, duration: Math.min(1200, Math.max(15, Number(b.duration) || 60)),
    scene_seconds: Math.min(15, Math.max(3, Number(b.scene_seconds) || 6)), voice: b.voice, speed: Math.min(1.5, Math.max(0.7, Number(b.speed) || 1)),
    channel_id: b.channel_id, montage: b.montage, brief: b.brief, source: b.source,
  });
  res.json(full(p.id));
}));
app.get('/api/projects/:id', auth, H(async (req, res) => { ownProject(req); res.json(full(req.params.id)); }));
app.patch('/api/projects/:id', auth, H(async (req, res) => {
  const p = ownProject(req);
  const b = req.body || {};
  const set = {};
  if (b.title !== undefined) set.title = String(b.title).slice(0, 200);
  if (b.voice !== undefined) { if (!VOICES.some(v => v.id === b.voice)) throw bad('Voz no válida'); set.voice = b.voice; }
  if (b.speed !== undefined) set.speed = Math.min(1.5, Math.max(0.7, Number(b.speed)));
  if (b.style_id !== undefined) { const st = getStyle(b.style_id); set.style_id = st.id; if (st.character && !p.character) set.character = st.defaultCharacter; }
  if (b.character !== undefined) set.character = String(b.character).slice(0, 1000);
  if (b.format !== undefined && FORMATS[b.format]) set.format = b.format;
  if (b.montage !== undefined) {
    const m = { ...p.montage };
    for (const k of ['transition', 'motion', 'music', 'musicVolume', 'quality', 'subtitles']) if (b.montage[k] !== undefined) m[k] = b.montage[k];
    set.montage = JSON.stringify(m);
  }
  const keys = Object.keys(set);
  if (keys.length) db.prepare(`UPDATE projects SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map(k => set[k]), now(), p.id);
  if (b.voice !== undefined || b.speed !== undefined) db.prepare("UPDATE scenes SET audio_status = 'pending' WHERE project_id = ? AND audio_status = 'error'").run(p.id);
  if (b.style_id !== undefined || b.character !== undefined || b.format !== undefined) db.prepare("UPDATE scenes SET image_status = 'pending' WHERE project_id = ? AND image_status = 'error'").run(p.id);
  bus.emit(`p:${p.id}`, { type: 'project', project: P.publicProject(P.getProject(p.id)) });
  P.schedule(p.id);
  res.json(full(p.id));
}));
app.delete('/api/projects/:id', auth, H(async (req, res) => {
  const p = ownProject(req);
  db.prepare('DELETE FROM projects WHERE id = ?').run(p.id);
  fs.rmSync(path.join(config.dataDir, 'projects', p.id), { recursive: true, force: true });
  res.json({ ok: true });
}));
app.post('/api/projects/:id/script', auth, H(async (req, res) => { const p = ownProject(req); P.writeScript(p.id); res.json({ ok: true }); }));
app.post('/api/projects/:id/retry', auth, H(async (req, res) => {
  const p = ownProject(req);
  db.prepare("UPDATE scenes SET image_status = 'pending', image_error = NULL WHERE project_id = ? AND image_status = 'error'").run(p.id);
  db.prepare("UPDATE scenes SET audio_status = 'pending', audio_error = NULL WHERE project_id = ? AND audio_status = 'error'").run(p.id);
  if (p.status === 'error_script') P.writeScript(p.id); else { db.prepare('UPDATE projects SET error = NULL WHERE id = ?').run(p.id); P.schedule(p.id); }
  res.json(full(p.id));
}));
app.post('/api/projects/:id/music', auth, upload.single('file'), H(async (req, res) => {
  const p = ownProject(req);
  if (!req.file) throw bad('Falta el archivo de música');
  const out = path.join(P.projectDir(p.id), `music_${Date.now()}.m4a`);
  await ffmpeg(['-i', req.file.path, '-vn', '-c:a', 'aac', '-b:a', '160k', out]).finally(() => fs.rmSync(req.file.path, { force: true }));
  const m = { ...p.montage, music: 'custom', musicPath: out };
  db.prepare('UPDATE projects SET montage = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(m), now(), p.id);
  P.schedule(p.id);
  res.json(full(p.id));
}));

// Tiempo real (Server-Sent Events)
app.get('/api/projects/:id/events', auth, H(async (req, res) => {
  const p = ownProject(req);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write(`data: ${JSON.stringify({ type: 'full', ...full(p.id) })}\n\n`);
  const on = e => res.write(`data: ${JSON.stringify(e)}\n\n`);
  bus.on(`p:${p.id}`, on);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { bus.off(`p:${p.id}`, on); clearInterval(ping); });
}));

// Descargas
app.get('/api/projects/:id/download/:kind', auth, H(async (req, res) => {
  const p = ownProject(req);
  const safe = (p.title || 'video').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'video';
  const dir = P.projectDir(p.id);
  const k = req.params.kind;
  if (k === 'mp4') {
    if (!p.video_path || !fs.existsSync(p.video_path)) throw bad('El vídeo aún no está listo', 409);
    return res.download(p.video_path, `${safe}.mp4`);
  }
  if (k === 'wav' || k === 'mp3') {
    const scenes = P.getScenes(p.id);
    if (!scenes.length || scenes.some(s => s.audio_status !== 'done' || !s.audio_path || !fs.existsSync(s.audio_path))) throw bad('La narración aún no está completa', 409);
    const { buildNarration } = await import('./render.js');
    const wav = path.join(dir, 'narration.wav');
    buildNarration(scenes, wav);
    if (k === 'wav') return res.download(wav, `${safe}.wav`);
    const mp3 = path.join(dir, 'narration.mp3');
    await ffmpeg(['-i', wav, '-c:a', 'libmp3lame', '-b:a', '160k', mp3]);
    return res.download(mp3, `${safe}.mp3`);
  }
  if (k === 'srt') {
    const scenes = P.getScenes(p.id);
    if (scenes.some(s => !s.audio_samples)) throw bad('La narración aún no está completa', 409);
    res.setHeader('content-disposition', `attachment; filename="${encodeURIComponent(safe)}.srt"`);
    return res.type('application/x-subrip; charset=utf-8').send(buildSrt(scenes, FORMATS[p.format] || FORMATS['16:9']));
  }
  if (k === 'thumb') {
    const f = p.thumbs[Number(req.query.i) || 0];
    if (!f || !fs.existsSync(f)) throw bad('Miniatura no encontrada', 404);
    return res.download(f, `${safe}-miniatura.jpg`);
  }
  if (k === 'script') {
    const txt = P.getScenes(p.id).map((s, i) => `ESCENA ${i + 1} [${s.part}]\nNarración: ${s.narration}\nVisual: ${s.visual || ''}\nPrompt: ${s.prompt}\n`).join('\n');
    res.setHeader('content-disposition', `attachment; filename="${encodeURIComponent(safe)}.txt"`);
    return res.type('text/plain; charset=utf-8').send(`${p.title}\n\n${txt}`);
  }
  throw bad('Tipo de descarga no válido');
}));

// ---------- publicación: SEO y miniaturas ----------
app.post('/api/projects/:id/seo', auth, H(async (req, res) => {
  const p = ownProject(req);
  const scenes = P.getScenes(p.id);
  if (!scenes.length || scenes.some(s => !s.audio_samples)) throw bad('Espera a que la narración esté lista (los capítulos usan sus tiempos reales)', 409);
  const seo = await generateSeo(p, scenes);
  db.prepare('UPDATE projects SET seo = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(seo), now(), p.id);
  res.json(full(p.id));
}));
app.post('/api/projects/:id/thumbnail', auth, H(async (req, res) => {
  const p = ownProject(req);
  const b = req.body || {};
  const scenes = P.getScenes(p.id);
  const scene = scenes.find(s => s.id === b.sceneId) || scenes.find(s => s.image_status === 'done');
  const out = await makeThumbnail({ project: p, scene, text: String(b.text || '').slice(0, 60), color: b.color, ai: !!b.ai, dir: P.projectDir(p.id) });
  const thumbs = [out, ...p.thumbs].slice(0, 8);
  for (const old of p.thumbs.filter(f => !thumbs.includes(f))) fs.rmSync(old, { force: true });
  db.prepare('UPDATE projects SET thumbs = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(thumbs), now(), p.id);
  res.json(full(p.id));
}));

// ---------- escenas (editor) ----------
app.post('/api/projects/:id/scenes', auth, H(async (req, res) => {
  const p = ownProject(req);
  const b = req.body || {};
  const narration = String(b.narration || '').trim();
  if (!narration) throw bad('Escribe la narración de la nueva escena');
  let prompt = String(b.prompt || '').trim(), visual = '';
  if (!prompt) ({ image_prompt: prompt, visual } = await promptForNarration({ narration, style: getStyle(p.style_id), character: p.character }));
  const after = Number.isInteger(b.after) ? b.after : P.getScenes(p.id).length - 1;
  db.prepare('UPDATE scenes SET idx = idx + 1 WHERE project_id = ? AND idx > ?').run(p.id, after);
  db.prepare('INSERT INTO scenes (id, project_id, idx, part, narration, visual, prompt, est_seconds) VALUES (?,?,?,?,?,?,?,?)').run(uid('s_'), p.id, after + 1, 'desarrollo', narration, visual, prompt, p.scene_seconds);
  reindex(p.id); changed(p.id);
  res.json(full(p.id));
}));
app.patch('/api/scenes/:sid', auth, H(async (req, res) => {
  const s = ownScene(req);
  const b = req.body || {};
  const set = {};
  if (b.narration !== undefined && String(b.narration).trim()) set.narration = String(b.narration).trim();
  if (b.prompt !== undefined && String(b.prompt).trim()) set.prompt = String(b.prompt).trim();
  if (b.visual !== undefined) set.visual = String(b.visual);
  if (b.min_seconds !== undefined) set.min_seconds = b.min_seconds ? Math.min(60, Math.max(0, Number(b.min_seconds))) : null;
  if (set.narration && set.narration !== s.narration) { set.audio_status = 'pending'; set.audio_error = null; }
  if (set.prompt && set.prompt !== s.prompt) { set.image_status = 'pending'; set.image_error = null; set.image_custom = 0; }
  const keys = Object.keys(set);
  if (keys.length) db.prepare(`UPDATE scenes SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => set[k]), s.id);
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now(), s.project_id);
  changed(s.project_id);
  res.json(full(s.project_id));
}));
app.delete('/api/scenes/:sid', auth, H(async (req, res) => {
  const s = ownScene(req);
  if (P.getScenes(s.project_id).length <= 1) throw bad('El vídeo necesita al menos una escena');
  db.prepare('DELETE FROM scenes WHERE id = ?').run(s.id);
  reindex(s.project_id); changed(s.project_id);
  res.json(full(s.project_id));
}));
app.post('/api/projects/:id/reorder', auth, H(async (req, res) => {
  const p = ownProject(req);
  const ids = req.body?.ids || [];
  const cur = P.getScenes(p.id).map(s => s.id);
  if (ids.length !== cur.length || ids.some(id => !cur.includes(id))) throw bad('Orden no válido');
  ids.forEach((id, i) => db.prepare('UPDATE scenes SET idx = ? WHERE id = ?').run(i, id));
  changed(p.id);
  res.json(full(p.id));
}));
app.post('/api/scenes/:sid/regenerate', auth, H(async (req, res) => {
  const s = ownScene(req);
  db.prepare("UPDATE scenes SET variant = variant + 1, image_custom = 0, image_status = 'pending', image_error = NULL WHERE id = ?").run(s.id);
  changed(s.project_id);
  res.json(full(s.project_id));
}));
app.post('/api/scenes/:sid/reprompt', auth, H(async (req, res) => {
  const s = ownScene(req);
  const p = P.getProject(s.project_id);
  const r = await promptForNarration({ narration: s.narration, style: getStyle(p.style_id), character: p.character });
  db.prepare("UPDATE scenes SET prompt = ?, visual = ?, image_custom = 0, image_status = 'pending', image_error = NULL WHERE id = ?").run(r.image_prompt, r.visual, s.id);
  changed(s.project_id);
  res.json(full(s.project_id));
}));
app.post('/api/scenes/:sid/retry', auth, H(async (req, res) => {
  const s = ownScene(req);
  db.prepare("UPDATE scenes SET image_status = CASE WHEN image_status = 'error' THEN 'pending' ELSE image_status END, audio_status = CASE WHEN audio_status = 'error' THEN 'pending' ELSE audio_status END, image_error = NULL, audio_error = NULL WHERE id = ?").run(s.id);
  changed(s.project_id);
  res.json(full(s.project_id));
}));
app.post('/api/scenes/:sid/image', auth, upload.single('file'), H(async (req, res) => {
  const s = ownScene(req);
  if (!req.file) throw bad('Falta la imagen');
  const out = path.join(P.projectDir(s.project_id), `custom_${s.id}_${Date.now()}.jpg`);
  await ffmpeg(['-i', req.file.path, '-frames:v', '1', '-vf', "scale='min(2048,iw)':-2", '-q:v', '2', out]).finally(() => fs.rmSync(req.file.path, { force: true }));
  const key = 'custom' + crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex').slice(0, 18);
  db.prepare("UPDATE scenes SET image_path = ?, image_key = ?, image_custom = 1, image_status = 'done', image_error = NULL, image_ms = 0, image_provider = 'subida' WHERE id = ?").run(out, key, s.id);
  changed(s.project_id);
  res.json(full(s.project_id));
}));

// ---------- buscador de YouTube ----------
const ytRoute = fn => H(async (req, res) => {
  try { res.json(await fn(req.query)); } catch (e) { if (e instanceof YouTubeError) throw bad(e.message, 422); throw e; }
});
app.get('/api/youtube/videos', auth, ytRoute(async q => ({ videos: await findViralVideos(q) })));
app.get('/api/youtube/channels', auth, ytRoute(async q => ({ channels: await findChannels(q) })));

// ---------- analizador y recreador ----------
app.post('/api/analyze/youtube', auth, H(async (req, res) => res.json({ id: startYouTubeAnalysis(req.user.id, req.body?.url) })));
app.post('/api/analyze/upload', auth, upload.single('file'), H(async (req, res) => {
  if (!req.file) throw bad('Sube un vídeo');
  res.json({ id: startUploadAnalysis(req.user.id, req.file, req.body?.notes || '') });
}));
app.get('/api/analyses', auth, (req, res) => res.json({ analyses: listAnalyses(req.user.id) }));
app.get('/api/analyses/:id', auth, (req, res) => {
  const a = getAnalysis(req.params.id, req.user.id);
  a ? res.json({ analysis: a }) : res.status(404).json({ error: 'No encontrado' });
});
app.post('/api/analyses/:id/recreate', auth, H(async (req, res) => {
  const a = getAnalysis(req.params.id, req.user.id);
  if (!a || a.status !== 'done') throw bad('El análisis no está listo');
  const an = a.result.analysis || {};
  const b = req.body || {};
  const p = P.createProject(req.user.id, {
    topic: b.topic || an.improved_idea || an.topic, niche: b.niche, style_id: b.style_id || an.suggested_style,
    format: b.format, duration: Number(b.duration) || 60, scene_seconds: Number(b.scene_seconds) || 6, voice: b.voice, speed: b.speed,
    brief: `${an.recreate_brief || ''} Gancho de referencia (no copiar literal): ${an.hook || ''}. Estructura: ${(an.structure || []).join(' → ')}`,
    source: { analysis: a.id, kind: a.kind, ref: a.source },
  });
  res.json(full(p.id));
}));

// ---------- archivos (solo del propietario) ----------
app.use('/files', (req, res, next) => {
  const user = userFrom(req);
  if (!user) return res.status(401).end();
  const [kind, id] = req.path.split('/').filter(Boolean);
  if (kind === 'projects' && !db.prepare('SELECT 1 FROM projects WHERE id = ? AND user_id = ?').get(id, user.id)) return res.status(404).end();
  if (kind === 'analyses' && !db.prepare('SELECT 1 FROM analyses WHERE id = ? AND user_id = ?').get(id, user.id)) return res.status(404).end();
  if (!['projects', 'analyses', 'samples', 'music'].includes(kind)) return res.status(404).end();
  next();
}, express.static(config.dataDir, { maxAge: '1h' }));

// ---------- interfaz ----------
const dist = path.join(config.root, 'web', 'dist');
app.use(express.static(dist, { maxAge: '1h', index: false }));
app.use(express.static(path.join(config.root, 'web', 'public'), { maxAge: '1d', index: false }));
app.get(/^\/(?!api\/|files\/).*/, (req, res) => {
  const f = path.join(dist, 'index.html');
  fs.existsSync(f) ? res.sendFile(f) : res.status(503).send('Interfaz sin compilar: ejecuta npm run build');
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'Error interno' });
});

export function start(port = config.port) {
  startKokoro().then(i => console.log(`Kokoro listo (${i.voices.join(', ')}, ${i.threads} hilos, ${i.load_ms} ms)`)).catch(e => console.warn('Kokoro:', e.message));
  const n = P.recoverAll();
  if (n) console.log(`Reanudando ${n} proyecto(s) pendientes`);
  return new Promise(r => { const s = app.listen(port, config.host, () => { console.log(`VisionFlow AI en http://localhost:${s.address().port}`); r(s); }); });
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) start();
