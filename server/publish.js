import fs from 'node:fs';
import path from 'node:path';
import { chat } from './providers/llm.js';
import { generateImage } from './providers/image.js';
import { ffmpeg } from './providers/media.js';
import { sceneStarts, sceneFrames, FPS } from './render.js';
import { getStyle } from './styles.js';
import { FONT_DIR } from './subtitles.js';

const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * SEO para YouTube: títulos, descripción, etiquetas, hashtags y textos de miniatura.
 * Los capítulos usan los tiempos REALES de cada escena (no estimados) y cumplen las reglas de YouTube
 * (primero en 0:00, al menos 3, cada uno de 10 s o más).
 */
export async function generateSeo(project, scenes) {
  const starts = sceneStarts(scenes);
  const list = scenes.map((s, i) => `${i + 1}. [${mmss(starts[i])}] (${s.part}) ${s.narration}`).join('\n');
  const r = await chat([
    { role: 'system', content: 'Eres experto en SEO de YouTube en español. Escribes títulos que generan clics sin engañar. Respondes solo JSON.' },
    { role: 'user', content: `Vídeo: "${project.title}" (tema: ${project.topic}; nicho: ${project.niche || 'general'}; formato ${project.format}${project.format === '9:16' ? ', es un Short' : ''}).
Guion por escenas con su minuto de inicio:
${list}

Devuelve JSON:
{"titles": ["5 títulos distintos de máx. 70 caracteres"],
 "description": "descripción de 120-200 palabras: primera línea con gancho, resumen, llamada a suscribirse. SIN capítulos (se añaden aparte)",
 "tags": ["15 etiquetas de búsqueda"], "hashtags": ["3 hashtags con #"],
 "thumbnail_texts": ["3 textos de miniatura de 2-4 palabras, impactantes, en mayúsculas"],
 "chapters": [{"scene": número de escena donde empieza, "title": "título corto del capítulo"}]}
Los capítulos agrupan escenas por temas (entre 3 y 8), el primero en la escena 1.` },
  ], { json: true, temperature: 0.8, seed: Date.now() % 1000000 }); // semilla nueva: «Regenerar» da opciones nuevas, no la respuesta cacheada

  const total = scenes.reduce((a, s) => a + sceneFrames(s) / FPS, 0);
  const chapters = pickChapters(r.chapters, starts, total);
  const chapterText = chapters.length ? '\n\nCapítulos:\n' + chapters.map(c => `${mmss(c.at)} ${c.title}`).join('\n') : '';
  const hashtags = (r.hashtags || []).map(h => (String(h).startsWith('#') ? h : '#' + h).replace(/\s+/g, '')).slice(0, 5);
  return {
    titles: (r.titles || []).map(String).slice(0, 5),
    description: String(r.description || '').trim() + chapterText + (hashtags.length ? '\n\n' + hashtags.join(' ') : ''),
    tags: (r.tags || []).map(String).slice(0, 20),
    hashtags, chapters,
    thumbnail_texts: (r.thumbnail_texts || []).map(t => String(t).toUpperCase()).slice(0, 3),
    generated_at: Date.now(),
  };
}

function wrap(text, maxChars) {
  const words = String(text).trim().split(/\s+/);
  const lines = [''];
  for (const w of words) {
    const l = lines[lines.length - 1];
    if (l && (l + ' ' + w).length > maxChars && lines.length < 3) lines.push(w);
    else lines[lines.length - 1] = l ? l + ' ' + w : w;
  }
  return lines;
}

/**
 * Miniatura de YouTube 1280×720: imagen de una escena (instantáneo) o una imagen NUEVA generada para la miniatura,
 * con texto grande, contorno negro y degradado para que se lea en el móvil.
 */
export async function makeThumbnail({ project, scene, text, color = 'yellow', ai = false, dir }) {
  const W = 1280, H = 720;
  let base = scene?.image_path;
  const id = Date.now();
  if (ai) {
    const style = getStyle(project.style_id);
    base = path.join(dir, `thumbsrc_${id}.jpg`);
    await generateImage({
      prompt: `${style.tag}: ${scene?.prompt || project.topic}, full-bleed cinematic wide shot without borders or frame, one clear focal subject on the right side, empty space on the left for text, dramatic lighting, high contrast, vivid colors. ${style.prefix}. safe for work, no text, no watermark`,
      width: 1024, height: 576, seed: project.seed + id % 1000, out: base,
    });
  }
  if (!base || !fs.existsSync(base)) throw Object.assign(new Error('No hay imagen para la miniatura'), { status: 409 });
  const out = path.join(dir, `thumb_${id}.jpg`);
  const lines = text ? wrap(text.toUpperCase(), 14) : [];
  const size = lines.length >= 3 ? 104 : 128;
  const font = path.join(FONT_DIR, 'DejaVuSans-Bold.ttf').replace(/\\/g, '/').replace(/:/g, '\\:');
  const fill = { yellow: '#FFD400', white: '#FFFFFF', red: '#FF3B30', green: '#39FF88' }[color] || '#FFD400';
  const filters = [`scale=${W}:${H}:force_original_aspect_ratio=increase`, `crop=${W}:${H}`, 'eq=contrast=1.12:saturation=1.25'];
  if (lines.length) {
    const top = Math.round((H - lines.length * size * 1.08) / 2);
    lines.forEach((l, i) => {
      const tf = path.join(dir, `thumbtxt_${id}_${i}.txt`);
      fs.writeFileSync(tf, l);
      filters.push(`drawtext=fontfile='${font}':textfile='${tf.replace(/\\/g, '/').replace(/:/g, '\\:')}':fontsize=${size}:fontcolor=${fill}:borderw=10:bordercolor=black:x=60:y=${top + Math.round(i * size * 1.08)}`);
    });
  }
  // Degradado oscuro suave desde la izquierda (sin bordes duros) para que el texto se lea sobre cualquier imagen
  const [fit, ...rest] = [filters.slice(0, 3).join(','), ...filters.slice(3)];
  const graph = lines.length
    ? `[0:v]${fit},format=rgba[b];color=c=black:s=${W}x${H}:d=1,format=rgba,geq=r=0:g=0:b=0:a='200*pow(max(0\\,1-X/(W*0.75))\\,1.3)'[g];[b][g]overlay=format=auto,format=yuv420p,${rest.join(',')}`
    : `[0:v]${fit}`;
  await ffmpeg(['-i', base, '-filter_complex', graph, '-frames:v', '1', '-q:v', '2', out]);
  for (const f of fs.readdirSync(dir)) if (f.startsWith(`thumbtxt_${id}`)) fs.rmSync(path.join(dir, f), { force: true });
  return out;
}

/** Reglas de YouTube: el primero en 0:00, al menos 3, cada capítulo de 10 s o más (también el último), vídeo ≥ 30 s. */
export function pickChapters(raw, starts, total) {
  const cand = (Array.isArray(raw) ? raw : [])
    .map(c => ({ at: starts[Math.max(0, Math.min(starts.length - 1, (Number(c.scene) || 1) - 1))], title: String(c.title || '').trim() }))
    .filter(c => c.title).sort((a, b) => a.at - b.at);
  if (!cand.length || total < 30) return [];
  cand[0].at = 0;
  const out = [cand[0]];
  for (const c of cand.slice(1)) if (c.at - out[out.length - 1].at >= 10 && total - c.at >= 10) out.push(c);
  return out.length >= 3 ? out : [];
}
