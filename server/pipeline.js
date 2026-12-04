import fs from 'node:fs';
import path from 'node:path';
import { projects, projectDir, mediaUrl, mediaPath, characters as savedCharacters } from './store.js';
import { getStyle } from './styles.js';
import { providers } from './config.js';
import { probeDuration } from './ffmpeg.js';
import { transcribe } from './providers/stt.js';
import { generateImage } from './providers/image.js';
import { estimateWords, splitScenes, composePrompt, quickPrompt } from './scenes.js';
import { visualBible, planScenes, proposeCharacters, describeCharacterImage } from './ai.js';
import { assemble, makeThumb, renderSceneClip, RES } from './montage.js';
import { imageLimiter } from './providers/image.js';
import { textLimiter } from './providers/llm.js';
import { mapPool, AdaptiveLimiter } from './queue.js';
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
  else projects.notify(p); // la interfaz recibe el cambio al instante aunque el disco se escriba después
}

// Trabajo en memoria por proyecto: biblia visual adelantada y clips que se montan en segundo plano.
const live = new Map();
const liveOf = pid => { if (!live.has(pid)) live.set(pid, { clips: new Set() }); return live.get(pid); };
const PRODUCTION = new Set(['scenes', 'character', 'prompts', 'images']);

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
    p.job.metrics ??= {};
    for (const stage of STAGES) {
      const st = p.job.stages.find(s => s.key === stage.key);
      if (st.status === 'done') continue;
      if (PRODUCTION.has(stage.key)) {
        // Escenas, personaje, prompts e imágenes se ejecutan solapados: las imágenes empiezan
        // en cuanto hay escenas descritas, sin esperar a que termine el resto.
        const stop = await production(p, dir);
        if (stop === 'review') {
          p.job.status = 'review'; p.job.pausedAt = Date.now();
          p.job.message = p.imageSource === 'flow' ? 'Crea las imágenes en Google Flow' : 'Revisa las imágenes antes de montar';
          if (p.imageSource === 'flow') flowProgress(p);
          persist(p, true); return;
        }
        continue;
      }
      setStage(p, stage.key, { status: 'running', progress: 0 }, true);
      const t0 = Date.now();
      const stop = await STAGE_FN[stage.key](p, dir, (progress, detail) => setStage(p, stage.key, { progress, ...(detail ? { detail } : {}) }));
      p.job.metrics[`${stage.key}Ms`] = Date.now() - t0;
      if (stop === 'review') {
        p.job.status = 'review'; p.job.pausedAt = Date.now(); p.job.message = 'Revisa las imágenes antes de montar';
        persist(p, true); return;
      }
      setStage(p, stage.key, { status: 'done' }, true);
    }
    p.job.status = 'done'; p.job.finishedAt = Date.now(); p.job.message = 'Tu vídeo está listo';
    p.job.progress = 100;
    p.job.metrics.totalMs = (p.job.elapsedBefore || 0) + Date.now() - p.job.startedAt;
    logMetrics(p);
    persist(p, true);
  } catch (e) {
    console.error(`[pipeline ${pid}]`, e);
    const runningStages = p.job.stages.filter(s => s.status === 'running');
    runningStages.forEach((st, i) => { st.status = 'error'; if (i === 0 || !st.detail) st.detail = e.message.slice(0, 300); });
    for (const sc of p.scenes || []) if (sc.status === 'running') sc.status = 'pending';
    p.job.status = 'error'; p.job.error = e.message.slice(0, 600); p.job.pausedAt = Date.now();
    persist(p, true);
  } finally { running.delete(pid); }
}

const STAGE_FN = {
  async prep(p, dir, prog) {
    prog(0.2, 'Organizando los elementos del proyecto');
    if (!p.script?.trim()) throw new Error('El proyecto no tiene guion');
    if (!p.audio?.url) throw new Error('El proyecto no tiene narración. Genera la voz en el paso 1.');
    if (!providers().image && p.imageSource !== 'flow') throw new Error('No hay motor de imágenes configurado (GEMINI_API_KEY, OPENAI_API_KEY o FAL_KEY).');
    if (!providers().llm) throw new Error('No hay modelo de texto configurado (GEMINI_API_KEY, ANTHROPIC_API_KEY u OPENAI_API_KEY).');
    for (const d of ['scenes', 'render']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    const style = getStyle(p.styleId);
    p.render = { styleId: style.id, styleName: style.name, stylePrompt: style.prompt, spi: p.secondsPerImage, aspect: p.format, resolution: '1080p' };
    // La biblia visual solo necesita el guion: se pide ya, en paralelo con la narración y la transcripción.
    if (!p.bible) {
      const t0 = Date.now();
      liveOf(p.id).bible = visualBible({ script: p.script, style }).then(b => { p.job.metrics.bibleMs = Date.now() - t0; return b; }, e => ({ error: e }));
    }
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

  async montage(p, dir, prog) {
    prog(0.01, 'Montando el vídeo');
    const bg = liveOf(p.id).clips;
    if (bg.size) {
      const n0 = bg.size, all = [...bg];
      let fin = 0;
      prog(0.02, `Terminando ${n0} clips adelantados`);
      await Promise.allSettled(all.map(j => j.finally(() => { fin++; prog(0.02 + 0.6 * fin / n0, `Clips adelantados · ${fin} de ${n0}`); })));
    }
    const out = path.join(dir, 'render', 'video.mp4');
    const res = await assemble({
      scenes: p.scenes.map(s => ({ start: s.start, end: s.end, image: mediaPath(s.image) })),
      narration: mediaPath(p.audio.url),
      music: p.music?.url ? { file: mediaPath(p.music.url), volume: p.music.volume } : null,
      aspect: p.format, workDir: path.join(dir, 'render', 'tmp'), out,
      onProgress: (f, d) => prog(f, d), concurrency: montageConcurrency(),
    });
    p.job.metrics.clipsReused = res.reusedClips;
    p.output = { url: mediaUrl(out, Date.now()), duration: res.duration, width: res.width, height: res.height, size: fs.statSync(out).size, createdAt: Date.now() };
  },
};

const montageConcurrency = () => Number(process.env.MONTAGE_CONCURRENCY) || 2;
// Clips adelantados en segundo plano: como máximo MONTAGE_CONCURRENCY ffmpeg a la vez para no saturar la CPU.
let clipLimiter;
const clipSlot = fn => (clipLimiter ??= new AdaptiveLimiter({ name: 'montaje', max: montageConcurrency() })).run(fn, { attempts: 1 });

/** Personaje: listo antes de las escenas que lo usan (las demás no esperan). */
async function prepareCharacter(p, dir, prog) {
  const c = p.character;
  if (!c || c.mode === 'none') { prog(1, 'Sin personaje recurrente'); return null; }
  const style = getStyle(p.styleId);
  const hasRef = c.ref && fs.existsSync(mediaPath(c.ref));
  if (!hasRef && p.imageSource === 'flow') {
    // Con Google Flow no se genera la imagen aquí: basta la ficha escrita, que va dentro de cada prompt.
    if (!c.sheet) {
      prog(0.2, 'Creando el personaje a partir del guion');
      const [opt] = await proposeCharacters({ script: p.script, styleName: style.name, title: p.title });
      Object.assign(c, { name: c.name || opt.name, sheet: opt.sheet });
    }
    prog(1, `${c.name}: ficha lista`);
    return c;
  }
  if (!hasRef) {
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
  prog(1, `${c.name}: referencia lista`);
  return c;
}

/**
 * Producción solapada:
 *  1. División del guion en escenas (local, instantánea) → la cuadrícula muestra todas las casillas.
 *  2. Descripción de escenas por lotes EN PARALELO (el primero, pequeño, para empezar antes).
 *  3. Cada lote descrito genera sus prompts y entra en la cola de imágenes al momento.
 *  4. Las imágenes se generan con varias solicitudes simultáneas (cola adaptativa por proveedor)
 *     y cada una aparece en su casilla nada más guardarse; su clip de vídeo se adelanta en segundo plano.
 */
async function production(p, dir) {
  const M = p.job.metrics;
  const style = getStyle(p.styleId);
  const stage = key => p.job.stages.find(s => s.key === key);
  const mark = (key, patch, force) => setStage(p, key, patch, force);
  for (const k of PRODUCTION) if (stage(k).status !== 'done') stage(k).status = 'pending';

  // 1 · División
  let t0 = Date.now();
  mark('scenes', { status: 'running', progress: 0, detail: 'Dividiendo el guion en escenas' }, true);
  if (!p.scenes?.length) {
    const words = JSON.parse(fs.readFileSync(path.join(dir, 'words.json'), 'utf8'));
    p.scenes = splitScenes(words, p.audio.duration, p.secondsPerImage).map(s => ({ ...s, planned: false, status: 'pending' }));
  }
  for (const s of p.scenes) {
    if (s.description && s.planned === undefined) s.planned = true; // proyectos anteriores
    if (s.status === 'running') s.status = 'pending';
  }
  const scenes = p.scenes, total = scenes.length;
  M.splitMs = Date.now() - t0; M.scenes = total;
  persist(p, true);

  const counts = () => {
    const c = { planned: 0, prompts: 0, running: 0, done: 0, errors: 0 };
    for (const s of scenes) { if (s.planned) c.planned++; if (s.prompt) c.prompts++; if (s.status === 'running') c.running++; else if (s.status === 'done') c.done++; else if (s.status === 'error') c.errors++; }
    c.pending = total - c.done - c.running - c.errors;
    return c;
  };
  const refresh = () => {
    const c = p.job.counts = counts();
    if (stage('scenes').status !== 'done') mark('scenes', { progress: c.planned / total, detail: `Describiendo cada escena · ${c.planned} de ${total}` });
    if (stage('prompts').status === 'running') mark('prompts', { progress: c.prompts / total, detail: `${c.prompts} de ${total} prompts` });
    if (stage('images').status === 'running') mark('images', { progress: c.done / total, detail: `${c.done} de ${total} imágenes · ${c.running} en proceso${c.errors ? ` · ${c.errors} con error` : ''}` });
    p.job.current = c.running || c.done ? 'images' : 'scenes';
    p.job.message = stage('images').status === 'running' && (c.running || c.done)
      ? `Generando imágenes · ${c.done} de ${total} imágenes` : `Describiendo cada escena · ${c.planned} de ${total}`;
    persist(p);
  };

  let fatal = null;
  const fail = e => { fatal ??= e; wake(); };
  const quickFlow = p.flowPrompts !== 'ai'; // prompts al instante (Flow o automático)

  // Personaje (en paralelo; solo las escenas con personaje lo esperan)
  const charStage = stage('character');
  let character = p.character?.mode !== 'none' && p.character?.sheet && charStage.status === 'done' ? p.character : null;
  let charReady;
  if (charStage.status === 'done') charReady = Promise.resolve(p.character?.mode !== 'none' ? p.character : null);
  else {
    mark('character', { status: 'running', progress: 0 });
    t0 = Date.now();
    charReady = prepareCharacter(p, dir, (f, d) => mark('character', { progress: f, ...(d ? { detail: d } : {}) }))
      .then(c => { M.characterMs = Date.now() - t0; mark('character', { status: 'done' }, true); return c; });
    charReady.catch(fail);
  }
  // Para planificar basta con la ficha (si ya existe); la imagen de referencia solo hace falta al generar.
  if (!character && p.character?.mode !== 'none' && !p.character?.sheet) character = await charReady.catch(() => null);
  if (!character && p.character?.mode !== 'none' && p.character?.sheet) character = p.character;

  // Biblia visual (pedida durante la preparación)
  if (!p.bible) {
    const b = await (liveOf(p.id).bible || (async () => { const t = Date.now(); const r = await visualBible({ script: p.script, style }); M.bibleMs = Date.now() - t; return r; })());
    if (b?.error && !quickFlow) throw b.error;
    p.bible = b?.error ? null : b;
  }
  liveOf(p.id).bible = null;

  // Google Flow «al instante»: un prompt por escena con su narración, el estilo, el mundo y el personaje,
  // sin una llamada a la IA por cada lote de escenas. Tarda segundos en vez de minutos.
  if (quickFlow) {
    t0 = Date.now();
    const ch = await charReady.catch(e => { throw e; });
    for (const s of scenes) {
      if (s.planned && s.prompt) continue;
      Object.assign(s, { description: s.text, elements: [], character: !!ch, planned: true });
      if (!s.promptEdited) s.prompt = quickPrompt({ scene: s, style, character: ch, bible: p.bible, aspect: p.format });
    }
    M.planMs = Date.now() - t0; M.planBatches = 0;
    mark('scenes', { status: 'done', detail: `${total} escenas` }, true);
    if (p.imageSource === 'flow') {
      if (stage('character').status !== 'done') mark('character', { status: 'done' }, true);
      mark('prompts', { status: 'done', detail: `${total} prompts listos para Google Flow` }, true);
      mark('images', { status: 'running' });
      return 'review';
    }
    mark('prompts', { status: 'done', detail: `${total} prompts visuales listos` }, true);
  }

  // Cola de imágenes ordenada por número de escena
  const ready = [];
  let planningDone = false, waiter = null;
  const wake = () => { const w = waiter; waiter = null; w?.(); };
  const enqueue = s => { if (!(s.status === 'done' && s.image && fs.existsSync(mediaPath(s.image)))) { ready.push(s); ready.sort((a, b) => a.n - b.n); wake(); } };

  const promptFor = (s, i) => {
    if (!s.promptEdited) s.prompt = composePrompt({ scene: s, style, character, bible: p.bible, prev: scenes[i - 1]?.planned ? scenes[i - 1] : undefined, next: scenes[i + 1], aspect: p.format });
  };

  // 2-3 · Descripción en paralelo + prompts + encolado
  mark('prompts', { status: stage('prompts').status === 'done' ? 'done' : 'running', progress: 0 });
  mark('images', { status: 'running', progress: 0 });
  const todo = [];
  for (let i = 0; i < total;) {
    if (scenes[i].planned) { i++; continue; }
    const size = todo.length === 0 && i === 0 ? 4 : 8;
    const batch = [];
    while (i < total && !scenes[i].planned && batch.length < size) batch.push(scenes[i++]);
    todo.push(batch);
  }
  scenes.forEach((s, i) => { if (s.planned) { if (!s.prompt) promptFor(s, i); enqueue(s); } });
  refresh();

  t0 = Date.now();
  M.planBatches = todo.length; M.planBatchMs = [];
  const planning = mapPool(todo, textLimiter.max, async batch => {
    if (fatal) return;
    const first = batch[0].n - 1, last = batch[batch.length - 1].n - 1;
    const prev = scenes[first - 1];
    const tb = Date.now();
    const plan = await planScenes({ batch, bible: p.bible, style, character, title: p.title,
      prevScene: prev?.planned ? prev : undefined, prevText: prev?.text, nextText: scenes[last + 1]?.text });
    M.planBatchMs.push(Date.now() - tb);
    batch.forEach((s, j) => {
      const v = plan.find(x => Number(x.n) === s.n) || plan[j] || {};
      Object.assign(s, { description: v.description || s.text, elements: v.elements || [], character: !!v.character && !!character,
        action: v.action || '', background: v.background || '', composition: v.composition || '', lighting: v.lighting || '',
        mood: v.mood || '', continuity: v.continuity || '', planned: true });
    });
    for (let k = first; k <= last; k++) promptFor(scenes[k], k);
    // La escena siguiente ya planificada mejora su continuidad con la descripción real de esta.
    if (scenes[last + 1]?.planned && !scenes[last + 1].promptEdited && !['running', 'done'].includes(scenes[last + 1].status)) promptFor(scenes[last + 1], last + 1);
    if (!M.firstPlannedMs) M.firstPlannedMs = Date.now() - p.job.startedAt;
    batch.forEach(enqueue);
    refresh();
  }).then(() => {
    planningDone = true; M.planMs = Date.now() - t0;
    mark('scenes', { status: 'done', detail: `${total} escenas descritas` }, true);
    mark('prompts', { status: 'done', detail: `${total} prompts visuales listos` }, true);
    wake();
  }, fail);

  // 4 · Imágenes en paralelo (el límite real de solicitudes simultáneas lo pone la cola del proveedor)
  const flow = p.imageSource === 'flow';
  const limiter = imageLimiter();
  const tImg = Date.now();
  // Con Google Flow las imágenes las crea el usuario fuera: aquí solo se preparan escenas y prompts.
  const workers = flow ? [] : Array.from({ length: limiter.max }, async () => {
    for (;;) {
      if (fatal) return;
      const s = ready.shift();
      if (!s) {
        if (planningDone) return;
        await new Promise(r => { const prev = waiter; waiter = () => { prev?.(); r(); }; });
        continue;
      }
      try {
        if (s.character) await charReady;
        await generateSceneImage(p, s, { quiet: true });
        if (!M.firstImageMs) M.firstImageMs = Date.now() - p.job.startedAt;
        // Montaje adelantado: el clip de esta escena se renderiza ya, mientras siguen las imágenes.
        prerenderClip(p, s);
      } catch (e) {
        s.status = 'error'; s.error = e.message.slice(0, 300);
        if (e.quotaZero || e.status === 401 || e.status === 403) fail(e);
      }
      refresh();
    }
  });
  await Promise.all([...workers, planning, charReady.catch(() => {})]);
  M.imagesMs = Date.now() - tImg;
  M.imageConcurrency = limiter.snapshot();
  M.textConcurrency = textLimiter.snapshot();
  refresh();
  if (fatal) throw fatal;

  if (flow) {
    if (stage('character').status !== 'done') mark('character', { status: 'done' }, true);
    mark('images', { status: 'running' });
    return 'review';
  }
  const failed = scenes.filter(s => s.status !== 'done');
  if (failed.length) throw new Error(`${failed.length} imágenes no se pudieron generar (escenas ${failed.map(s => s.n).slice(0, 10).join(', ')}). Último error: ${failed[0].error || ''}`);
  if (stage('character').status !== 'done') mark('character', { status: 'done' }, true);
  mark('images', { status: 'done', detail: `${total} imágenes listas` }, true);
  if (p.reviewImages && !p.job.reviewApproved) return 'review';
}

function logMetrics(p) {
  const m = p.job.metrics || {}, s = v => v == null ? '—' : `${(v / 1000).toFixed(1)} s`;
  console.log(`[métricas ${p.id}] escenas ${m.scenes} · división ${s(m.splitMs)} · biblia ${s(m.bibleMs)} · descripción ${s(m.planMs)} (${m.planBatches} lotes) · ` +
    `1.ª imagen a los ${s(m.firstImageMs)} · imágenes ${s(m.imagesMs)} (máx. ${m.imageConcurrency?.peak} simultáneas, ${m.imageConcurrency?.rateLimited} avisos 429, media ${s(m.imageConcurrency?.avgMs)}) · ` +
    `montaje ${s(m.montageMs)} (${m.clipsReused ?? 0} clips adelantados) · total ${s(m.totalMs)}`);
}

/** Montaje adelantado: el clip de esta escena se renderiza ya en segundo plano. */
const clipChains = new Map();
export function prerenderClip(p, s) {
  const image = s.image && mediaPath(s.image);
  if (!image) return;
  const bg = liveOf(p.id).clips, key = `${p.id}:${s.n}`;
  // Si la escena cambia de imagen mientras su clip anterior se renderiza, el nuevo espera (mismo archivo de salida).
  const prev = clipChains.get(key) || Promise.resolve();
  const job = prev.then(() => clipSlot(() => renderSceneClip({ scenes: p.scenes, i: s.n - 1, total: p.audio.duration, aspect: p.format, image, workDir: path.join(projectDir(p.id), 'render', 'tmp') })))
    .catch(e => console.log(`[montaje adelantado] escena ${s.n}:`, e.message)).finally(() => { bg.delete(job); if (clipChains.get(key) === job) clipChains.delete(key); });
  clipChains.set(key, job);
  bg.add(job);
}

/** Progreso de la etapa de imágenes mientras se esperan las imágenes de Google Flow. */
export function flowProgress(p) {
  const st = p.job?.stages.find(s => s.key === 'images');
  if (!st || st.status === 'done') return;
  const total = p.scenes.length, done = p.scenes.filter(s => s.status === 'done' && s.image).length;
  Object.assign(st, { status: 'running', progress: total ? done / total : 0, detail: `Esperando imágenes de Google Flow · ${done} de ${total}` });
  p.job.current = 'images';
  p.job.counts = { ...(p.job.counts || {}), done, pending: total - done, running: 0, errors: 0 };
  recompute(p);
}

/** Genera (o regenera) la imagen de una escena. */
export async function generateSceneImage(p, s, { quiet } = {}) {
  const dir = projectDir(p.id);
  s.status = 'running'; s.error = null; persist(p, !quiet);
  const out = path.join(dir, 'scenes', `scene-${String(s.n).padStart(3, '0')}.png`);
  const refs = s.character && p.character?.ref ? [mediaPath(p.character.ref)] : [];
  // Reintentos, esperas por límite de uso y concurrencia: los gestiona la cola del proveedor (generateImage).
  await generateImage({ prompt: s.prompt, aspect: p.format, refs, out });
  const thumb = out.replace(/\.png$/, '.jpg');
  await makeThumb(out, thumb, p.format === '9:16' ? 240 : 384);
  const v = Date.now();
  s.image = mediaUrl(out, v); s.thumb = mediaUrl(thumb, v); s.status = 'done';
  persist(p, true);
}

export function estimateResolution(format) { const [w, h] = RES[format] || RES['16:9']; return `${w}×${h}`; }

const fmt = s => `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
