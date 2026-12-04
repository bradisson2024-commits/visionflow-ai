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

  geminiKey: env('GEMINI_API_KEY') || env('GOOGLE_API_KEY'),
  geminiBase: env('GEMINI_API_BASE', 'https://generativelanguage.googleapis.com'),
  geminiTextModel: env('GEMINI_TEXT_MODEL', 'gemini-3.8-flash'),
  geminiImageModel: env('GEMINI_IMAGE_MODEL', 'gemini-3.1-flash-image'),
  geminiTtsModel: env('GEMINI_TTS_MODEL', 'gemini-2.5-flash-preview-tts'),
  llmProvider: env('LLM_PROVIDER'),

  falKey: env('FAL_KEY'),
  falImageModel: env('FAL_IMAGE_MODEL', 'fal-ai/flux/dev'),
  falEditModel: env('FAL_EDIT_MODEL', 'fal-ai/flux-pro/kontext'),
  // Cloudflare Workers AI (plan gratuito: 10.000 «neurons» al día) con FLUX.1 schnell, un modelo rápido de 4 pasos.
  cfAccountId: env('CLOUDFLARE_ACCOUNT_ID'),
  cfToken: env('CLOUDFLARE_API_TOKEN'),
  cfBase: env('CLOUDFLARE_API_BASE', 'https://api.cloudflare.com'),
  cfImageModel: env('CLOUDFLARE_IMAGE_MODEL', '@cf/black-forest-labs/flux-1-schnell'),
  cfSteps: Math.min(8, Math.max(1, Number(env('CLOUDFLARE_IMAGE_STEPS', '4')))),
  imageProvider: env('IMAGE_PROVIDER'),
  imageConcurrency: Math.max(1, Number(env('IMAGE_CONCURRENCY', '3'))),

  autoStyleThumbs: env('AUTO_STYLE_THUMBS', '1') === '1',
  autoIdeaThumbs: env('AUTO_IDEA_THUMBS', '0') === '1',

  wordsPerMinute: Number(env('WORDS_PER_MINUTE', '150')),
  fps: 25,
};

const HAS = { anthropic: () => cfg.anthropicKey, gemini: () => cfg.geminiKey, openai: () => cfg.openaiKey, fal: () => cfg.falKey, cloudflare: () => cfg.cfAccountId && cfg.cfToken };
const pick = (forced, order) => (forced && HAS[forced]?.() ? forced : order.find(p => HAS[p]())) || null;

export function providers() {
  return {
    llm: pick(cfg.llmProvider, ['anthropic', 'gemini', 'openai']),
    tts: [cfg.geminiKey && 'gemini', cfg.elevenKey && 'elevenlabs', cfg.openaiKey && 'openai'].filter(Boolean),
    stt: cfg.elevenKey ? 'elevenlabs' : cfg.openaiKey ? 'openai' : null,
    // Cloudflare primero: es gratuito y el más rápido de los disponibles.
    image: pick(cfg.imageProvider, ['cloudflare', 'gemini', 'openai', 'fal']),
  };
}

export class UserError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}
