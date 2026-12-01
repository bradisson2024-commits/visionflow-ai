import fs from 'node:fs';
import path from 'node:path';
import { cfg, providers, UserError } from '../config.js';
import { fetchRetry } from './http.js';
import { ffmpeg } from '../ffmpeg.js';

const LANG3 = { es: 'spa', en: 'eng', pt: 'por', fr: 'fra', it: 'ita', de: 'deu' };

/** Transcribe con marcas de tiempo por palabra: { text, words:[{text,start,end}], language } */
export async function transcribe(file, language) {
  const p = providers().stt;
  if (!p) throw new UserError('No hay proveedor de transcripción (ELEVENLABS_API_KEY u OPENAI_API_KEY).', 503);
  // Comprimir a mono 48 kbps: cabe en los límites de subida (≈ 21 MB/hora).
  const small = path.join(path.dirname(file), `stt-${path.basename(file, path.extname(file))}.mp3`);
  await ffmpeg(['-i', file, '-vn', '-ac', '1', '-ar', '22050', '-c:a', 'libmp3lame', '-b:a', '48k', small]);
  const blob = new Blob([fs.readFileSync(small)], { type: 'audio/mpeg' });
  try {
    if (p === 'elevenlabs') {
      const fd = new FormData();
      fd.append('model_id', cfg.elevenSttModel);
      fd.append('file', blob, 'audio.mp3');
      fd.append('timestamps_granularity', 'word');
      if (language && LANG3[language]) fd.append('language_code', LANG3[language]);
      const res = await fetchRetry('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': cfg.elevenKey }, body: fd }, { label: 'ElevenLabs STT' });
      const data = await res.json();
      const words = (data.words || []).filter(w => w.type === 'word').map(w => ({ text: w.text.trim(), start: w.start, end: w.end }));
      return { text: data.text || words.map(w => w.text).join(' '), words, language: data.language_code };
    }
    const fd = new FormData();
    fd.append('model', cfg.openaiSttModel);
    fd.append('file', blob, 'audio.mp3');
    fd.append('response_format', 'verbose_json');
    fd.append('timestamp_granularities[]', 'word');
    fd.append('timestamp_granularities[]', 'segment');
    if (language) fd.append('language', language);
    const res = await fetchRetry(`${cfg.openaiBase}/v1/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${cfg.openaiKey}` }, body: fd }, { label: 'OpenAI STT' });
    const data = await res.json();
    return { text: data.text, words: (data.words || []).map(w => ({ text: w.word.trim(), start: w.start, end: w.end })), language: data.language };
  } finally {
    fs.rmSync(small, { force: true });
  }
}
