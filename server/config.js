import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const int = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d);

export const config = {
  root: ROOT,
  port: int(env.PORT, 5180),
  host: env.HOST || '0.0.0.0',
  dataDir: path.resolve(env.DATA_DIR || path.join(ROOT, 'data')),
  modelsDir: path.resolve(env.MODELS_DIR || path.join(ROOT, 'models')),
  python: env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: env.FFPROBE_PATH || 'ffprobe',
  // Proveedores (las claves nunca salen del servidor)
  falKey: env.FAL_KEY || '',
  falModel: env.FAL_MODEL || 'fal-ai/flux/schnell',
  geminiKey: env.GEMINI_API_KEY || '',
  geminiModel: env.GEMINI_MODEL || 'gemini-2.5-flash',
  youtubeKey: env.YOUTUBE_API_KEY || '',
  imageProvider: env.IMAGE_PROVIDER || '', // fal | pollinations ('' = automático)
  llmProvider: env.LLM_PROVIDER || '',     // gemini | pollinations ('' = automático)
  // Concurrencia
  imageConcurrency: int(env.IMAGE_CONCURRENCY, 0), // 0 = según proveedor
  renderConcurrency: int(env.RENDER_CONCURRENCY, 2),
  ttsThreads: int(env.TTS_THREADS, 0), // 0 = todos los núcleos
  fps: 25,
};
