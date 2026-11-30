// Estado REAL de cada proveedor: comprueba claves y que los servicios locales respondan.
// Se usa en la interfaz (qué falta para activarlo) y antes de empezar una generación.
import { spawnSync } from 'node:child_process';
import { getSettings, getKey, API_KEYS, BASE_URLS } from '../settings.js';
import { json } from './http.js';
import { comfyStatus, listCheckpoints, ensureComfyRunning, findComfyPath } from './comfyui.js';
import { piperStatus } from './piper.js';
import { listVeoModels } from './veo.js';
import { ltxModels } from './comfyvideo.js';
import { hardwareReport } from './hardware.js';
import { whisperStatus } from './whisper.js';
import { FFMPEG } from '../media.js';

export const PROVIDER_INFO = {
  llm: {
    anthropic: { label: 'Anthropic (Claude)', cost: 'De pago' },
    openai: { label: 'OpenAI', cost: 'De pago' },
    gemini: { label: 'Google Gemini', cost: 'Gratis con límites (cuota gratuita de Google AI Studio)' },
    groq: { label: 'Groq', cost: 'Gratis con límites (peticiones y tokens por minuto/día)' },
    ollama: { label: 'Ollama (local)', cost: 'Gratis y sin límites (usa tu computador)' },
  },
  image: {
    openai: { label: 'OpenAI (gpt-image-1)', cost: 'De pago' },
    gemini: { label: 'Nano Banana (Gemini Image)', cost: 'De pago: ≈0,04 US$ por imagen (requiere facturación en Google)' },
    replicate: { label: 'Replicate (FLUX)', cost: 'De pago' },
    comfyui: { label: 'ComfyUI (local)', cost: 'Gratis y sin límites (usa tu computador)' },
    pollinations: { label: 'Pollinations (nube)', cost: 'Gratis con límites (clave gratuita recomendada)' },
  },
  tts: {
    elevenlabs: { label: 'ElevenLabs', cost: 'Plan gratuito limitado / de pago' },
    openai: { label: 'OpenAI TTS', cost: 'De pago' },
    piper: { label: 'Piper (local)', cost: 'Gratis y sin límites (usa tu computador)' },
    kokoro: { label: 'Kokoro (local)', cost: 'Gratis y sin límites (usa tu computador)' },
  },
  stt: {
    whisper: { label: 'Whisper (local)', cost: 'Gratis y sin límites (usa tu computador)' },
  },
  video: {
    comfyui: { label: 'LTX-Video en ComfyUI (local)', cost: 'Gratis y sin límites (necesita GPU NVIDIA ~8 GB+)' },
    veo: { label: 'Veo (Google)', cost: 'De pago por segundo de video (requiere facturación en Google)' },
  },
  music: {
    local: { label: 'Compositor local de Vimo', cost: 'Gratis y sin límites' },
    elevenlabs: { label: 'ElevenLabs Music', cost: 'De pago' },
  },
};

const ok = (message) => ({ ready: true, message });
const fail = (message, fix) => ({ ready: false, message, fix });
const keyCheck = (k) => (getKey(k) ? ok('Clave configurada') : fail(`Falta la clave de ${API_KEYS[k].label}`, 'Añádela en «Claves API».'));

export async function checkProvider(kind, provider, { wait = false } = {}) {
  const s = getSettings();
  try {
    if (kind === 'llm') {
      if (provider === 'ollama') {
        const r = await json('Ollama', `${s.ollama_url.replace(/\/$/, '')}/api/tags`, {}, { retries: 0, timeoutMs: 5000 });
        const names = (r.models || []).map(m => m.name);
        if (!names.length) return fail('Ollama está abierto pero no tiene modelos', `Ejecuta en una terminal: ollama pull ${s.ollama_model}`);
        const want = s.ollama_model.includes(':') ? s.ollama_model : `${s.ollama_model}:latest`;
        if (!names.includes(want) && !names.includes(s.ollama_model)) return fail(`El modelo «${s.ollama_model}» no está descargado (tienes: ${names.join(', ')})`, `Ejecuta: ollama pull ${s.ollama_model} — o elige uno de los instalados en Ajustes.`);
        return ok(`Conectado · modelo ${s.ollama_model}`);
      }
      return keyCheck(provider);
    }
    if (kind === 'image') {
      if (provider === 'pollinations') {
        return getKey('pollinations')
          ? ok('Clave gratuita configurada')
          : fail('Sin clave: solo 1 imagen cada 45 s, con marca de agua y un modelo básico que NO respeta los estilos (stickman, etc.)', 'Crea una clave GRATIS en enter.pollinations.ai y pégala en «Claves API → Pollinations».');
      }
      if (provider === 'comfyui') {
        if (wait) await ensureComfyRunning();
        else {
          try { await comfyStatus(); }
          catch (e) {
            if (!findComfyPath()) throw e;
            ensureComfyRunning().catch(() => {}); // arranque en segundo plano
            return fail('ComfyUI se está arrancando automáticamente (en CPU puede tardar 1–2 minutos)', 'Pulsa «Comprobar» de nuevo en un momento.');
          }
        }
        const st = await comfyStatus();
        if (!s.comfyui_workflow?.trim()) {
          const ck = await listCheckpoints();
          if (!ck.length) return fail('ComfyUI está abierto pero no tiene modelos (checkpoints)', 'Copia un modelo .safetensors en ComfyUI/models/checkpoints y reinicia ComfyUI.');
          if (s.comfyui_checkpoint && !ck.includes(s.comfyui_checkpoint)) return fail(`El modelo «${s.comfyui_checkpoint}» no está en ComfyUI`, 'Elige uno de la lista en Ajustes → Imágenes.');
          return ok(`Conectado${st.device ? ` · ${st.device}` : ''} · modelo ${s.comfyui_checkpoint || ck[0]}`);
        }
        return ok(`Conectado${st.device ? ` · ${st.device}` : ''} · flujo personalizado`);
      }
      return keyCheck(provider);
    }
    if (kind === 'tts') {
      if (provider === 'piper') {
        const st = piperStatus();
        if (!st.installed) return fail('Piper no está instalado', 'Pulsa «Instalar Piper» en «Claves API → Servicios locales».');
        if (!st.voices.length) return fail('Piper no tiene voces descargadas', 'Descarga una voz en «Voces» (proveedor Piper).');
        return ok(`Instalado · ${st.voices.length} voz/voces`);
      }
      if (provider === 'kokoro') {
        const r = await json('Kokoro', `${s.kokoro_url.replace(/\/$/, '')}/v1/audio/voices`, {}, { retries: 0, timeoutMs: 5000 });
        return ok(`Conectado · ${(r.voices || []).length} voces`);
      }
      return keyCheck(provider);
    }
    if (kind === 'stt') {
      const w = whisperStatus();
      if (!w.installed) return fail('Whisper no está instalado', 'Pulsa «Instalar Whisper» en «Claves API → Servicios locales».');
      if (!w.model_ready) return fail(`Falta el modelo de Whisper (${w.model})`, 'Pulsa «Instalar Whisper» para descargarlo.');
      return ok(`Instalado · modelo ${w.model}`);
    }
    if (kind === 'video' && provider === 'comfyui') {
      if (wait) await ensureComfyRunning();
      const m = await ltxModels();
      if (m.missing_nodes.length) return fail(`Tu ComfyUI no tiene los nodos de LTX-Video (${m.missing_nodes.join(', ')})`, 'Actualiza ComfyUI con update/update_comfyui.bat.');
      if (!m.ckpts.length) return fail('Falta el modelo de LTX-Video en ComfyUI', 'Descarga un checkpoint de LTX-Video (huggingface.co/Lightricks/LTX-Video) a ComfyUI/models/checkpoints.');
      if (!m.clips.length) return fail('Falta el codificador de texto T5', 'Descarga t5xxl_fp8_e4m3fn.safetensors a ComfyUI/models/text_encoders.');
      const hw = hardwareReport();
      return ok(`Listo · ${m.ckpts[0]} · ${hw.tasks.video.text}`);
    }
    if (kind === 'video') return getKey('gemini') ? ok('Clave de Gemini configurada (Veo requiere facturación activa en Google)') : fail('Falta la clave de Google Gemini', 'Añádela en «Claves API» y activa la facturación en AI Studio.');
    if (kind === 'music') {
      if (provider === 'local') return ok('Listo (no necesita instalación)');
      return keyCheck('elevenlabs');
    }
    if (kind === 'render') {
      const r = spawnSync(FFMPEG, ['-version']);
      return r.status === 0 ? ok(String(r.stdout).split('\n')[0]) : fail('FFmpeg no encontrado', 'Instálalo (Windows: winget install Gyan.FFmpeg) y reinicia Vimo.');
    }
  } catch (e) {
    const where = { ollama: s.ollama_url, comfyui: s.comfyui_url, kokoro: s.kokoro_url }[provider];
    if (provider === 'comfyui' && !findComfyPath()) return fail(`No responde en ${where} y no se encontró la carpeta ComfyUI_windows_portable`, 'Instala ComfyUI portable en Documentos (o indica su carpeta en Ajustes → Imágenes), o elige Pollinations (gratis, sin instalar).');
    return fail(where ? `No responde en ${where}` : e.message, where ? `Inicia ${PROVIDER_INFO[kind]?.[provider]?.label || provider} y vuelve a comprobar.` : undefined);
  }
  return fail('Proveedor desconocido: ' + provider);
}

export async function allStatus() {
  const s = getSettings();
  const sel = { llm: s.llm_provider, image: s.image_provider, tts: s.tts_provider, music: s.music_provider || 'local' };
  const out = {};
  await Promise.all(Object.entries(sel).map(async ([kind, provider]) => {
    out[kind] = { provider, ...(PROVIDER_INFO[kind][provider] || { label: provider }), ...(await checkProvider(kind, provider)) };
  }));
  out.render = { provider: 'ffmpeg', label: 'FFmpeg', cost: 'Gratis y local', ...(await checkProvider('render', 'ffmpeg')) };
  return out;
}

/** Lista de modelos disponibles en un proveedor (para elegir en Ajustes). */
export async function listModels(provider) {
  const s = getSettings();
  if (provider === 'ollama') return ((await json('Ollama', `${s.ollama_url.replace(/\/$/, '')}/api/tags`, {}, { retries: 0, timeoutMs: 5000 })).models || []).map(m => m.name);
  if (provider === 'comfyui') return listCheckpoints();
  if (provider === 'veo') return listVeoModels();
  if (provider === 'pollinations') {
    // Modelos de imagen disponibles con la clave gratuita (excluye los «solo de pago»), del más barato al más caro.
    const r = await json('Pollinations', `${BASE_URLS.pollinations}/image/models`, {}, { retries: 0, timeoutMs: 15000 });
    return (Array.isArray(r) ? r : [])
      .filter(m => (m.category === 'image' || (m.output_modalities || []).includes('image')) && !m.paid_only)
      .sort((a, b) => Number(a.pricing?.completionImageTokens || 0) - Number(b.pricing?.completionImageTokens || 0))
      .map(m => m.aliases?.[0] || m.name);
  }
  if (provider === 'gemini' || provider === 'gemini-image') {
    const r = await json('Gemini', `${BASE_URLS.gemini}/v1beta/models?pageSize=200`, { headers: { 'x-goog-api-key': getKey('gemini') || '' } }, { retries: 0, timeoutMs: 10000 });
    const img = provider === 'gemini-image';
    return (r.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''))
      .filter(n => /^gemini/.test(n) && (img ? /image/.test(n) : !/image|tts|embedding|audio|live/.test(n)))
      .sort().reverse();
  }
  if (provider === 'groq') {
    const r = await json('Groq', `${BASE_URLS.groq}/v1/models`, { headers: { Authorization: `Bearer ${getKey('groq') || ''}` } }, { retries: 0, timeoutMs: 10000 });
    return (r.data || []).filter(m => !/whisper|tts|guard|playai|orpheus/i.test(m.id)).map(m => m.id).sort();
  }
  return [];
}
