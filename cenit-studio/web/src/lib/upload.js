// Subida de vídeos por partes para Thumbnail Lab: funciona en móviles y con archivos pesados (no carga el archivo
// entero en memoria), reintenta los cortes de red y se puede cancelar o reanudar desde lo que ya recibió el servidor.
import { api, token } from './api.js';

export const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/x-m4v,video/webm,.mp4,.mov,.m4v,.webm';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Validación previa en el navegador (el servidor vuelve a comprobarlo y valida el contenido con FFprobe). */
export function checkFile(file, limits) {
  const ext = (/\.([a-z0-9]+)$/i.exec(file.name) || [])[1]?.toLowerCase();
  if (!ext || !limits.formats.includes(ext)) return `Formato no admitido («${file.name}»). Usa ${limits.formats.map((f) => f.toUpperCase()).join(', ')}.`;
  if (!file.size) return 'El archivo está vacío.';
  if (file.size > limits.maxBytes) return `El vídeo pesa ${mb(file.size)} y el límite es ${mb(limits.maxBytes)}. Expórtalo con menos calidad (p. ej. 1080p).`;
  return null;
}

export const mb = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(b > 104857600 ? 0 : 1)} MB`);

/** Duración leída del propio archivo (antes de subirlo). Algunos códecs (p. ej. HEVC en Chrome) no la exponen: null. */
export function localDuration(file) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (d) => { URL.revokeObjectURL(url); resolve(Number.isFinite(d) && d > 0 ? d : null); };
    v.preload = 'metadata';
    v.onloadedmetadata = () => done(v.duration);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    v.src = url;
  });
}

/**
 * Sube `file` al laboratorio `labId` desde el byte `from`. onProgress({sent, total, speed, eta}).
 * Devuelve el laboratorio tras validar el vídeo en el servidor.
 */
export async function uploadVideo(labId, file, { from = 0, chunk, signal, onProgress } = {}) {
  let offset = from;
  const t0 = Date.now(), start = from;
  while (offset < file.size) {
    if (signal?.aborted) throw new DOMException('Subida cancelada', 'AbortError');
    const blob = file.slice(offset, Math.min(file.size, offset + chunk));
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(`/api/miniaturas/${labId}/video?offset=${offset}`, { method: 'PUT', body: blob, signal, headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/octet-stream' } });
        const j = await res.json().catch(() => ({}));
        if (res.status === 409 && j.received != null) { offset = j.received; break; } // el servidor ya tenía más: seguimos desde ahí
        if (!res.ok) throw Object.assign(new Error(j.error || `Error ${res.status}`), { status: res.status });
        offset = j.received;
        break;
      } catch (e) {
        if (signal?.aborted || e.name === 'AbortError') throw e;
        if (e.status && e.status < 500) throw e;
        if (attempt >= 6) throw new Error(`Se perdió la conexión durante la subida (${e.message}). Vuelve a seleccionar el mismo archivo para continuar donde se quedó.`);
        await sleep(1500 * attempt);
      }
    }
    const secs = (Date.now() - t0) / 1000;
    const speed = secs > 0 ? (offset - start) / secs : 0;
    onProgress?.({ sent: offset, total: file.size, speed, eta: speed > 0 ? (file.size - offset) / speed : null });
  }
  onProgress?.({ sent: file.size, total: file.size, validating: true });
  return api(`/api/miniaturas/${labId}/video/completar`, { method: 'POST' });
}

// Archivos elegidos en la lista que se suben al abrir el laboratorio (se conservan mientras la pestaña siga abierta).
export const pendingFiles = new Map();
