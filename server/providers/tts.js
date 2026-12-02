import fs from 'node:fs';
import path from 'node:path';
import { cfg, providers, UserError } from '../config.js';
import { fetchRetry } from './http.js';
import { concatAudio, probeDuration, ffmpeg } from '../ffmpeg.js';
import { geminiGenerate, inlineOf } from './gemini.js';

const OPENAI_VOICES = [
  ['nova', 'Nova', 'femenina · cálida'], ['shimmer', 'Shimmer', 'femenina · clara'], ['coral', 'Coral', 'femenina · expresiva'],
  ['sage', 'Sage', 'femenina · serena'], ['alloy', 'Alloy', 'neutra'], ['ash', 'Ash', 'masculina · cercana'],
  ['echo', 'Echo', 'masculina · suave'], ['onyx', 'Onyx', 'masculina · grave'], ['fable', 'Fable', 'masculina · narrador'],
];

// Voces prediseñadas de Gemini (hablan español con naturalidad aunque los nombres sean en inglés).
const GEMINI_VOICES = [
  ['Kore', 'femenina · firme'], ['Aoede', 'femenina · ligera'], ['Leda', 'femenina · juvenil'], ['Sulafat', 'femenina · cálida'],
  ['Achernar', 'femenina · suave'], ['Despina', 'femenina · fluida'], ['Gacrux', 'femenina · madura'], ['Vindemiatrix', 'femenina · amable'],
  ['Zephyr', 'femenina · brillante'], ['Autonoe', 'femenina · brillante'], ['Callirrhoe', 'femenina · tranquila'], ['Erinome', 'femenina · clara'],
  ['Laomedeia', 'femenina · alegre'], ['Pulcherrima', 'femenina · directa'],
  ['Charon', 'masculina · narrador informativo'], ['Orus', 'masculina · firme'], ['Iapetus', 'masculina · clara'], ['Algieba', 'masculina · fluida'],
  ['Rasalgethi', 'masculina · informativa'], ['Sadaltager', 'masculina · experta'], ['Schedar', 'masculina · equilibrada'], ['Alnilam', 'masculina · firme'],
  ['Achird', 'masculina · cercana'], ['Puck', 'masculina · animada'], ['Fenrir', 'masculina · enérgica'], ['Enceladus', 'masculina · susurrante'],
  ['Algenib', 'masculina · grave'], ['Umbriel', 'masculina · relajada'], ['Zubenelgenubi', 'masculina · informal'], ['Sadachbia', 'masculina · viva'],
];

let voiceCache = { at: 0, list: [] };

export async function listVoices() {
  if (Date.now() - voiceCache.at < 5 * 60e3 && voiceCache.list.length) return voiceCache.list;
  const list = [];
  if (cfg.geminiKey) for (const [id, description] of GEMINI_VOICES) list.push({ id: `gm:${id}`, name: id, provider: 'gemini', previewUrl: null, description: `${description} · Gemini` });
  if (cfg.elevenKey) try {
    const res = await fetchRetry('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': cfg.elevenKey } }, { label: 'ElevenLabs' });
    const data = await res.json();
    for (const v of data.voices || []) {
      const l = v.labels || {};
      list.push({
        id: `el:${v.voice_id}`, name: v.name, provider: 'elevenlabs', previewUrl: v.preview_url || null,
        description: [l.gender, l.accent, l.age, l.description || l.use_case].filter(Boolean).join(' · ')
          + (v.category && v.category !== 'premade' ? ' · biblioteca (plan de pago)' : ''),
        premade: !v.category || v.category === 'premade',
      });
    }
  } catch (e) { if (!list.length) throw e; console.log('[voces] ElevenLabs no disponible:', e.message.slice(0, 160)); }
  if (cfg.openaiKey) for (const [id, name, description] of OPENAI_VOICES) list.push({ id: `oa:${id}`, name, provider: 'openai', previewUrl: null, description });
  const def = cfg.defaultVoiceName.toLowerCase();
  list.sort((a, b) => (b.name.toLowerCase().startsWith(def)) - (a.name.toLowerCase().startsWith(def)) || (b.premade !== false) - (a.premade !== false));
  voiceCache = { at: Date.now(), list };
  return list;
}

/** Divide el texto en trozos ≤ max caracteres respetando párrafos y frases. */
export function chunkText(text, max = 2400) {
  const sentences = text.replace(/\r/g, '').split(/(?<=[.!?…])\s+|\n{2,}/).map(s => s.trim()).filter(Boolean);
  const chunks = []; let cur = '';
  for (let s of sentences) {
    while (s.length > max) { // frase gigante: cortar por comas/espacios
      const cut = Math.max(s.lastIndexOf(',', max), s.lastIndexOf(' ', max));
      const at = cut > max / 2 ? cut + 1 : max;
      if (cur) { chunks.push(cur); cur = ''; }
      chunks.push(s.slice(0, at).trim()); s = s.slice(at).trim();
    }
    if ((cur + ' ' + s).length > max && cur) { chunks.push(cur); cur = s; } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function synthChunk(text, voiceId, out, prev, next) {
  const [prov, id] = voiceId.split(':');
  let res;
  if (prov === 'el') {
    if (!cfg.elevenKey) throw new UserError('ELEVENLABS_API_KEY no configurada');
    res = await fetchRetry(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(id)}?output_format=mp3_44100_128`, {
      method: 'POST', headers: { 'xi-api-key': cfg.elevenKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: cfg.elevenTtsModel, previous_text: prev || undefined, next_text: next || undefined }),
    }, { label: 'ElevenLabs TTS' }).catch(e => {
      if (/quota_exceeded/.test(e.message)) throw new UserError('Se acabaron tus créditos de ElevenLabs. Elige una voz de Gemini (por ejemplo Kore o Charon) o espera a que se renueven tus créditos.', 402);
      if (e.status === 402) throw new UserError('Esta voz es de la biblioteca de ElevenLabs y con el plan gratuito no se puede usar desde la API. Elige una voz básica (por ejemplo Brian, Daniel, Lily, Adam, Bill, Liam o Alice) o mejora tu plan de ElevenLabs.', 402);
      throw e;
    });
  } else if (prov === 'gm') {
    const parts = await geminiGenerate('tts', {
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: id } } } },
    });
    const a = inlineOf(parts);
    if (!a?.data) throw new Error('Gemini no devolvió audio');
    const mime = a.mimeType || a.mime_type || '';
    const raw = out + '.raw';
    fs.writeFileSync(raw, Buffer.from(a.data, 'base64'));
    try {
      const rate = (mime.match(/rate=(\d+)/) || [])[1] || '24000';
      const input = /L16|pcm/i.test(mime) || !mime ? ['-f', 's16le', '-ar', rate, '-ac', '1', '-i', raw] : ['-i', raw];
      await ffmpeg([...input, '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', out]);
    } finally { fs.rmSync(raw, { force: true }); }
    return;
  } else if (prov === 'oa') {
    if (!cfg.openaiKey) throw new UserError('OPENAI_API_KEY no configurada');
    res = await fetchRetry(`${cfg.openaiBase}/v1/audio/speech`, {
      method: 'POST', headers: { authorization: `Bearer ${cfg.openaiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.openaiTtsModel, voice: id, input: text, response_format: 'mp3' }),
    }, { label: 'OpenAI TTS' });
  } else throw new UserError('Voz no válida');
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
}

/**
 * Genera la narración completa. Devuelve { file, duration, chunks:[{text,start,duration}] }.
 */
export async function synthesize(text, voiceId, dir, onProgress = () => {}) {
  if (!providers().tts.length) throw new UserError('No hay proveedor de voz configurado (GEMINI_API_KEY, ELEVENLABS_API_KEY u OPENAI_API_KEY).', 503);
  const chunks = chunkText(text, voiceId.startsWith('oa:') ? 3800 : voiceId.startsWith('gm:') ? 1500 : 2400);
  fs.mkdirSync(dir, { recursive: true });
  const files = [], meta = [];
  let t = 0;
  for (let i = 0; i < chunks.length; i++) {
    const f = path.join(dir, `chunk-${String(i).padStart(4, '0')}.mp3`);
    await synthChunk(chunks[i], voiceId, f, chunks[i - 1]?.slice(-300), chunks[i + 1]?.slice(0, 300));
    const d = await probeDuration(f);
    meta.push({ text: chunks[i], start: t, duration: d });
    t += d; files.push(f);
    onProgress((i + 1) / chunks.length, `${i + 1} de ${chunks.length} fragmentos de voz`);
  }
  const out = path.join(dir, 'narration.mp3');
  await concatAudio(files, out);
  for (const f of files) fs.rmSync(f, { force: true });
  return { file: out, duration: await probeDuration(out), chunks: meta };
}

export async function previewVoice(voiceId, out, text) {
  await synthChunk(text, voiceId, out);
}
