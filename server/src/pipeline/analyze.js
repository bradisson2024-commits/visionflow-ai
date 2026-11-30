// Pasos 1–3: analizar el guion, dividirlo en escenas y construir el storyboard.
//
// Para que la narración de cada escena sea EXACTAMENTE el texto del guion (y la voz
// quede sincronizada con las imágenes), el guion se divide localmente en frases
// numeradas y el modelo de lenguaje solo decide cómo agruparlas en escenas
// (rango de frases) y qué se ve en cada una. Así nunca se reescribe ni se pierde texto.
import { llm } from '../providers/llm.js';
import { getSettings } from '../settings.js';

const LANG_NAMES = { es: 'español', en: 'English', pt: 'português', fr: 'français', it: 'italiano', de: 'Deutsch' };

export function countWords(text) {
  return (text.trim().match(/\S+/g) || []).length;
}

/** Divide el guion en frases conservando el texto original. */
export function splitSentences(script) {
  const paragraphs = script.replace(/\r/g, '').split(/\n\s*\n+/).map(p => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  const out = [];
  for (const para of paragraphs) {
    const parts = para.match(/[^.!?…]+(?:[.!?…]+["»”')\]]*|$)/g) || [para];
    for (let s of parts) {
      s = s.trim();
      if (!s) continue;
      // Frases muy largas se cortan en pausas naturales para no crear escenas eternas.
      if (countWords(s) > 45) {
        const chunks = s.split(/(?<=[,;:])\s+/);
        let cur = '';
        for (const c of chunks) {
          if (cur && countWords(cur + ' ' + c) > 35) { out.push(cur); cur = c; } else cur = cur ? cur + ' ' + c : c;
        }
        if (cur) out.push(cur);
      } else out.push(s);
    }
  }
  // Une fragmentos diminutos (p. ej. "Sí.") con la frase anterior.
  const merged = [];
  for (const s of out) {
    if (merged.length && countWords(s) < 3) merged[merged.length - 1] += ' ' + s;
    else merged.push(s);
  }
  return merged;
}

const SCENE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'characters', 'scenes'],
  properties: {
    summary: { type: 'string' },
    characters: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['key', 'name', 'description', 'role'],
        properties: {
          key: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          role: { type: 'string', enum: ['principal', 'secundario'] },
        },
      },
    },
    scenes: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['start', 'end', 'visual_description', 'characters', 'action', 'location', 'emotion', 'shot', 'camera', 'lighting'],
        properties: {
          start: { type: 'integer' },
          end: { type: 'integer' },
          visual_description: { type: 'string' },
          characters: { type: 'array', items: { type: 'string' } },
          action: { type: 'string' },
          location: { type: 'string' },
          emotion: { type: 'string' },
          shot: { type: 'string', enum: ['plano general', 'plano medio', 'primer plano', 'plano detalle', 'plano sobre el hombro', 'contrapicado', 'picado', 'plano cenital', 'plano aéreo'] },
          camera: { type: 'string', enum: ['zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'pan_up', 'pan_down', 'static'] },
          lighting: { type: 'string' },
        },
      },
    },
  },
};

/**
 * Analiza el guion completo. Los guiones largos se procesan por bloques de frases
 * (imprescindible para modelos locales pequeños y para los límites por minuto de las
 * cuotas gratuitas); los personajes detectados en un bloque se pasan a los siguientes
 * para que conserven la misma ficha visual.
 */
export async function analyzeScript({ title, script, sentences: given, style, savedCharacters = [], language = 'es', signal, onProgress, onCast }) {
  const sentences = given?.length ? given : splitSentences(script);
  if (!sentences.length) throw new Error('El guion está vacío.');
  const provider = getSettings().llm_provider;
  // Bloques pequeños = respuestas cortas y rápidas. En la nube se procesan varios a la vez;
  // un modelo local (Ollama) no gana nada en paralelo.
  const size = 24;
  const parallel = provider === 'ollama' ? 1 : provider === 'groq' ? 2 : 4;
  if (sentences.length <= size) {
    onProgress?.(0, 1);
    const r = await analyzeChunk({ title, sentences, style, savedCharacters, language, signal });
    onProgress?.(1, 1);
    return r;
  }
  const chunks = [];
  for (let i = 0; i < sentences.length; i += size) chunks.push({ i, sentences: sentences.slice(i, i + size) });
  const total = chunks.length + 1;
  let done = 0;
  onProgress?.(done, total);

  // 1) Reparto: una llamada corta identifica a todos los personajes del guion completo,
  //    para que todos los bloques usen la MISMA ficha visual (consistencia).
  const cast = await castPass({ title, script, savedCharacters, language, signal });
  onProgress?.(++done, total);
  // El reparto se conoce antes que las escenas: el motor puede empezar ya las imágenes de referencia de los personajes.
  await onCast?.(cast);

  // 2) Escenas: los bloques se analizan en paralelo con ese reparto.
  const results = new Array(chunks.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, chunks.length) }, async () => {
    while (next < chunks.length) {
      const c = next++;
      const prev = c ? chunks[c - 1].sentences.slice(-2).join(' ') : '';
      results[c] = await analyzeChunk({
        title: `${title || ''}${c ? ` (parte ${c + 1} de ${chunks.length}; viene de: «${prev.slice(-400)}»)` : ''}`,
        sentences: chunks[c].sentences, style, savedCharacters: cast, language, signal,
      });
      onProgress?.(++done, total);
    }
  }));

  const byKey = new Map(cast.map(c => [c.key, c]));
  const scenes = [];
  for (const r of results) {
    for (const c of r.characters) if (!byKey.has(c.key)) byKey.set(c.key, c);
    const base = chunks[results.indexOf(r)].i;
    for (const sc of r.scenes) scenes.push({ ...sc, idx: scenes.length, from: sc.from + base, to: sc.to + base });
  }
  const savedKeys = new Set(savedCharacters.map(x => x.key));
  return {
    summary: results.map(r => r.summary).filter(Boolean)[0] || '',
    characters: [...byKey.values()].map(x => ({ ...x, saved: savedKeys.has(x.key) })),
    scenes,
  };
}

const CAST_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['characters'],
  properties: {
    characters: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['key', 'name', 'description', 'role'],
        properties: { key: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, role: { type: 'string', enum: ['principal', 'secundario'] } },
      },
    },
  },
};

async function castPass({ title, script, savedCharacters, language, signal }) {
  const known = savedCharacters.length ? savedCharacters.map(c => `- key "${c.key}": ${c.name} — ${c.description}`).join('\n') : '(ninguno)';
  const r = await llm({
    system: `Identificas los personajes recurrentes de un guion para un video ilustrado. Para cada uno: "key" corta en minúsculas, "name", "role" y "description" EN INGLÉS como ficha visual fija (género, edad aproximada, complexión, peinado/color de pelo, ropa con colores concretos, accesorios). Incluye solo personajes que aparecen visualmente (no conceptos ni marcas). Si hay personajes ya creados, conserva exactamente sus keys. Máximo 8 personajes. Idioma de "name": ${LANG_NAMES[language] || language}.`,
    user: `Título: ${title || '(sin título)'}\nPersonajes ya creados:\n${known}\n\nGuion:\n${script.slice(0, 40000)}`,
    schema: CAST_SCHEMA, signal, maxTokens: 4000,
  });
  const out = new Map(savedCharacters.map(c => [c.key, c]));
  for (const c of r.characters || []) {
    const key = String(c.key || c.name || '').toLowerCase().trim();
    if (key && !out.has(key)) out.set(key, { key, name: c.name || key, description: c.description || '', role: c.role === 'secundario' ? 'secundario' : 'principal' });
  }
  return [...out.values()];
}

async function analyzeChunk({ title, sentences, style, savedCharacters = [], language = 'es', signal }) {
  const numbered = sentences.map((s, i) => `[${i + 1}] ${s}`).join('\n');
  const known = savedCharacters.length
    ? savedCharacters.map(c => `- key "${c.key}": ${c.name} — ${c.description}`).join('\n')
    : '(ninguno)';

  const system = `Eres el director de storyboard de una herramienta que convierte guiones en videos narrados para YouTube.
Recibes el guion dividido en frases numeradas. Tu trabajo:
1. Entender el tema y la secuencia de acontecimientos.
2. Agrupar las frases en escenas consecutivas: cada escena es un rango [start, end] de frases (1-indexado, inclusivo). Los rangos deben cubrir TODAS las frases, en orden, sin huecos ni solapes: la primera escena empieza en 1, cada escena empieza en end+1 de la anterior y la última termina en la última frase.
3. Una escena cambia cuando cambia lo que se debe VER (acción, lugar, momento, idea). Ritmo de video narrado: normalmente 1–2 frases por escena (unos 5–12 segundos de voz); nunca más de 3 frases.
4. Para cada escena describe en "visual_description" lo que se ve, de forma concreta: sujeto, acción, lugar con sus objetos, momento del día, clima y expresión. Debe representar literalmente lo que dice la narración en ese momento: si habla de alguien caminando por una calle, se ve a esa persona caminando por esa calle; si habla de una habitación, se ve esa habitación; si es triste, la expresión y la atmósfera lo reflejan. (Los prompts de imagen se escriben en una etapa posterior.)
5. No describas el estilo artístico (se añade aparte) y no pidas texto, letreros legibles ni subtítulos dentro de la imagen.
6. Cada escena debe ser visualmente distinta de las demás: varía encuadres (plano general, medio, primer plano, detalle, contrapicado…), ángulos y composiciones; no repitas la misma imagen cambiando solo el fondo.
7. Personajes: identifica a cada personaje recurrente y dale una "key" corta en minúsculas (p. ej. "protagonista", "madre"). Su "description" (EN INGLÉS) es la ficha visual fija que se usará en TODAS sus escenas: género, edad aproximada, complexión, peinado/color de pelo, ropa con colores concretos, accesorios distintivos. Si hay personajes ya creados por el usuario, usa exactamente sus keys y no los dupliques. En cada escena lista en "characters" las keys de los personajes que aparecen.
8. "camera" es el movimiento de cámara sutil para el montaje (zoom_in para tensión o acercamiento emocional, zoom_out para revelar, pan para recorrer un lugar, static para momentos de calma).
9. Los campos descriptivos (visual_description, action, location, emotion, lighting, summary) en ${LANG_NAMES[language] || language}.`;

  const user = `Título del video: ${title || '(sin título)'}
Estilo visual elegido: ${style.name} — ${style.description || ''}

Personajes ya creados por el usuario:
${known}

Guion (${sentences.length} frases):
${numbered}`;

  const result = await llm({ system, user, schema: SCENE_SCHEMA, signal });
  return normalize(result, sentences, savedCharacters);
}

/** Valida y repara la cobertura de frases; garantiza que la narración sea el guion completo. */
function normalize(result, sentences, savedCharacters) {
  const n = sentences.length;
  const raw = (result.scenes || [])
    .map(s => ({ ...s, start: Math.max(1, Math.min(n, Number(s.start) || 1)), end: Math.max(1, Math.min(n, Number(s.end) || 1)) }))
    .filter(s => s.end >= s.start)
    .sort((a, b) => a.start - b.start);
  const scenes = [];
  let next = 1;
  for (const s of raw) {
    if (s.end < next) continue; // solapada por completo con la anterior
    s.start = next; // un hueco se incorpora a esta escena; un solape se recorta
    scenes.push(s);
    next = s.end + 1;
  }
  if (!scenes.length) throw new Error('El análisis no devolvió escenas.');
  if (next <= n) scenes[scenes.length - 1].end = n;

  const keys = new Map();
  for (const c of savedCharacters) keys.set(c.key, { ...c, saved: true });
  for (const c of result.characters || []) {
    const key = String(c.key || c.name || '').toLowerCase().trim();
    if (!key || keys.has(key)) continue;
    keys.set(key, { key, name: c.name || key, description: c.description || '', role: c.role === 'secundario' ? 'secundario' : 'principal', saved: false });
  }
  return {
    summary: result.summary || '',
    characters: [...keys.values()],
    scenes: scenes.map((s, i) => ({
      idx: i,
      narration: sentences.slice(s.start - 1, s.end).join(' '),
      visual_description: s.visual_description,
      characters: (s.characters || []).map(k => String(k).toLowerCase().trim()).filter(k => keys.has(k)),
      action: s.action,
      location: s.location,
      emotion: s.emotion,
      shot: s.shot,
      camera: s.camera,
      lighting: s.lighting,
      image_prompt: null,
      from: s.start - 1, to: s.end - 1, // índices de frase (0-indexados) que cubre la escena
    })),
  };
}

export async function writeScript({ title, idea, minutes = 3, tone = '', language = 'es', signal }) {
  const words = Math.round(minutes * 150);
  const system = `Eres guionista de videos narrados para YouTube. Escribes solo el texto que leerá el narrador: sin títulos, sin indicaciones de cámara, sin marcas de tiempo, sin listas, sin corchetes. Frases claras y visuales, ritmo de narración, gancho inicial fuerte y cierre memorable. Idioma: ${LANG_NAMES[language] || language}.`;
  const user = `Título: ${title || '(libre)'}
${idea ? `Idea / indicaciones: ${idea}\n` : ''}${tone ? `Tono: ${tone}\n` : ''}Extensión objetivo: unas ${words} palabras (~${minutes} min de narración).
Escribe el guion completo.`;
  return llm({ system, user, signal, maxTokens: 32000 });
}

export function estimateSeconds(text, speed = 1) {
  return Math.max(2, (countWords(text) / 150) * 60 / (Number(speed) || 1));
}

/** Prompt final de imagen de una escena: estilo fijo + escena + fichas de personaje + encuadre. */
export function buildScenePrompt({ styleText, scene, characters, aspect }) {
  const cast = characters.length
    ? 'Characters in this scene (keep their appearance EXACTLY as described and as in the reference images): ' +
      characters.map(c => `${c.name}: ${c.description}`).join(' | ') + '.'
    : 'No recurring characters in this shot.';
  return [
    styleText,
    `SCENE: ${scene.image_prompt}`,
    cast,
    scene.shot && `Framing: ${scene.shot}.`,
    scene.emotion && `Mood/emotion: ${scene.emotion}.`,
    scene.lighting && `Lighting: ${scene.lighting}.`,
    `Aspect ratio ${aspect}, cinematic composition, single coherent image. No text, no letters, no captions, no watermarks, no speech bubbles.`,
  ].filter(Boolean).join('\n');
}

/** Mejora un guion existente (claridad, ritmo, gancho) sin cambiar su contenido esencial. */
export async function improveScript({ script, instructions = '', language = 'es', signal }) {
  const system = `Eres editor de guiones narrados para YouTube. Mejoras el texto que leerá el narrador: gancho inicial más fuerte, frases claras y visuales, buen ritmo, transiciones naturales y cierre memorable. Conserva los hechos, la historia y los personajes; no inventes datos. Devuelve SOLO el guion mejorado, sin títulos, comentarios, marcas ni corchetes. Idioma: ${LANG_NAMES[language] || language}.`;
  return llm({ system, user: `${instructions ? `Indicaciones: ${instructions}\n\n` : ''}Guion:\n${script}`, signal, maxTokens: 32000 });
}

/** Propone títulos para YouTube a partir del guion o la idea. */
export async function suggestTitles({ title = '', script = '', language = 'es', signal }) {
  const schema = { type: 'object', additionalProperties: false, required: ['titles'], properties: { titles: { type: 'array', items: { type: 'string' } } } };
  const system = `Eres experto en títulos de YouTube. Propón 6 títulos atractivos y honestos (sin clickbait engañoso), de menos de 70 caracteres, en ${LANG_NAMES[language] || language}.`;
  const r = await llm({ system, user: `Título provisional: ${title || '(ninguno)'}\n\nGuion o idea:\n${script.slice(0, 6000)}`, schema, signal, maxTokens: 4000 });
  return (r.titles || []).map(t => String(t).trim()).filter(Boolean).slice(0, 8);
}

const SHOT_EN = {
  'plano general': 'wide shot', 'plano medio': 'medium shot', 'primer plano': 'close-up shot', 'plano detalle': 'extreme close-up detail shot',
  'plano sobre el hombro': 'over-the-shoulder shot', contrapicado: 'low angle shot', picado: 'high angle shot', 'plano cenital': "top-down bird's-eye shot", 'plano aéreo': 'aerial establishing shot',
};

/**
 * Prompt compacto para modelos de difusión locales (ComfyUI / Stable Diffusion):
 * estilo + escena + fichas de personaje + encuadre + iluminación, separados por comas.
 */
export function buildCompactPrompt({ style, scene, characters }) {
  // La escena va PRIMERO: los modelos de difusión dan más peso al principio del texto,
  // así la imagen representa lo que dice la narración; el estilo va después.
  return [
    `${SHOT_EN[scene.shot] || scene.shot || 'cinematic shot'} of ${scene.image_prompt}`,
    ...characters.map(c => `${c.name}: ${c.description}`),
    style.compact || style.prompt,
    'cinematic composition, cinematic lighting, detailed illustrated background, consistent character design',
  ].filter(Boolean).join(', ');
}

export function seedFrom(text) {
  let h = 2166136261;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 2147483647;
}


// ---------- Etapa «Generar prompts con IA» ----------
const PROMPTS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['prompts'],
  properties: { prompts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'image_prompt'], properties: { n: { type: 'integer' }, image_prompt: { type: 'string' } } } } },
};

/**
 * Escribe un prompt visual distinto para cada escena, a partir de su fragmento exacto de
 * narración y de su ficha (lugar, acción, emoción, encuadre, iluminación, personajes).
 * scenes: [{ idx, narration, visual_description, action, location, emotion, shot, lighting, characters }]
 * Devuelve Map idx → image_prompt.
 */
export async function generatePrompts({ scenes, style, cast = [], language = 'es', signal, onProgress, onChunk }) {
  const provider = getSettings().llm_provider;
  const parallel = provider === 'ollama' ? 1 : provider === 'groq' ? 2 : 4;
  // Bloques equilibrados: todas las llamadas salen a la vez (una sola «ola») y cada bloque se entrega en cuanto
  // llega (onChunk), para que sus imágenes empiecen sin esperar a los demás. Entre 4 y 12 escenas por bloque.
  const size = Math.max(4, Math.min(12, Math.ceil(scenes.length / parallel)));
  const chunks = [];
  for (let i = 0; i < scenes.length; i += size) chunks.push(scenes.slice(i, i + size));
  const castText = cast.length ? cast.map(c => `- ${c.key} (${c.name}): ${c.description}`).join('\n') : '(sin personajes recurrentes)';
  const system = `Eres director de arte de videos narrados ilustrados. Para cada escena escribes "image_prompt" EN INGLÉS: un prompt visual rico y concreto para generar UNA imagen que muestre exactamente lo que dice su narración.
Cada prompt debe incluir: el personaje (por su nombre, con su ropa/rasgos de la ficha) y QUÉ está haciendo; el lugar con objetos concretos (p. ej. un dormitorio con cama deshecha, mesita, reloj, lámpara encendida, ventana con lluvia; una calle con edificios, farolas, coches); la emoción visible en la cara y el cuerpo; la composición y el encuadre indicado (plano general, medio, primer plano, picado, contrapicado…); la iluminación (hora del día, fuente de luz, sombras, profundidad).
Varía los encuadres y ángulos entre escenas consecutivas. Nunca pongas al personaje sobre un fondo vacío: siempre un entorno detallado que cuente la historia. No describas el estilo artístico (se añade aparte). Nada de texto, letras ni carteles legibles. 60–110 palabras por prompt.
Estilo elegido (solo como contexto): ${style.name}.
Personajes:
${castText}`;
  const out = new Map();
  let next = 0, done = 0;
  onProgress?.(0, chunks.length);
  await Promise.all(Array.from({ length: Math.min(parallel, chunks.length) }, async () => {
    while (next < chunks.length) {
      const c = chunks[next++];
      const user = '[[PROMPTS]]\n' + c.map(s => `#${s.idx} | narración: «${s.narration}» | qué se ve: ${s.visual_description || ''} | lugar: ${s.location || ''} | acción: ${s.action || ''} | emoción: ${s.emotion || ''} | encuadre: ${s.shot || ''} | luz: ${s.lighting || ''} | personajes: ${(s.characters || []).join(', ') || 'ninguno'}`).join('\n');
      const r = await llm({ system, user, schema: PROMPTS_SCHEMA, signal, maxTokens: 16000 });
      for (const p of r.prompts || []) if (Number.isInteger(p.n) && p.image_prompt) out.set(p.n, String(p.image_prompt).trim());
      // Si el modelo olvidó alguna escena, se usa su descripción visual para no dejarla vacía.
      for (const s of c) if (!out.has(s.idx)) out.set(s.idx, `${s.visual_description || s.narration}`);
      await onChunk?.(new Map(c.map(s => [s.idx, out.get(s.idx)])));
      onProgress?.(++done, chunks.length);
    }
  }));
  return out;
}
