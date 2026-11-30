// Etapas 1–2 del flujo: «Sintetizar voz» y «Transcribir audio».
//
// - Voz IA: el guion se sintetiza frase a frase (con caché: solo se regenera lo que cambia).
//   Así se conocen los tiempos EXACTOS de cada frase dentro de la narración completa.
// - Audio subido por el usuario: se transcribe con Whisper local (whisper.cpp) para obtener
//   el texto y los tiempos de cada frase.
// Con esa línea de tiempo, las escenas se cortan exactamente donde cambia lo que se dice.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { run, now, projectDir, parseJSON } from '../db.js';
import { getSettings } from '../settings.js';
import { synthesize } from '../providers/audio.js';
import { runFfmpeg, probeDuration } from '../media.js';
import { splitSentences } from './analyze.js';
import { transcribe } from '../providers/whisper.js';

export const GAP = 0.22; // silencio entre frases (s)

function voiceKey(p, text) {
  const v = p.narration || {};
  return crypto.createHash('sha1').update(JSON.stringify([v.provider, v.voice_id, v.speed, v.stability, v.style, v.tone, v.language, text])).digest('hex').slice(0, 20);
}

function sentDir(p) {
  const d = path.join(projectDir(p.id), 'audio', 'sent');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Audio WAV de una frase (caché por voz + texto). */
export async function sentenceAudio(p, text, { signal, context } = {}) {
  const base = path.join(sentDir(p), voiceKey(p, text));
  const wav = base + '.wav';
  if (fs.existsSync(wav)) return { path: wav, duration: await probeDuration(wav) };
  const tmp = base + '.src.mp3';
  await synthesize({ text, voice: p.narration, outPath: tmp, context, signal });
  await runFfmpeg(['-y', '-i', tmp, '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', wav], { signal });
  fs.rmSync(tmp, { force: true });
  return { path: wav, duration: await probeDuration(wav) };
}

/** Frases de la narración: si ya hay escenas, en el orden de las escenas (así una escena editada mantiene su lugar). */
export function narrationSentences(p, scenes) {
  if (scenes?.length) return scenes.map(sc => ({ scene: sc, sentences: splitSentences(sc.narration) }));
  return [{ scene: null, sentences: splitSentences(p.script) }];
}

/** Etapa 1 (voz IA): sintetiza todas las frases y construye la línea de tiempo. */
export async function stageVoice(p, ctx, scenes) {
  const groups = narrationSentences(p, scenes);
  const all = groups.flatMap(g => g.sentences.map(text => ({ text, group: g })));
  ctx.stage('voice', all.length, 'Sintetizando voz');
  const provider = p.narration.provider || getSettings().tts_provider;
  // Voces locales (Piper/Kokoro) usan la CPU: 2 a la vez. En la nube, OpenAI admite muchas peticiones simultáneas;
  // ElevenLabs limita la concurrencia según el plan (3 cubre los planes de pago básicos).
  const parallel = provider === 'piper' || provider === 'kokoro' ? 2 : provider === 'openai' ? 6 : 3;
  const results = new Array(all.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, all.length) }, async () => {
    while (next < all.length) {
      const i = next++;
      ctx.throwIfAborted();
      results[i] = await sentenceAudio(p, all[i].text, { signal: ctx.signal, context: { previous_text: all[i - 1]?.text, next_text: all[i + 1]?.text } });
      ctx.tick(++done, all.length, `Frase ${done} de ${all.length}`);
    }
  }));
  // Línea de tiempo de la narración completa.
  let t = 0;
  const timeline = all.map((s, i) => {
    const seg = { text: s.text, start: +t.toFixed(3), end: +(t + results[i].duration).toFixed(3), audio: results[i].path };
    t = seg.end + GAP;
    return seg;
  });
  // Narración completa en un solo archivo (para escucharla y como pista de referencia).
  const full = path.join(projectDir(p.id), 'narration_full.wav');
  const silence = path.join(sentDir(p), `silence_${GAP}.wav`);
  if (!fs.existsSync(silence)) await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', String(GAP), '-c:a', 'pcm_s16le', silence]);
  const list = path.join(sentDir(p), 'full.txt');
  fs.writeFileSync(list, timeline.flatMap((s, i) => [s.audio, ...(i < timeline.length - 1 ? [silence] : [])]).map(f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', full], { signal: ctx.signal });
  run('UPDATE projects SET timeline_json = ?, narration_path = ?, updated_at = ? WHERE id = ?', JSON.stringify({ source: 'tts', sentences: timeline }), full, now(), p.id);
  ctx.log(`Voz sintetizada: ${timeline.length} frases, ${t.toFixed(1)} s de narración.`);
  return timeline;
}

/** Etapa 2: transcripción y tiempos. */
export async function stageTranscribe(p, ctx) {
  const mode = p.narration.mode || 'tts';
  ctx.stage('transcribe', 1, 'Transcribiendo audio');
  if (mode !== 'upload') {
    const tl = parseJSON(p.timeline_json, null);
    ctx.tick(1, 1, 'Tiempos exactos obtenidos de la síntesis');
    ctx.log(`Tiempos de la narración: ${tl?.sentences?.length || 0} frases con inicio y fin exactos (de la síntesis de voz; no hace falta reconocer el habla).`);
    return tl?.sentences || [];
  }
  const audio = p.narration.audio_path;
  if (!audio || !fs.existsSync(audio)) throw new Error('No hay audio subido. Súbelo en Crear Video → Narración → «Subir mi audio».');
  ctx.tick(0, 1, 'Whisper está escuchando el audio…');
  const segments = await transcribe({ audio, language: p.narration.language || getSettings().language, signal: ctx.signal, onProgress: m => ctx.tick(0, 1, m) });
  const sentences = segmentsToSentences(segments);
  if (!sentences.length) throw new Error('Whisper no reconoció texto en el audio.');
  const script = sentences.map(s => s.text).join(' ');
  run('UPDATE projects SET timeline_json = ?, script = ?, narration_path = ?, updated_at = ? WHERE id = ?', JSON.stringify({ source: 'whisper', sentences }), script, audio, now(), p.id);
  ctx.tick(1, 1, `${sentences.length} frases transcritas`);
  ctx.log(`Audio transcrito con Whisper: ${sentences.length} frases, ${sentences.at(-1).end.toFixed(1)} s.`);
  return sentences;
}

/**
 * Convierte segmentos de Whisper [{text,start,end}] en frases con tiempos.
 * Si un segmento contiene varias frases, el tiempo se reparte en proporción al texto.
 */
export function segmentsToSentences(segments) {
  const out = [];
  let cur = null;
  for (const seg of segments) {
    const text = seg.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const parts = text.match(/[^.!?…]+(?:[.!?…]+["»”')\]]*|$)/g)?.map(x => x.trim()).filter(Boolean) || [text];
    const total = parts.reduce((a, x) => a + x.length, 0) || 1;
    let t = seg.start;
    for (const part of parts) {
      const dur = (seg.end - seg.start) * (part.length / total);
      if (!cur) cur = { text: part, start: t, end: t + dur };
      else { cur.text += ' ' + part; cur.end = t + dur; }
      t += dur;
      if (/[.!?…]["»”')\]]*$/.test(part)) { out.push(cur); cur = null; }
    }
  }
  if (cur) out.push(cur);
  return out.map(s => ({ text: s.text, start: +s.start.toFixed(3), end: +s.end.toFixed(3) }));
}

/**
 * Etapa de ensamblado (audio): narración de cada escena.
 * Voz IA: frases de la escena (desde la caché) unidas con pausas.
 * Audio subido: fragmento del audio original entre el inicio de la escena y el de la siguiente.
 */
export async function assembleSceneAudio(p, scenes, ctx) {
  const mode = p.narration.mode || 'tts';
  const dir = path.join(projectDir(p.id), 'audio');
  fs.mkdirSync(dir, { recursive: true });
  ctx.stage('montage', scenes.length, 'Ensamblando narración por escena');
  let done = 0;
  const silence = path.join(sentDir(p), `silence_${GAP}.wav`);
  if (mode !== 'upload' && !fs.existsSync(silence)) await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', String(GAP), '-c:a', 'pcm_s16le', silence]);
  // Cada escena es independiente: varias a la vez (unir WAV ya sintetizados es muy rápido).
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, scenes.length) }, async () => { while (next < scenes.length) {
    const sc = scenes[next++];
    ctx.throwIfAborted();
    const out = path.join(dir, `scene_${String(sc.idx).padStart(4, '0')}.wav`);
    if (mode === 'upload') {
      const next = scenes[sc.idx + 1];
      const start = sc.t_start ?? 0;
      const end = next?.t_start ?? (await probeDuration(p.narration.audio_path));
      await runFfmpeg(['-y', '-ss', start.toFixed(3), '-to', end.toFixed(3), '-i', p.narration.audio_path, '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', out], { signal: ctx.signal });
    } else {
      const parts = [];
      for (const text of splitSentences(sc.narration)) parts.push((await sentenceAudio(p, text, { signal: ctx.signal })).path);
      const list = out + '.txt';
      fs.writeFileSync(list, parts.flatMap((f, i) => [f, ...(i < parts.length - 1 ? [silence] : [])]).map(f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
      await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out], { signal: ctx.signal });
      fs.rmSync(list, { force: true });
    }
    const d = await probeDuration(out);
    run('UPDATE scenes SET audio_path = ?, audio_duration = ?, updated_at = ? WHERE id = ?', out, d, now(), sc.id);
    ctx.tick(++done, scenes.length, `Narración de la escena ${done} lista`);
  } }));
}

/** Borra la caché de voz de una escena (para regenerar su narración). */
export function clearSceneVoice(p, scene) {
  for (const text of splitSentences(scene.narration)) fs.rmSync(path.join(sentDir(p), voiceKey(p, text) + '.wav'), { force: true });
}
