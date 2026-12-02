// Tareas de IA de texto: guion, estilos, personajes, planificación de escenas, metadatos.
import { complete, completeJson } from './providers/llm.js';
import { cfg } from './config.js';

export const LANGS = { es: 'español', en: 'inglés', pt: 'portugués', fr: 'francés', it: 'italiano', de: 'alemán' };

const WRITER = `Eres un guionista profesional de vídeos narrados para YouTube (documental, divulgación y storytelling).
Escribes SOLO el texto que leerá el narrador: sin títulos, sin acotaciones, sin marcas de escena, sin viñetas, sin emojis, sin "[música]".
Usas frases claras y con ritmo oral, ejemplos concretos, imágenes mentales potentes y transiciones naturales.
Respetas estrictamente las instrucciones del usuario sobre enfoque, tono, inclusiones y exclusiones.`;

const countWords = t => (t.match(/\S+/g) || []).length;

/** Escribe un guion narrado completo adaptado a la duración. Para vídeos largos: esquema + secciones. */
export async function writeScript({ idea, language = 'es', minutes = 10 }, onProgress = () => {}) {
  const lang = LANGS[language] || language;
  const targetWords = Math.round(minutes * cfg.wordsPerMinute);
  if (targetWords <= 1700) {
    onProgress(0.15, 'Analizando el tema');
    const text = await complete({
      system: WRITER, maxTokens: Math.ceil(targetWords * 2.6) + 800,
      prompt: `Escribe en ${lang} un guion narrado completo de aproximadamente ${targetWords} palabras (≈ ${minutes} minutos de locución).

IDEA / INSTRUCCIONES DEL USUARIO:
"""${idea}"""

Estructura: gancho potente en las primeras frases, desarrollo con ejemplos y detalles concretos, y un cierre memorable.
Es una narración real y desarrollada, no un resumen. Devuelve únicamente el texto narrado, en párrafos.`,
    });
    onProgress(1, 'Guion escrito');
    return clean(text);
  }

  onProgress(0.05, 'Analizando el tema y creando la estructura');
  const sections = Math.max(3, Math.round(targetWords / 900));
  const outline = await completeJson({
    system: WRITER, maxTokens: 4000,
    prompt: `Diseña la estructura de un vídeo narrado en ${lang} de ${minutes} minutos (≈ ${targetWords} palabras) sobre:
"""${idea}"""
Devuelve JSON: {"titulo": string, "secciones": [{"titulo": string, "objetivo": string, "puntos": [string], "palabras": number}]}
Exactamente ${sections} secciones. La suma de "palabras" ≈ ${targetWords}. La primera abre con un gancho y la última cierra con fuerza.`,
  });
  const parts = [];
  for (let i = 0; i < outline.secciones.length; i++) {
    const s = outline.secciones[i];
    onProgress(0.1 + 0.9 * (i / outline.secciones.length), `Escribiendo la parte ${i + 1} de ${outline.secciones.length}: ${s.titulo}`);
    const prev = parts.join('\n\n').slice(-2500);
    const text = await complete({
      system: WRITER, maxTokens: Math.ceil((s.palabras || 900) * 2.6) + 600,
      prompt: `Guion en ${lang} sobre: """${idea}"""
Estructura completa: ${outline.secciones.map((x, j) => `${j + 1}. ${x.titulo}`).join(' | ')}

Escribe AHORA solo la parte ${i + 1}: "${s.titulo}" — objetivo: ${s.objetivo}. Puntos: ${(s.puntos || []).join('; ')}.
Longitud: ≈ ${s.palabras || 900} palabras.
${prev ? `Continúa de forma natural tras este final de la parte anterior (no lo repitas):\n"""…${prev}"""` : 'Es el comienzo del vídeo: arranca con un gancho.'}
${i === outline.secciones.length - 1 ? 'Es la última parte: cierra el vídeo con una conclusión memorable.' : 'No cierres el vídeo todavía ni te despidas.'}
Devuelve solo el texto narrado.`,
    });
    parts.push(clean(text));
  }
  onProgress(1, 'Guion escrito');
  return parts.join('\n\n');
}

/** Reescribe un texto existente (p. ej. transcripción de YouTube) como guion original. */
export async function rewriteScript({ source, language = 'es', minutes, extra = '' }) {
  const lang = LANGS[language] || language;
  const words = minutes ? Math.round(minutes * cfg.wordsPerMinute) : countWords(source);
  return clean(await complete({
    system: WRITER, maxTokens: Math.min(32000, Math.ceil(words * 2.6) + 800),
    prompt: `A partir del siguiente material de referencia, escribe en ${lang} un guion narrado ORIGINAL (no copies frases literales), de ≈ ${words} palabras, conservando los datos y la información importante.
${extra ? `Instrucciones adicionales: ${extra}\n` : ''}
MATERIAL:
"""${source.slice(0, 60000)}"""
Devuelve solo el texto narrado.`,
  }));
}

function clean(t) {
  return String(t).replace(/^\s*(#+|\*\*|título:).*$/gim, '').replace(/\*\*/g, '').replace(/\[[^\]]{0,40}\]/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Crea un estilo visual consistente a partir de una descripción. */
export async function designStyle(description) {
  return completeJson({
    maxTokens: 1200,
    prompt: `Convierte esta descripción de estilo visual en una configuración reutilizable para generar TODAS las imágenes de un vídeo de forma coherente.
Descripción: """${description}"""
Devuelve JSON: {"name": "nombre corto en español (máx 3 palabras)", "prompt": "style prompt in English, 25-45 words: medium, technique, line, color palette, lighting, texture, mood", "sample": "short English description of a representative sample scene"}`,
  });
}

/** Dos propuestas de personaje a partir del guion y el estilo. */
export async function proposeCharacters({ script, styleName, title }) {
  const data = await completeJson({
    maxTokens: 2000,
    prompt: `Lee el guion y propone DOS opciones distintas de personaje protagonista recurrente (narrador/guía visual) para un vídeo con estilo "${styleName}".
Título: ${title || '—'}
GUION:
"""${script.slice(0, 12000)}"""
Devuelve JSON: {"options":[{"name": "nombre en español", "sheet": "English character sheet, 40-70 words: age, gender, body type, face, hair, skin, outfit with colors, accessories, distinctive features"}, {...}]}`,
  });
  return data.options.slice(0, 2);
}

export async function modifyCharacterSheet(sheet, instruction) {
  const d = await completeJson({
    maxTokens: 800,
    prompt: `Character sheet actual: """${sheet}"""
El usuario pide este cambio: """${instruction}"""
Reescribe el character sheet en inglés (40-70 palabras) aplicando SOLO el cambio y conservando todo lo demás (identidad, rasgos, proporciones).
Devuelve JSON: {"sheet": "..."}`,
  });
  return d.sheet;
}

export async function describeCharacterImage(file) {
  const d = await completeJson({
    maxTokens: 800, images: [file],
    prompt: `Describe al personaje principal de esta imagen como un character sheet en inglés (40-70 palabras) para reproducir su identidad en otras ilustraciones: edad aparente, género, complexión, cara, pelo, piel, ropa con colores, accesorios y rasgos distintivos.
Devuelve JSON: {"sheet": "...", "name": "un nombre sugerido en español"}`,
  });
  return d;
}

/** Biblia visual del vídeo: ambientación, época y paleta comunes. */
export async function visualBible({ script, style }) {
  return completeJson({
    maxTokens: 1500, fast: true,
    prompt: `Lee este guion y define la "biblia visual" del vídeo para que todas las ilustraciones sean coherentes. Estilo: ${style.prompt}
GUION:
"""${script.slice(0, 30000)}"""
Devuelve JSON (en inglés): {"setting": "lugar y época", "palette": "colores dominantes", "recurring": ["elementos visuales recurrentes"], "tone": "atmósfera general"}`,
  });
}

/** Planifica visualmente un lote de escenas en orden, con continuidad. */
export async function planScenes({ batch, bible, style, character, prevScene, prevText, nextText, title }) {
  const data = await completeJson({
    maxTokens: 400 + batch.length * 380, fast: true,
    prompt: `Eres director de arte de un vídeo narrado ("${title || ''}"). Cada escena es UNA ilustración que se muestra mientras se narra su texto.
Estilo: ${style.prompt}
Biblia visual: ${JSON.stringify(bible)}
${character ? `Personaje recurrente: ${character.name} — ${character.sheet}. Inclúyelo solo cuando tenga sentido narrativo.` : 'No hay personaje recurrente: no inventes un protagonista fijo.'}
${prevScene ? `Escena anterior (#${prevScene.n}): ${prevScene.description}` : prevText ? `(Justo antes se narra: "${prevText.slice(-200)}")` : 'Esta es la primera escena del vídeo.'}

Para CADA escena, representa EXACTAMENTE lo que se narra en su texto (no adelantes ni repitas ideas de otras escenas, no repitas la misma composición dos veces seguidas).
ESCENAS:
${batch.map(s => `#${s.n} (${s.duration.toFixed(1)} s): "${s.text}"`).join('\n')}
${nextText ? `(Después viene: "${nextText.slice(0, 200)}")` : ''}

Devuelve JSON: {"scenes":[{"n": number, "description": "English, 1-2 sentences of what we see", "elements": ["key objects"], "character": true|false, "action": "what the character/subjects do", "background": "environment", "composition": "shot type and framing", "lighting": "lighting and ambience", "mood": "emotion", "continuity": "link with previous/next scene"}]}`,
  });
  return data.scenes;
}

export async function publishMetadata({ script, title, language = 'es' }) {
  return completeJson({
    maxTokens: 1500,
    prompt: `Genera los metadatos para publicar este vídeo en YouTube, en ${LANGS[language] || language}.
Título de trabajo: ${title || '—'}
GUION: """${script.slice(0, 15000)}"""
Devuelve JSON: {"title": "máx 90 caracteres, atractivo y honesto", "description": "3-5 párrafos con resumen y llamada a la acción", "tags": ["10-15 etiquetas"]}`,
  });
}
