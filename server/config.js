import path from 'node:path';

const env = (k, d = '') => (process.env[k] ?? '').trim() || d;

export const cfg = {
  port: Number(env('PORT', '3000')),
  appName: env('APP_NAME', '3 Clics'),
  dataDir: path.resolve(env('DATA_DIR', 'data')),

  anthropicKey: env('ANTHROPIC_API_KEY'),
  anthropicModel: env('ANTHROPIC_MODEL', 'claude-sonnet-5-5'),
  anthropicBase: env('ANTHROPIC_API_BASE', 'https://api.anthropic.com'),
  openaiKey: env('OPENAI_API_KEY'),
  openaiBase: env('OPENAI_API_BASE', 'https://api.openai.com'),
  openaiTextModel: env('OPENAI_TEXT_MODEL', 'gpt-4.1'),
  openaiTtsModel: env('OPENAI_TTS_MODEL', 'gpt-4o-mini-tts'),
  openaiSttModel: env('OPENAI_STT_MODEL', 'whisper-1'),
  openaiImageModel: env('OPENAI_IMAGE_MODEL', 'gpt-image-1'),
  openaiImageQuality: env('OPENAI_IMAGE_QUALITY', 'medium'),

  elevenKey: env('ELEVENLABS_API_KEY'),
  elevenTtsModel: env('ELEVENLABS_TTS_MODEL', 'eleven_multilingual_v2'),
  elevenSttModel: env('ELEVENLABS_STT_MODEL', 'scribe_v1'),
  defaultVoiceName: env('DEFAULT_VOICE_NAME', 'Candela'),

  falKey: env('FAL_KEY'),
  falImageModel: env('FAL_IMAGE_MODEL', 'fal-ai/flux/dev'),
  falEditModel: env('FAL_EDIT_MODEL', 'fal-ai/flux-pro/kontext'),
  imageProvider: env('IMAGE_PROVIDER'),
  imageConcurrency: Math.max(1, Number(env('IMAGE_CONCURRENCY', '3'))),

  autoStyleThumbs: env('AUTO_STYLE_THUMBS', '1') === '1',
  autoIdeaThumbs: env('AUTO_IDEA_THUMBS', '0') === '1',

  wordsPerMinute: Number(env('WORDS_PER_MINUTE', '150')),
  fps: 25,
};

export function providers() {
  const image = cfg.imageProvider || (cfg.openaiKey ? 'openai' : cfg.falKey ? 'fal' : '');
  return {
    llm: cfg.anthropicKey ? 'anthropic' : cfg.openaiKey ? 'openai' : null,
    tts: [cfg.elevenKey && 'elevenlabs', cfg.openaiKey && 'openai'].filter(Boolean),
    stt: cfg.elevenKey ? 'elevenlabs' : cfg.openaiKey ? 'openai' : null,
    image: image && ((image === 'openai' && cfg.openaiKey) || (image === 'fal' && cfg.falKey)) ? image : null,
  };
}

export class UserError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}
