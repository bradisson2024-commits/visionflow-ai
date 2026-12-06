import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

/*
 * Subtítulos automáticos a partir de la narración.
 * Dentro de cada escena se conoce el momento EXACTO en que empieza y acaba la voz (muestras de Kokoro);
 * el texto se reparte en bloques cortos proporcionalmente a su longitud y a las pausas de puntuación.
 */
export const FONT_DIR = path.join(config.root, 'assets', 'fonts');
export const FONT_NAME = 'DejaVu Sans';
export const SUB_MODES = ['none', 'bottom', 'center'];

/** Divide la narración en bloques de pocas palabras, cortando preferiblemente en signos de puntuación. */
export function chunkText(text, maxWords) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out = [];
  let cur = [];
  const isPunct = w => /[.,;:!?…»)]$/.test(w);
  words.forEach((w, i) => {
    cur.push(w);
    const punct = isPunct(w);
    // al llegar al máximo, si hay una pausa a 1-2 palabras se espera a ella (evita «…kilómetros sin / bombas,»)
    const pauseSoon = !punct && words.slice(i + 1, i + 3).some(isPunct) && cur.length < maxWords + 2;
    if ((cur.length >= maxWords && !pauseSoon) || (punct && cur.length >= Math.ceil(maxWords / 2))) { out.push(cur.join(' ')); cur = []; }
  });
  if (cur.length) {
    if (cur.length <= 2 && out.length) out[out.length - 1] += ' ' + cur.join(' ');
    else out.push(cur.join(' '));
  }
  return out;
}

const weight = t => t.length + (/[.!?…]$/.test(t) ? 10 : /[,;:]$/.test(t) ? 5 : 0);

/** Tiempos de los bloques de una escena (segundos relativos al inicio de la escena). */
export function sceneCues(narration, speechStart, speechDur, vertical) {
  const chunks = chunkText(narration, vertical ? 4 : 7);
  const total = chunks.reduce((a, c) => a + weight(c), 0) || 1;
  let t = speechStart;
  return chunks.map(text => {
    const d = (weight(text) / total) * speechDur;
    const cue = { start: t, end: t + d, text };
    t += d;
    return cue;
  });
}

const assTime = s => {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, sec = Math.floor(cs / 100) % 60, c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};
const srtTime = s => {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};
const assEscape = t => t.replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\n/g, ' ');

/** Archivo ASS para un segmento de escena. */
export function writeSceneAss({ cues, W, H, mode, out }) {
  const vertical = H > W;
  const size = Math.round(vertical ? W * 0.078 : H * 0.062);
  const align = mode === 'center' ? 5 : 2;
  const marginV = mode === 'center' ? 0 : Math.round(H * (vertical ? 0.2 : 0.08));
  const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,${FONT_NAME},${size},&H00FFFFFF,&H0000D7FF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(size / 11))},${Math.max(1, Math.round(size / 22))},${align},${Math.round(W * 0.06)},${Math.round(W * 0.06)},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${cues.map(c => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Sub,,0,0,0,,${assEscape(c.text)}`).join('\n')}
`;
  fs.writeFileSync(out, ass);
  return out;
}

/** Ruta escapada para usarla dentro de un filtro de FFmpeg (también en Windows). */
export const filterPath = p => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

export function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
}
