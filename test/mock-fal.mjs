// SOLO PARA PRUEBAS: servidor local que imita la API de fal.ai (mismo formato de petición/respuesta)
// para validar la concurrencia, el orden y la galería progresiva sin gastar dinero.
// Sus tiempos NO son tiempos de fal.ai. Las imágenes son fondos de color con el número de escena.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

export function startMockFal({ port = 0, latencyMs = 1500 } = {}) {
  let active = 0, peak = 0, count = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', async () => {
      active++; peak = Math.max(peak, active); count++;
      const j = JSON.parse(body || '{}');
      const hue = (j.seed * 37 + count * 53) % 360;
      const sz = typeof j.image_size === 'string' ? (j.image_size.startsWith('portrait') ? '576x1024' : j.image_size.startsWith('square') ? '1024x1024' : '1024x576') : `${j.image_size.width}x${j.image_size.height}`;
      const { stdout: jpg } = await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `gradients=s=${sz}:c0=0x${((hue * 7919) & 0xffffff).toString(16).padStart(6, '0')}:c1=0x203040:seed=${count}`, '-frames:v', '1', '-f', 'mjpeg', '-q:v', '3', 'pipe:1'], { maxBuffer: 1 << 26, encoding: 'buffer' });
      await new Promise(r => setTimeout(r, latencyMs));
      active--;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ images: [{ url: 'data:image/jpeg;base64,' + jpg.toString('base64'), width: 1024, height: 576 }] }));
    });
  });
  return new Promise(r => srv.listen(port, '127.0.0.1', () => r({ url: `http://127.0.0.1:${srv.address().port}`, stats: () => ({ peak, count }), close: () => srv.close() })));
}
