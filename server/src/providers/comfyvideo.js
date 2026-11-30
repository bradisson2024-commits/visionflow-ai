// GRATIS Y LOCAL: animación de escenas con LTX-Video en ComfyUI (imagen → video).
//
// LTX-Video (Lightricks) es un modelo abierto de video que ComfyUI ejecuta con sus nodos
// nativos (LTXVImgToVideo, LTXVConditioning, LTXVScheduler…). Necesita:
//   - ComfyUI/models/checkpoints: un checkpoint de LTX-Video (p. ej. ltx-video-2b-v0.9.x…safetensors)
//   - ComfyUI/models/text_encoders (o clip): el codificador T5 (p. ej. t5xxl_fp8_e4m3fn.safetensors)
//   - Una tarjeta gráfica NVIDIA con ~8 GB de VRAM o más. En CPU no es viable (horas por clip).
// Antes de enviar el flujo, Vimo consulta /object_info de TU ComfyUI: comprueba que existen
// los nodos y los modelos, y completa las entradas que cambien entre versiones con sus valores
// por defecto. Si algo falta, lo dice claramente.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSettings } from '../settings.js';
import { json, buffer, request, ProviderError } from './http.js';
import { ensureComfyRunning } from './comfyui.js';

const base = () => getSettings().comfyui_url.replace(/\/$/, '');

async function objectInfo(signal) {
  return json('ComfyUI', `${base()}/object_info`, {}, { signal, retries: 1, timeoutMs: 30000 });
}

function choices(info, cls, input) {
  const spec = info[cls]?.input?.required?.[input] || info[cls]?.input?.optional?.[input];
  return Array.isArray(spec?.[0]) ? spec[0] : [];
}

/** Modelos de LTX-Video y codificadores T5 instalados en ComfyUI. */
export async function ltxModels() {
  const info = await objectInfo();
  const ckpts = choices(info, 'CheckpointLoaderSimple', 'ckpt_name').filter(n => /ltx/i.test(n));
  const clips = choices(info, 'CLIPLoader', 'clip_name').filter(n => /t5/i.test(n));
  const nodes = ['LTXVImgToVideo', 'LTXVConditioning', 'LTXVScheduler'].filter(n => !info[n]);
  return { ckpts, clips, missing_nodes: nodes };
}

function ltxWorkflow({ ckpt, clip, image, prompt, negative, width, height, frames, fps, seed, steps }) {
  return {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'ltxv' } },
    3: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    4: { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['2', 0] } },
    5: { class_type: 'LoadImage', inputs: { image } },
    6: { class_type: 'LTXVImgToVideo', inputs: { positive: ['3', 0], negative: ['4', 0], vae: ['1', 2], image: ['5', 0], width, height, length: frames, batch_size: 1 } },
    7: { class_type: 'LTXVConditioning', inputs: { positive: ['6', 0], negative: ['6', 1], frame_rate: fps } },
    8: { class_type: 'LTXVScheduler', inputs: { steps, max_shift: 2.05, base_shift: 0.95, stretch: true, terminal: 0.1, latent: ['6', 2] } },
    9: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    10: { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    11: { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['7', 0], negative: ['7', 1], cfg: 3 } },
    12: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['10', 0], guider: ['11', 0], sampler: ['9', 0], sigmas: ['8', 0], latent_image: ['6', 2] } },
    13: { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['1', 2] } },
    14: { class_type: 'SaveWEBM', inputs: { images: ['13', 0], filename_prefix: 'vimo_anim', codec: 'vp9', fps, crf: 28 } },
  };
}

/** Ajusta el flujo a la versión instalada: nodos inexistentes → error claro; entradas nuevas → valor por defecto. */
function adapt(wf, info) {
  const missing = [...new Set(Object.values(wf).map(n => n.class_type).filter(c => !info[c]))];
  if (missing.length) throw new ProviderError('ComfyUI', 0, `faltan nodos de video en tu ComfyUI: ${missing.join(', ')}. Actualiza ComfyUI (update/update_comfyui.bat) para tener los nodos de LTX-Video.`);
  for (const node of Object.values(wf)) {
    const req = info[node.class_type]?.input?.required || {};
    for (const [name, spec] of Object.entries(req)) {
      if (name in node.inputs) continue;
      const opts = spec?.[1] || {};
      if ('default' in opts) node.inputs[name] = opts.default;
      else if (Array.isArray(spec?.[0]) && spec[0].length) node.inputs[name] = spec[0][0];
    }
  }
  return wf;
}

function fill(node, vars) {
  if (Array.isArray(node)) return node.map(n => fill(n, vars));
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v, vars)]));
  if (typeof node === 'string') {
    const exact = node.match(/^\{\{(\w+)\}\}$/);
    if (exact && exact[1] in vars) return vars[exact[1]];
    return node.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  }
  return node;
}

/** Anima una imagen con LTX-Video en ComfyUI y guarda el MP4 en outPath. */
export async function animateLocal({ image, prompt, aspect = '16:9', outPath, seed = 1, signal, onProgress }) {
  const s = getSettings();
  await ensureComfyRunning({ onProgress });
  const info = await objectInfo(signal);
  const [w, h] = aspect === '9:16' ? [480, 832] : aspect === '1:1' ? [640, 640] : [832, 480]; // múltiplos de 32 (requisito de LTX)
  const fps = 24;
  const frames = Math.max(9, Math.round((Number(s.ltx_seconds) || 4) * fps / 8) * 8 + 1); // LTX: 8n+1 fotogramas
  // Subir la imagen de la escena a ComfyUI.
  const fd = new FormData();
  const name = `vimo_scene_${crypto.createHash('md5').update(fs.readFileSync(image)).digest('hex').slice(0, 12)}${path.extname(image) || '.png'}`;
  fd.append('image', new Blob([fs.readFileSync(image)], { type: 'image/png' }), name);
  fd.append('overwrite', 'true');
  const up = await json('ComfyUI', `${base()}/upload/image`, { method: 'POST', body: fd }, { signal, retries: 1 });
  const uploaded = up.subfolder ? `${up.subfolder}/${up.name}` : up.name;
  const negative = 'worst quality, inconsistent motion, blurry, jittery, distorted, deformed, morphing, text, watermark';

  let wf;
  const custom = s.comfyui_video_workflow?.trim();
  if (custom) {
    let tpl;
    try { tpl = JSON.parse(custom); } catch { throw new ProviderError('ComfyUI', 0, 'el flujo de video personalizado no es JSON válido (expórtalo con «Save (API Format)»).'); }
    wf = adapt(fill(tpl, { image: uploaded, prompt, negative, width: w, height: h, frames, fps, seed }), info);
  } else {
    const ckpts = choices(info, 'CheckpointLoaderSimple', 'ckpt_name');
    const clips = choices(info, 'CLIPLoader', 'clip_name');
    const ckpt = s.comfyui_video_ckpt || ckpts.find(n => /ltx/i.test(n));
    const clip = s.comfyui_video_clip || clips.find(n => /t5/i.test(n));
    if (!ckpt) throw new ProviderError('ComfyUI', 0, 'no hay ningún modelo de LTX-Video. Descarga un checkpoint de LTX-Video (ej. «ltx-video-2b-v0.9.5.safetensors» de huggingface.co/Lightricks/LTX-Video) a ComfyUI/models/checkpoints.');
    if (!clip) throw new ProviderError('ComfyUI', 0, 'falta el codificador de texto T5. Descarga «t5xxl_fp8_e4m3fn.safetensors» (huggingface.co/comfyanonymous/flux_text_encoders) a ComfyUI/models/text_encoders.');
    wf = adapt(ltxWorkflow({ ckpt, clip, image: uploaded, prompt, negative, width: w, height: h, frames, fps, seed, steps: Number(s.ltx_steps) || 25 }), info);
  }

  const q = await json('ComfyUI', `${base()}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: wf, client_id: 'vimo-' + crypto.randomUUID() }) }, { signal, retries: 1 })
    .catch(e => { throw e.status === 400 ? new ProviderError('ComfyUI', 400, `el flujo de video fue rechazado: ${e.message.replace(/^ComfyUI: /, '')}`) : e; });
  const id = q.prompt_id;
  const t0 = Date.now();
  for (;;) {
    if (signal?.aborted) { await request('ComfyUI', `${base()}/interrupt`, { method: 'POST' }, { retries: 0 }).catch(() => {}); throw signal.reason || new Error('Cancelado'); }
    await new Promise(r => setTimeout(r, 2000));
    const hist = await json('ComfyUI', `${base()}/history/${id}`, {}, { signal, retries: 2 });
    const entry = hist[id];
    if (entry) {
      if (entry.status?.status_str === 'error') {
        const m = (entry.status.messages || []).find(x => x[0] === 'execution_error')?.[1];
        const msg = m?.exception_message || 'ver la consola de ComfyUI';
        throw new ProviderError('ComfyUI', 0, /out of memory|CUDA|allocate/i.test(msg) ? `sin memoria de video suficiente para LTX-Video (${msg.slice(0, 120)}). Necesita una GPU NVIDIA con ~8 GB o más.` : `error al animar: ${msg}`);
      }
      const files = Object.values(entry.outputs || {}).flatMap(o => [...(o.images || []), ...(o.gifs || []), ...(o.videos || [])]);
      const f = files.find(x => /\.(webm|mp4|webp|gif)$/i.test(x.filename)) || files[0];
      if (f) {
        const qs = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' });
        const tmp = outPath + path.extname(f.filename);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(tmp, await buffer('ComfyUI', `${base()}/view?${qs}`, {}, { signal, retries: 2 }));
        return tmp; // el montaje con FFmpeg acepta webm/mp4
      }
      if (entry.status?.completed) throw new ProviderError('ComfyUI', 0, 'el flujo de video terminó sin archivo de salida.');
    } else onProgress?.(`LTX-Video en ComfyUI… (${Math.round((Date.now() - t0) / 1000)} s)`);
    if (Date.now() - t0 > 3 * 60 * 60_000) throw new ProviderError('ComfyUI', 0, 'la animación tardó más de 3 horas.');
  }
}
