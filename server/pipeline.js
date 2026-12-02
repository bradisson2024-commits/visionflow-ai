import fs from 'node:fs';
import path from 'node:path';
import { projects, projectDir, mediaUrl, mediaPath, characters as savedCharacters } from './store.js';
import { getStyle } from './styles.js';
import { providers } from './config.js';
import { probeDuration } from './ffmpeg.js';
import { transcribe } from './providers/stt.js';
import { generateImage } from './providers/image.js';
import { estimateWords, splitScenes, composePrompt } from './scenes.js';
import { visualBible, planScenes, proposeCharacters, describeCharacterImage } from './ai.js';
import { assemble, makeThumb, RES } from './montage.js';
import { characterImagePrompt } from './characters.js';

export const STAGES = [
  { key: 'prep', label: 'Preparación', weight: 2 },
  { key: 'narration', label: 'Narración', weight: 3 },
  { key: 'transcript', label: 'Transcripción', weight: 7 },
  { key: 'scenes', label: 'Escenas', weight: 12 },
  { key: 'character', label: 'Personaje', weight: 5 },
  { key: 'prompts', label: 'Prompts', weight: 3 },
  { key: 'images', label: 'Imágenes', weight: 46 },
  { key: 'montage', label: 'Montaje', weight: 22 },
];

const running = new Set();
const lastSave = new Map();

function persist(p, force) {
  const now = Date.now();
  if (force || now - (lastSave.get(p.id) || 0) > 700) { projects.save(p); lastSave.set(p.id, now); }
}

function recompute(p) {
  const j = p.job;
  const total = STAGES.reduce((a, s) => a + s.weight, 0);
  const sum = j.stages.reduce((a, st, i) => a + STAGES[i].weight * (st.status === 'done' ? 1 : st.progress || 0), 0);
  j.progress = Math.min(100, Math.floor(100 * sum / total));
}

function setStage(p, key, patch, force) {
  const st = p.job.stages.find(s => s.key === key);
  Object.assign(st, patch);
  if (patch.status === 'running') { p.job.current = key; st.startedAt ??= Date.now(); }
  if (patch.status === 'done') { st.progress = 1; st.finishedAt = Date.now(); }
  if (patch.detail) p.job.message = patch.detail;
  recompute(p);
  persist(p, force);
}

export function newJob() {
  return { status: 'running', progress: 0, current: 'prep', message: 'Preparando', startedAt: Date.now(), elapsedBefore: 0,
    stages: STAGES.map(s => ({ key: s.key, label: s.label, status: 'pending', progress: 0, detail: '' })) };
}

export function isRunning(pid) { return running.has(pid); }

/** Ejecuta (o reanuda) la producción completa. */
export async function runPipeline(pid) {
  if (running.has(pid)) return;
  running.add(pid);
  const p = projects.get(pid);
  const dir = projectDir(pid);
  try {
    p.job.status = 'running'; p.job.error = null;
    if (p.job.pausedAt) { p.job.elapsedBefore += p.job.pausedAt - p.job.startedAt; p.job.startedAt = Date.now(); p.job.pausedAt = null; }
    persist(p, true);
    for (const stage of STAGES) {
      const st = p.job.stages.find(s => s.key === stage.key);
      if (st.status === 'done') continue;
      setStage(p, stage.key, { status: 'running', progress: 0 }, true);
      const stop = await STAGE_FN[stage.key](p, dir, (progress, detail) => setStage(p, stage.key, { progress, ...(detail ? { detail } : {}) }));
      if (stop === 'review') {
        p.job.status = 'review'; p.job.pausedAt = Date.now(); p.job.message = 'Revisa las imágenes antes de montar';
        persist(p, true); return;
      }
      setStage(p, stage.key, { status: 'done' }, true);
    }
    p.job.status = 'done'; p.job.finishedAt = Date.now(); p.job.message = 'Tu vídeo está listo';
    p.job.progress = 100;
    persist(p, true);
  } catch (e) {
    console.error(`[pipeline ${pid}]`, e);
    const st = p.job.stages.find(s => s.status === 'running');
    if (st) { st.status = 'error'; st.detail = e.message.slice(0, 300); }
    p.job.status = 'error'; p.job.error = e.message.slice(0, 600); p.job.pausedAt = Date.now();
    persist(p, true);
  } finally { running.delete(pid); }
}

const STAGE_FN = {
  async prep(p, dir, prog) {
    prog(0.2, 'Organizando los elementos del proyecto');
    if (!p.script?.trim()) throw new Error('El proyecto no tiene guion');
    if (!p.audio?.url) throw new Error('El proyecto no tiene narración. Genera la voz en el paso 1.');
    if (!providers().image) throw new Error('No hay motor de imágenes configurado (GEMINI_API_KEY, OPENAI_API_KEY o FAL_KEY).');
    if (!providers().llm) throw new Error('No hay modelo de texto configurado (GEMINI_API_KEY, ANTHROPIC_API_KEY u OPENAI_API_KEY).');
    for (const d of ['scenes', 'render']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    const style = getStyle(p.styleId);
    p.render = { styleId: style.id, styleName: style.name, stylePrompt: style.prompt, spi: p.secondsPerImage, aspect: p.format, resolution: '1080p' };
    prog(1, 'Proyecto preparado');
  },

  async narration(p, dir, prog) {
    prog(0.3, 'Verificando el audio de la voz');
    const file = mediaPath(p.audio.url);
    if (!fs.existsSync(file)) throw new Error('No se encuentra el archivo de narración');
    p.audio.duration = await probeDuration(file);
    if (p.audio.duration < 1) throw new Error('La narración es demasiado corta');
    prog(1, `Narración verificada · ${fmt(p.audio.duration)}`);
  },

  async transcript(p, dir, prog) {
    const file = mediaPath(p.audio.url);
    const wordsFile = path.join(dir, 'words.json');
    let words, source;
    if (p.audio.transcriptFile && fs.existsSync(p.audio.transcriptFile)) {
      words = JSON.parse(fs.readFileSync(p.audio.transcriptFile, 'utf8')); source = 'transcripción del audio';
    } else if (providers().stt) {
      prog(0.2, 'Transcribiendo la narración con marcas de tiempo');
      try {
        const t = await transcribe(file, p.language);
        words = t.words; source = 'transcripción';
      } catch (e) {
        if (!p.audio.chunks?.length) throw e;
        console.log('[transcripción] no disponible, se estiman los tiempos:', e.message.slice(0, 160));
      }
    }
    if (!words?.length) {
      if (!p.audio.chunks?.length) throw new Error('No hay transcripción disponible para sincronizar el audio');
      words = estimateWords(p.audio.chunks); source = 'estimado por fragmento de voz';
    }
    fs.writeFileSync(wordsFile, JSON.stringify(words));
    p.timing = { source, words: words.length };
    prog(1, `${words.length} palabras sincronizadas (${source})`);
  },

  async scenes(p, dir, prog) {
    const words = JSON.parse(fs.readFileSync(path.join(dir, 'words.json'), 'utf8'));
    const style = getStyle(p.styleId);
    const base = splitScenes(words, p.audio.duration, p.secondsPerImage);
    prog(0.05, `${base.length} escenas · creando la biblia visual`);
    p.bible = await visualBible({ script: p.script, style });
    const character = p.character?.mode !== 'none' && p.character?.sheet ? p.character : null;
    const planned = [];
    const B = 10;
    for (let i = 0; i < base.length; i += B) {
      const batch = base.slice(i, i + B);
      prog(0.1 + 0.9 * i / base.length, `Describiendo cada escena · ${i} de ${base.length}`);
      const plan = await planScenes({ batch, bible: p.bible, style, character, prevScene: planned[planned.length - 1], nextText: base[i + B]?.text, title: p.title });
      for (const s of batch) {
        const v = plan.find(x => Number(x.n) === s.n) || plan[s.n - 1 - i] || {};
        planned.push({ ...s, description: v.description || s.text, elements: v.elements || [], character: !!v.character && !!character,
          action: v.action || '', background: v.background || '', composition: v.composition || '', lighting: v.lighting || '',
          mood: v.mood || '', continuity: v.continuity || '', status: 'pending' });
      }
    }
    p.scenes = planned;
    prog(1, `${planned.length} escenas descritas`);
  },

  async character(p, dir, prog) {
    const c = p.character;
    if (!c || c.mode === 'none') { prog(1, 'Sin personaje recurrente'); return; }
    const style = getStyle(p.styleId);
    if (!c.ref || !fs.existsSync(mediaPath(c.ref))) {
      // Automático sin muestra elegida: se crea ahora a partir del guion.
      prog(0.2, 'Creando el personaje a partir del guion');
      const [opt] = await proposeCharacters({ script: p.script, styleName: style.name, title: p.title });
      const f = path.join(dir, 'character', 'auto.png');
      await generateImage({ prompt: characterImagePrompt(style, opt.sheet), aspect: '1:1', out: f });
      Object.assign(c, { name: c.name || opt.name, sheet: opt.sheet, ref: mediaUrl(f) });
    } else if (!c.sheet) {
      prog(0.4, 'Analizando la imagen de referencia');
      const d = await describeCharacterImage(mediaPath(c.ref));
      c.sheet = d.sheet; c.name ||= d.name;
    }
    if (c.save && !c.savedId) {
      const saved = savedCharacters.add({ name: c.name, sheet: c.sheet, ref: c.ref, styleId: style.id, styleName: style.name });
      c.savedId = saved.id;
    }
    const n = p.scenes.filter(s => s.character).length;
    prog(1, `${c.name}: referencia aplicada a ${n} escenas`);
  },

  async prompts(p, dir, prog) {
    const style = getStyle(p.styleId);
    const character = p.character?.mode !== 'none' && p.character?.sheet ? p.character : null;
    p.scenes.forEach((s, i) => {
      if (!s.promptEdited) s.prompt = composePrompt({ scene: s, style, character, bible: p.bible, prev: p.scenes[i - 1], next: p.scenes[i + 1], aspect: p.format });
      if (i % 10 === 0) prog(i / p.scenes.length, `Prompt ${i + 1} de ${p.scenes.length}`);
    });
    prog(1, `${p.scenes.length} prompts visuales listos`);
  },

  async images(p, dir, prog) {
    const total = p.scenes.length;
    const count = () => p.scenes.filter(s => s.status === 'done' && s.image).length;
    const queue = p.scenes.filter(s => !(s.status === 'done' && s.image && fs.existsSync(mediaPath(s.image))));
    prog(count() / total, `Generando imágenes · ${count()} de ${total} imágenes`);
    const workers = Array.from({ length: Math.min(cfgConcurrency(), queue.length) }, async () => {
      while (queue.length) {
        const s = queue.shift();
        try { await generateSceneImage(p, s); }
        catch (e) { s.status = 'error'; s.error = e.message.slice(0, 300); persist(p, true); }
        prog(count() / total, `Generando imágenes · ${count()} de ${total} imágenes`);
      }
    });
    await Promise.all(workers);
    const failed = p.scenes.filter(s => s.status !== 'done');
    if (failed.length) throw new Error(`${failed.length} imágenes no se pudieron generar (escenas ${failed.map(s => s.n).slice(0, 10).join(', ')}). Último error: ${failed[0].error || ''}`);
    if (p.reviewImages && !p.job.reviewApproved) return 'review';
  },

  async montage(p, dir, prog) {
    prog(0.01, 'Montando el vídeo');
    const out = path.join(dir, 'render', 'video.mp4');
    const res = await assemble({
      scenes: p.scenes.map(s => ({ start: s.start, end: s.end, image: mediaPath(s.image) })),
      narration: mediaPath(p.audio.url),
      music: p.music?.url ? { file: mediaPath(p.music.url), volume: p.music.volume } : null,
      aspect: p.format, workDir: path.join(dir, 'render', 'tmp'), out,
      onProgress: (f, d) => prog(f, d),
    });
    p.output = { url: mediaUrl(out, Date.now()), duration: res.duration, width: res.width, height: res.height, size: fs.statSync(out).size, createdAt: Date.now() };
  },
};

function cfgConcurrency() { return Number(process.env.IMAGE_CONCURRENCY || 3) || 3; }

/** Genera (o regenera) la imagen de una escena. */
export async function generateSceneImage(p, s) {
  const dir = projectDir(p.id);
  s.status = 'running'; s.error = null; persist(p, true);
  const out = path.join(dir, 'scenes', `scene-${String(s.n).padStart(3, '0')}.png`);
  const refs = s.character && p.character?.ref ? [mediaPath(p.character.ref)] : [];
  let err;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await generateImage({ prompt: s.prompt, aspect: p.format, refs, out }); err = null; break; }
    catch (e) { err = e; if (e.status && e.status < 500 && e.status !== 429) break; }
  }
  if (err) throw err;
  const thumb = out.replace(/\.png$/, '.jpg');
  await makeThumb(out, thumb, p.format === '9:16' ? 240 : 384);
  const v = Date.now();
  s.image = mediaUrl(out, v); s.thumb = mediaUrl(thumb, v); s.status = 'done';
  persist(p, true);
}

export function estimateResolution(format) { const [w, h] = RES[format] || RES['16:9']; return `${w}×${h}`; }

const fmt = s => `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
