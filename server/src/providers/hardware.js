// Detecta el hardware del equipo y estima qué tareas de IA local puede ejecutar.
import os from 'node:os';
import { spawnSync } from 'node:child_process';

function gpus() {
  const out = [];
  const nv = spawnSync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8' });
  if (nv.status === 0) {
    for (const line of nv.stdout.trim().split(/\r?\n/).filter(Boolean)) {
      const [name, mem] = line.split(',').map(x => x.trim());
      out.push({ name, vram_gb: +(Number(mem) / 1024).toFixed(1), nvidia: true });
    }
    return out;
  }
  if (process.platform === 'win32') {
    const ps = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json'], { encoding: 'utf8' });
    if (ps.status === 0 && ps.stdout.trim()) {
      let list = JSON.parse(ps.stdout);
      if (!Array.isArray(list)) list = [list];
      for (const g of list) out.push({ name: g.Name, vram_gb: g.AdapterRAM ? +(g.AdapterRAM / 2 ** 30).toFixed(1) : null, nvidia: /nvidia/i.test(g.Name || '') });
    }
  }
  return out;
}

export function hardwareReport() {
  const cpu = os.cpus();
  const ram = +(os.totalmem() / 2 ** 30).toFixed(1);
  const g = gpus();
  const nvidia = g.filter(x => x.nvidia).sort((a, b) => (b.vram_gb || 0) - (a.vram_gb || 0))[0];
  const vram = nvidia?.vram_gb || 0;
  const verdict = (ok, warn, text) => ({ level: ok ? 'ok' : warn ? 'warn' : 'no', text });
  return {
    cpu: cpu[0]?.model?.trim() || 'desconocido', threads: cpu.length, ram_gb: ram, gpus: g,
    tasks: {
      voice: verdict(true, false, 'Piper / Kokoro: funcionan bien en cualquier procesador.'),
      whisper: verdict(true, false, `Whisper (modelo base): ~${vram ? 'rápido' : '1–2× la duración del audio'} en este equipo.`),
      llm: verdict(ram >= 16 || vram >= 6, ram >= 8, ram >= 16 || vram >= 6 ? 'Ollama 7B: viable.' : ram >= 8 ? 'Ollama: usa un modelo pequeño (qwen2.5:3b); 7B irá muy lento. Gemini (nube, gratis con límites) es más rápido.' : 'Ollama: poca memoria; usa Gemini o Groq (nube, gratis con límites).'),
      images: verdict(vram >= 6, ram >= 8, vram >= 6 ? `ComfyUI: viable con GPU (${nvidia.name}, ${vram} GB).` : ram >= 8 ? 'ComfyUI en CPU: funciona pero lento (≈2–10 min por imagen con SD 1.5). Pollinations (nube, gratis con clave) es mucho más rápido.' : 'ComfyUI: memoria insuficiente; usa Pollinations.'),
      video: verdict(vram >= 12, vram >= 8, vram >= 12 ? `LTX-Video local: viable (${nvidia.name}, ${vram} GB).` : vram >= 8 ? `LTX-Video local: posible con modelos ligeros/fp8 (${vram} GB de VRAM), varios minutos por clip.` : 'LTX-Video local: NO viable en este equipo. Necesita una GPU NVIDIA con 8 GB de VRAM o más; en CPU tardaría horas por clip. Sin GPU, Vimo usa movimiento de cámara (zoom/paneo) sobre las imágenes.'),
    },
  };
}
