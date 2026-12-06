import fs from 'node:fs';
import path from 'node:path';
import { db, uid, now, userDir } from './db.js';
import { chat } from './providers/llm.js';
import { config } from './config.js';
import { ffmpeg, probe, run } from './providers/media.js';
import { videoDetails, fetchTranscript, parseVideoId } from './providers/youtube.js';

/*
 * Analizador de vídeos. Es explícito sobre QUÉ se analizó realmente:
 *  - Enlace de YouTube: metadatos públicos (API) + transcripción pública si se puede obtener. No se descarga ni se ve el vídeo.
 *  - Vídeo subido: medición real con FFmpeg (duración, cortes de escena, ritmo, silencios, volumen) + fotogramas clave.
 *    Inspección visual de fotogramas solo si hay GEMINI_API_KEY (modelo con visión); si no, se indica.
 */

const SYS = `Eres analista de estrategia de contenido de YouTube. Analizas por qué un vídeo funciona y propones una versión ORIGINAL mejorada,
sin copiar textos, imágenes, voces ni recursos protegidos. Distingues lo que se observa en los datos de lo que es hipótesis. Respondes solo JSON.`;

const SHAPE = `{
 "topic": "tema", "hook": "cómo engancha en los primeros segundos (o hipótesis si no hay transcripción)",
 "structure": ["bloque 1", "bloque 2", "..."], "narration": "estilo de narración", "pacing": "ritmo",
 "visual_style": "estilo visual (indica si es hipótesis)", "scene_organization": "cómo organiza las escenas",
 "success_factors": ["factor y por qué"], "weaknesses": ["qué se puede mejorar"],
 "improved_idea": "título/idea original mejorada en español", "recreate_brief": "estrategia en 2-3 frases para el nuevo guion (gancho, estructura, ritmo)",
 "suggested_style": "uno de: stickman, golden-magic, cinematic, illustration, realism, anime, dark-history, 3d-cartoon, watercolor, comic"
}`;

const save = (id, fields) => {
  const k = Object.keys(fields);
  db.prepare(`UPDATE analyses SET ${k.map(x => `${x} = ?`).join(', ')} WHERE id = ?`).run(...k.map(x => (typeof fields[x] === 'object' ? JSON.stringify(fields[x]) : fields[x])), id);
};
export function getAnalysis(id, userId) {
  const a = db.prepare('SELECT * FROM analyses WHERE id = ? AND user_id = ?').get(id, userId);
  return a && { ...a, result: a.result ? JSON.parse(a.result) : null };
}
export const listAnalyses = userId => db.prepare('SELECT id, kind, source, status, created_at, error FROM analyses WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(userId);

export function startYouTubeAnalysis(userId, url) {
  const vid = parseVideoId(url);
  if (!vid) throw Object.assign(new Error('Enlace de YouTube no válido'), { status: 400 });
  const id = uid('a_');
  db.prepare('INSERT INTO analyses (id, user_id, kind, source, status, created_at) VALUES (?,?,?,?,?,?)').run(id, userId, 'youtube', url, 'running', now());
  (async () => {
    try {
      const d = await videoDetails(vid);
      const transcript = await fetchTranscript(vid, d.language?.slice(0, 2) || 'es');
      const basis = transcript ? 'Metadatos públicos (API de YouTube) y transcripción pública' : 'Solo metadatos públicos (título, descripción, etiquetas, estadísticas). No se obtuvo transcripción ni se inspeccionó el vídeo visualmente';
      const analysis = await chat([{ role: 'system', content: SYS }, { role: 'user', content:
        `Datos del vídeo (${basis}):\nTítulo: ${d.title}\nCanal: ${d.channelTitle} (${d.channelSubs ?? 'oculto'} suscriptores)\nVistas: ${d.views} · ${d.viewsPerDay}/día · Duración: ${d.duration}s · Publicado: ${d.publishedAt}\nEtiquetas: ${d.tags.join(', ')}\nDescripción: ${d.description.slice(0, 1500)}\n${transcript ? `Transcripción: ${transcript.slice(0, 12000)}` : ''}\n\nDevuelve JSON con esta forma: ${SHAPE}` }], { json: true, temperature: 0.6 });
      save(id, { status: 'done', result: { basis, video: d, hasTranscript: !!transcript, analysis } });
    } catch (e) { save(id, { status: 'error', error: e.message }); }
  })();
  return id;
}

export function startUploadAnalysis(userId, file, notes = '') {
  const id = uid('a_');
  db.prepare('INSERT INTO analyses (id, user_id, kind, source, status, created_at) VALUES (?,?,?,?,?,?)').run(id, userId, 'upload', file.originalname || 'vídeo', 'running', now());
  (async () => {
    const dir = userDir('analyses', id);
    try {
      const info = await probe(file.path);
      const dur = Number(info.format?.duration || 0);
      const v = info.streams.find(s => s.codec_type === 'video');
      if (!v) throw new Error('El archivo no contiene vídeo');
      // Cambios de plano: muestreo a 5 fps para detectar también fundidos (no solo cortes secos); se ignoran fundidos de entrada/salida
      const { err } = await run(config.ffmpeg, ['-hide_banner', '-nostdin', '-i', file.path, '-vf', "fps=5,scale=320:-2,select='gt(scene,0.18)',showinfo", '-an', '-f', 'null', '-']);
      const cuts = [...err.matchAll(/pts_time:([\d.]+)/g)].map(m => +(+m[1]).toFixed(2)).filter(t => t > 0.6 && t < dur - 0.6)
        .filter((t, i, a) => i === 0 || t - a[i - 1] > 0.8);
      // Silencios (para estimar proporción de voz/música)
      let silence = 0;
      if (info.streams.some(s => s.codec_type === 'audio')) {
        const r = await run(config.ffmpeg, ['-hide_banner', '-nostdin', '-i', file.path, '-af', 'silencedetect=n=-35dB:d=0.4,volumedetect', '-vn', '-f', 'null', '-']);
        silence = [...r.err.matchAll(/silence_duration: ([\d.]+)/g)].reduce((a, m) => a + +m[1], 0);
        var meanVol = r.err.match(/mean_volume: ([-\d.]+)/)?.[1];
      }
      // Fotogramas clave: 8 repartidos + hoja de contacto
      const shots = Array.from({ length: 8 }, (_, i) => +((dur * (i + 0.5)) / 8).toFixed(2));
      const frames = [];
      for (const [i, t] of shots.entries()) {
        const f = path.join(dir, `frame_${i}.jpg`);
        await ffmpeg(['-ss', String(t), '-i', file.path, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', f]).catch(() => {});
        if (fs.existsSync(f)) frames.push(f);
      }
      const shotLengths = [0, ...cuts, dur].slice(1).map((t, i, a) => t - (i ? a[i - 1] : 0));
      const metrics = {
        duration: +dur.toFixed(1), width: v.width, height: v.height, fps: v.r_frame_rate, cuts: cuts.length,
        cutsPerMinute: dur ? +(cuts.length / (dur / 60)).toFixed(1) : 0,
        avgShotSeconds: shotLengths.length ? +(dur / (cuts.length + 1)).toFixed(2) : dur,
        firstCutAt: cuts[0] ?? null, silenceRatio: dur ? +(silence / dur).toFixed(2) : null, meanVolumeDb: meanVol ? +meanVol : null,
        vertical: v.height > v.width,
      };
      let visual = null;
      if (config.geminiKey && frames.length) visual = await geminiFrames(frames).catch(e => `No se pudo inspeccionar: ${e.message}`);
      const basis = `Medición real con FFmpeg (duración, ${cuts.length} cambios de plano detectados, silencios, volumen) y ${frames.length} fotogramas extraídos.` +
        (visual ? ' Fotogramas inspeccionados visualmente con Gemini.' : ' Los fotogramas NO se inspeccionaron con IA visual (falta GEMINI_API_KEY): el estilo visual es hipótesis.') +
        (notes ? ' Incluye la transcripción/notas aportadas por el usuario.' : ' Sin transcripción del audio.');
      const analysis = await chat([{ role: 'system', content: SYS }, { role: 'user', content:
        `Análisis de un vídeo subido (${basis})\nMétricas medidas: ${JSON.stringify(metrics)}\n${visual ? `Descripción visual de fotogramas: ${visual}\n` : ''}${notes ? `Transcripción/notas del usuario: ${notes.slice(0, 12000)}\n` : ''}Nombre de archivo: ${file.originalname}\n\nDevuelve JSON con esta forma: ${SHAPE}` }], { json: true, temperature: 0.6 });
      save(id, { status: 'done', result: { basis, metrics, visual, frames: frames.map(f => '/files/' + path.relative(config.dataDir, f).split(path.sep).join('/')), analysis } });
    } catch (e) { save(id, { status: 'error', error: e.message }); }
    finally { fs.rmSync(file.path, { force: true }); }
  })();
  return id;
}

async function geminiFrames(frames) {
  const parts = frames.slice(0, 6).map(f => ({ inlineData: { mimeType: 'image/jpeg', data: fs.readFileSync(f).toString('base64') } }));
  parts.push({ text: 'Describe en español, de forma concreta, el estilo visual de estos fotogramas de un vídeo (tipo de imágenes, ilustración o real, paleta, encuadres, textos en pantalla, personajes). Máximo 120 palabras.' });
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiKey },
    body: JSON.stringify({ contents: [{ role: 'user', parts }] }), signal: AbortSignal.timeout(60000),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || r.status);
  return j.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || null;
}
