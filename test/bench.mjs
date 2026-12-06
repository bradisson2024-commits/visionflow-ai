// Prueba de rendimiento del flujo completo: guion (IA real) → voz Kokoro (real) + imágenes en paralelo → montaje FFmpeg (real) → MP4.
// Uso: node test/bench.mjs [escenas...]            → usa el proveedor de imágenes configurado (.env)
//      MOCK_FAL=1500 node test/bench.mjs 3 5 10 20 → imágenes de un servidor LOCAL que imita la API de fal con 1,5 s de latencia
//                                                    (mide la mecánica de concurrencia; NO son tiempos de fal.ai)
import { monitorEventLoopDelay } from 'node:perf_hooks';
import fs from 'node:fs';
import { startMockFal } from './mock-fal.mjs';
process.env.DATA_DIR ||= '/tmp/vf-bench-' + Date.now();
let mock = null;
if (process.env.MOCK_FAL) { mock = await startMockFal({ latencyMs: Number(process.env.MOCK_FAL) }); process.env.FAL_BASE_URL = mock.url; process.env.FAL_KEY = 'mock'; }
const { db } = await import('../server/db.js');
const { bus } = await import('../server/bus.js');
const P = await import('../server/pipeline.js');
const K = await import('../server/tts/kokoro.js');
const { imageProvider } = await import('../server/providers/image.js');
const { probe } = await import('../server/providers/media.js');
await K.startKokoro();
db.prepare("INSERT OR IGNORE INTO users (id,email,pass,created_at) VALUES ('bench','bench@local','x',0)").run();
const sizes = process.argv.slice(2).map(Number).filter(Boolean);
const TOPICS = ['La caída del Imperio romano', 'Por qué el mar es salado', 'El misterio del Triángulo de las Bermudas', 'Cómo funciona el interés compuesto', 'La vida de los samuráis'];
const results = [];
for (const [k, n] of (sizes.length ? sizes : [3]).entries()) {
  const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
  const t0 = Date.now();
  const p = P.createProject('bench', { topic: TOPICS[k % TOPICS.length], niche: 'curiosidades', style_id: 'stickman', duration: n * 6, scene_seconds: 6, voice: 'ef_dora' });
  const firstImg = { t: null }; const imgOrder = [];
  const done = await new Promise(resolve => {
    const on = e => {
      if (e.type === 'scene' && e.scene.image_status === 'done' && !imgOrder.includes(e.scene.idx)) { imgOrder.push(e.scene.idx); firstImg.t ??= Date.now() - t0; }
      if (e.type === 'project' && ['ready', 'error', 'error_script'].includes(e.project.status)) { bus.off('p:' + p.id, on); resolve(e.project); }
    };
    bus.on('p:' + p.id, on);
  });
  lag.disable();
  const pr = P.getProject(p.id); const sc = P.getScenes(p.id);
  const T = pr.timings, script = T.script_ms;
  const dur = pr.video_path ? Number((await probe(pr.video_path)).format.duration) : 0;
  const r = {
    escenas: sc.length, proveedor: imageProvider() + (mock ? ' (simulado local)' : ''), estado: done.status,
    guion_s: +(script / 1000).toFixed(1), primer_bloque_guion_s: T.first_chunk_ms != null ? +(T.first_chunk_ms / 1000).toFixed(1) : null,
    primera_imagen_s: firstImg.t ? +(firstImg.t / 1000).toFixed(1) : null,
    imagenes_desde_guion_s: +((T.images_ms - script) / 1000).toFixed(1),
    imagen_media_s: +(sc.reduce((a, s) => a + (s.image_ms || 0), 0) / sc.length / 1000).toFixed(2),
    voz_desde_guion_s: +((T.tts_ms - script) / 1000).toFixed(1),
    voz_cpu_s: +(sc.reduce((a, s) => a + (s.audio_ms || 0), 0) / 1000).toFixed(1),
    montaje_escenas_s: +((T.segments_ms - Math.max(T.images_ms, T.tts_ms)) / 1000).toFixed(1),
    mp4_final_s: +(T.final_ms / 1000).toFixed(1),
    total_hasta_mp4_s: +(T.total_ms / 1000).toFixed(1),
    duracion_video_s: +dur.toFixed(1),
    orden_llegada_imagenes: imgOrder.join(','),
    pico_concurrencia_imagenes: mock ? mock.stats().peak : null,
    bloqueo_max_event_loop_ms: Math.round(lag.max / 1e6),
    error: pr.error,
  };
  results.push(r);
  console.log(JSON.stringify(r));
}
fs.writeFileSync(process.env.BENCH_OUT || '/tmp/vf-bench.json', JSON.stringify(results, null, 2));
mock?.close();
process.exit(0);
