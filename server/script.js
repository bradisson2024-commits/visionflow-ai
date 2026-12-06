import { chat, llmParallel } from './providers/llm.js';

/** Palabras por segundo medidas con Kokoro en español a velocidad 1.0 (22 palabras en 7,6 s). */
export const WORDS_PER_SECOND = 2.8;
const PARTS = ['gancho', 'introduccion', 'desarrollo', 'cierre'];

export function planScenes(durationSec, sceneSeconds) {
  const n = Math.max(3, Math.min(150, Math.round(durationSec / sceneSeconds)));
  return { n, wordsPerScene: Math.max(6, Math.round(sceneSeconds * WORDS_PER_SECOND)) };
}

const SYSTEM = `Eres un guionista experto en vídeos virales narrados para YouTube en español.
Escribes guiones originales, con datos correctos, ritmo ágil y frases cortas fáciles de narrar.
Para cada escena escribes un prompt de imagen EN INGLÉS que muestra EXACTAMENTE lo que dice su narración:
los mismos sujetos, la misma acción, el mismo lugar y la misma época. Nunca imágenes genéricas.
Los prompts de imagen no contienen texto, letras, logotipos ni marcas de agua.
Respondes solo con JSON válido.`;

function sceneRules(style, wordsPerScene) {
  return `Reglas de cada escena:
- "part": una de ${PARTS.join(', ')} (la primera escena es el gancho; las últimas, el cierre con llamada a la acción breve).
- "narration": ${Math.round(wordsPerScene * 0.8)}-${Math.round(wordsPerScene * 1.15)} palabras en español, continúa la escena anterior con una transición natural.
- "visual": descripción breve en español de lo que se ve.
- "image_prompt": en inglés, 25-45 palabras, concreto: sujeto principal, acción, lugar, época, encuadre (wide shot, close-up...), iluminación. ${style.character ? 'Cuando el protagonista aparezca escribe exactamente "the main character" (su aspecto ya está definido aparte; no lo describas de nuevo).' : 'No hay personaje recurrente.'}
- No repitas el mismo encuadre dos escenas seguidas.`;
}

async function writeScenes({ topic, niche, style, wordsPerScene, title, beats, from, count, character, attempt = 0 }) {
  const list = beats.map((b, i) => `${i + 1}. ${b}`).join('\n');
  const res = await chat([
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Vídeo: "${title}" (tema: ${topic}; nicho: ${niche || 'general'}; estilo ${style.name}).
${character ? `Protagonista: ${character}\n` : ''}Estructura completa:
${list}

Escribe SOLO las escenas ${from + 1} a ${from + count}${attempt ? ' (intento ' + (attempt + 1) + ')' : ''}. ${sceneRules(style, wordsPerScene)}
Devuelve JSON: {"scenes": [{"part": "...", "narration": "...", "visual": "...", "image_prompt": "..."}]} con exactamente ${count} escenas.` },
  ], { json: true, temperature: 0.75 });
  return res.scenes || res.escenas || Object.values(res).find(Array.isArray) || [];
}

const clean = (list, offset = 0) => (list || []).filter(s => s && s.narration && s.image_prompt).map((s, i) => ({
  part: i + offset === 0 ? 'gancho' : PARTS.includes(s.part) && !(s.part === 'gancho' && offset > 0) ? s.part : 'desarrollo',
  narration: String(s.narration).trim(), visual: String(s.visual || '').trim(), image_prompt: String(s.image_prompt).trim(),
}));
const CHUNK = 8;

/**
 * Genera un guion completo.
 *  - Hasta 8 escenas: una sola llamada.
 *  - Más escenas: la primera llamada devuelve título, estructura completa (beats) y las 8 primeras escenas;
 *    el resto se escribe en bloques de 8. Cada bloque se entrega con onChunk() EN CUANTO llega, para que voz,
 *    imágenes y montaje de esas escenas empiecen mientras se escribe el resto.
 *    Con Gemini o Pollinations con clave los bloques se piden en paralelo; con Pollinations anónimo (1 respuesta/45 s) en serie.
 *  (Los modelos gratuitos cortan respuestas largas a ~1.300 tokens: por eso los bloques.)
 */
export async function generateScript({ topic, niche, style, durationSec, sceneSeconds, brief, onChunk }) {
  const { n, wordsPerScene } = planScenes(durationSec, sceneSeconds);
  const wantChar = style.character && style.id !== 'stickman';
  const finalChar = c => (style.character ? (style.id === 'stickman' ? style.defaultCharacter : (c || style.defaultCharacter)) : null);
  const head = `Tema: "${topic}". Nicho: ${niche || 'general'}. Estilo visual: ${style.name}.
${brief ? `Estrategia a seguir (de un análisis previo; crea contenido ORIGINAL, no copies): ${brief}\n` : ''}Guion de ${n} escenas (~${Math.round(durationSec)} s narrados) con: gancho inicial potente, introducción, desarrollo con escenas organizadas y transiciones narrativas, y cierre.
${wantChar ? 'Define también "character": descripción visual fija EN INGLÉS del protagonista (edad, cara, pelo, ropa con colores, accesorios), adecuada al tema.\n' : ''}${sceneRules(style, wordsPerScene)}`;

  if (n <= CHUNK) {
    const res = await chat([{ role: 'system', content: SYSTEM }, { role: 'user', content: `${head}
Devuelve JSON: {"title": "...",${wantChar ? ' "character": "...",' : ''} "scenes": [ ...exactamente ${n} escenas... ]}` }], { json: true, temperature: 0.8 });
    const scenes = clean(res.scenes);
    if (scenes.length < 2) throw new Error('La IA devolvió un guion incompleto; vuelve a intentarlo');
    const out = { title: res.title || topic, character: finalChar(res.character), scenes };
    await onChunk?.(0, scenes, out);
    return out;
  }

  // Primera llamada: título + estructura + primeras escenas (o solo estructura si el vídeo es muy largo)
  const inline = n <= 40;
  const first = await chat([{ role: 'system', content: SYSTEM }, { role: 'user', content: `${head}
Primero crea "beats": exactamente ${n} resúmenes de máximo 10 palabras, uno por escena, en orden (gancho, introducción, desarrollo, cierre).
${inline ? `Después escribe SOLO las escenas 1 a ${CHUNK} completas.` : 'No escribas escenas todavía.'}
Devuelve JSON: {"title": "...",${wantChar ? ' "character": "...",' : ''} "beats": ["..."]${inline ? ', "scenes": [ ...exactamente ' + CHUNK + ' escenas... ]' : ''}}` }], { json: true, temperature: 0.8 });
  const title = first.title || topic;
  const character = finalChar(first.character);
  const beats = (first.beats || []).slice(0, n);
  while (beats.length < n) beats.push('continuación del desarrollo');
  const meta = { title, character };
  const all = new Array(n);
  let firstScenes = inline ? clean(first.scenes).slice(0, CHUNK) : [];
  if (firstScenes.length) { firstScenes.forEach((s, i) => { all[i] = s; }); await onChunk?.(0, firstScenes, meta); }

  const chunks = [];
  for (let i = firstScenes.length; i < n; i += CHUNK) chunks.push([i, Math.min(CHUNK, n - i)]);
  let delivered = firstScenes.length;
  const ready = new Map();
  const flush = async () => { // entrega en orden aunque los bloques lleguen desordenados
    while (ready.has(delivered)) { const { list, count } = ready.get(delivered); ready.delete(delivered); const at = delivered; delivered += count; if (list.length) await onChunk?.(at, list, meta); }
  };
  const write = async ([from, count]) => {
    let list = [];
    for (let attempt = 0; attempt < 3 && list.length < Math.ceil(count * 0.75); attempt++) {
      const got = clean(await writeScenes({ topic, niche, style, wordsPerScene, title, beats, from, count, character: wantChar ? character : null, attempt }), from).slice(0, count);
      if (got.length > list.length) list = got;
    }
    list.forEach((s, i) => { all[from + i] = s; });
    ready.set(from, { list, count });
    await flush();
  };
  if (llmParallel()) await Promise.all(chunks.map(write));
  else for (const c of chunks) await write(c);
  const scenes = all.filter(Boolean);
  if (scenes.length < 2) throw new Error('La IA devolvió un guion incompleto; vuelve a intentarlo');
  return { title, character, scenes };
}

export async function suggestTopics({ niche, keywords }) {
  const r = await chat([
    { role: 'system', content: 'Eres estratega de contenido para YouTube en español. Respondes solo JSON.' },
    { role: 'user', content: `Propón 8 temas de vídeo con alto potencial viral para el nicho "${niche}"${keywords ? ` (palabras clave: ${keywords})` : ''}. JSON: {"topics": ["...", ...]}` },
  ], { json: true, temperature: 1 });
  return (r.topics || []).slice(0, 8);
}

/** Reescribe el prompt de imagen de UNA escena a partir de su narración editada. */
export async function promptForNarration({ narration, style, character }) {
  const r = await chat([
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Narración de la escena: "${narration}". Estilo: ${style.name}. ${style.character ? 'Si aparece el protagonista escribe "the main character".' : ''}
Devuelve JSON {"visual": "descripción breve en español", "image_prompt": "prompt en inglés de 25-45 palabras que muestre exactamente lo narrado"}` },
  ], { json: true, temperature: 0.6 });
  return { visual: r.visual || '', image_prompt: r.image_prompt || narration };
}
