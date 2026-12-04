// División temporal de la narración en escenas, alineada a palabras y frases.

/** Estima tiempos por palabra cuando no hay transcripción, usando la duración real de cada fragmento de voz. */
export function estimateWords(chunks) {
  const words = [];
  for (const c of chunks) {
    const toks = c.text.match(/\S+/g) || [];
    const weights = toks.map(w => w.length + 1 + (/[.!?…]$/.test(w) ? 6 : /[,;:]$/.test(w) ? 3 : 0));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let t = c.start;
    toks.forEach((w, i) => { const d = c.duration * weights[i] / total; words.push({ text: w, start: t, end: t + d }); t += d; });
  }
  return words;
}

export const sceneCount = (duration, spi) => Math.max(1, Math.round(duration / spi));

/**
 * Divide en N escenas (N = duración / segundos por imagen) cortando en pausas entre palabras,
 * con preferencia por finales de frase cerca del objetivo.
 */
export function splitScenes(words, duration, spi) {
  const n = sceneCount(duration, spi);
  if (!words.length) return Array.from({ length: n }, (_, i) => ({ n: i + 1, start: i * duration / n, end: (i + 1) * duration / n, text: '' }));
  const step = duration / n;
  const cuts = [0];
  let wi = 0;
  for (let k = 1; k < n; k++) {
    const target = k * step;
    const lo = cuts[cuts.length - 1] + step * 0.45, hi = target + step * 0.45;
    let best = null, bestScore = Infinity;
    for (let i = wi; i < words.length - 1; i++) {
      const t = words[i].end;
      if (t < lo) continue;
      if (t > hi) break;
      const sentence = /[.!?…]["»”]?$/.test(words[i].text) ? 0.35 : /[,;:]$/.test(words[i].text) ? 0.7 : 1;
      const score = Math.abs(t - target) * sentence;
      if (score < bestScore) { bestScore = score; best = i; }
    }
    if (best === null) { // sin palabras en la ventana (silencio): cortar en el objetivo
      cuts.push(target);
      continue;
    }
    const gapEnd = words[best + 1]?.start ?? words[best].end;
    cuts.push((words[best].end + gapEnd) / 2);
    wi = best + 1;
  }
  cuts.push(duration);
  const scenes = [];
  for (let i = 0; i < n; i++) {
    const start = cuts[i], end = cuts[i + 1];
    const text = words.filter(w => (w.start + w.end) / 2 >= start && (w.start + w.end) / 2 < end).map(w => w.text).join(' ');
    scenes.push({ n: i + 1, start, end, duration: end - start, text });
  }
  // Escenas sin texto (silencios): heredan contexto de la anterior.
  scenes.forEach((s, i) => { if (!s.text) s.text = scenes[i - 1]?.text ? `(continuación) ${scenes[i - 1].text.slice(-120)}` : '(introducción)'; });
  return scenes;
}

/** Prompt final de imagen para una escena. */
export function composePrompt({ scene, style, character, bible, prev, next, aspect }) {
  const parts = [
    `${style.prompt}.`,
    `Scene: ${scene.description}`,
    scene.action && `Action: ${scene.action}.`,
    scene.background && `Background/setting: ${scene.background}.`,
    scene.elements?.length && `Key elements: ${scene.elements.join(', ')}.`,
    scene.composition && `Composition: ${scene.composition}, ${aspect === '9:16' ? 'vertical 9:16 framing' : 'horizontal 16:9 framing'}.`,
    (scene.lighting || scene.mood) && `Lighting and atmosphere: ${[scene.lighting, scene.mood].filter(Boolean).join(', ')}.`,
    bible && `World: ${bible.setting}; palette: ${bible.palette}; tone: ${bible.tone}.`,
    character && scene.character && `Main character (${character.name}), must keep the exact same identity as the reference: ${character.sheet}.`,
    scene.continuity && `Continuity: ${scene.continuity}.`,
    prev && `Previous shot showed: ${prev.description}. Do not repeat the same composition.`,
    'Consistent art style across the whole series. No text, no letters, no captions, no watermark, no logos.',
  ];
  return parts.filter(Boolean).join(' ');
}

/** Prompt inmediato (sin IA) para Google Flow: la narración de la escena con el estilo, el mundo y el personaje. */
export function quickPrompt({ scene, style, character, bible, aspect }) {
  return [
    `${style.prompt}.`,
    `Illustrate this exact moment of the story, as narrated: "${scene.text.replace(/\s+/g, ' ').trim()}"`,
    `${aspect === '9:16' ? 'Vertical 9:16' : 'Horizontal 16:9'} framing, one clear cinematic shot.`,
    bible && `World: ${bible.setting}; palette: ${bible.palette}; tone: ${bible.tone}.`,
    character && `Whenever the main character appears, keep exactly the same identity as the reference (${character.name}): ${character.sheet}.`,
    'Consistent art style across the whole series. No text, no letters, no captions, no subtitles, no watermark, no logos.',
  ].filter(Boolean).join(' ');
}
