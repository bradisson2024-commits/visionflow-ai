import { startMockFal } from './mock-fal.mjs';
process.env.DATA_DIR = process.env.DATA_DIR || '/tmp/claude-0/s/712674275736/scratchpad/data-smoke';
let mock = null;
if (process.env.MOCK_FAL) { mock = await startMockFal({ latencyMs: Number(process.env.MOCK_FAL) }); process.env.FAL_BASE_URL = mock.url; process.env.FAL_KEY = 'test'; }
const { db } = await import('../server/db.js');
const { bus } = await import('../server/bus.js');
const P = await import('../server/pipeline.js');
const K = await import('../server/tts/kokoro.js'); await K.startKokoro();
db.prepare("INSERT OR IGNORE INTO users (id,email,pass,created_at) VALUES ('u1','t@t','x',0)").run();
const n = Number(process.argv[2] || 3);
const t0 = Date.now();
const p = P.createProject('u1', { topic: process.argv[3] || 'Cómo se construyeron las pirámides de Egipto', niche: 'historia', style_id: process.argv[4] || 'stickman', duration: n * 6, scene_seconds: 6, voice: 'em_alex' });
bus.on('p:' + p.id, e => {
  const t = ((Date.now() - t0) / 1000).toFixed(1);
  if (e.type === 'scene') console.log(t, 'scene', e.scene.idx, 'img', e.scene.image_status, e.scene.image_ms ?? '', 'aud', e.scene.audio_status, e.scene.segment ? 'SEG' : '');
  if (e.type === 'log') console.log(t, 'log', e.msg);
  if (e.type === 'project') console.log(t, 'project', e.project.status, e.project.error || '');
  if (e.type === 'project' && ['ready', 'error', 'error_script'].includes(e.project.status)) {
    const pr = P.getProject(p.id); console.log('TIMINGS', JSON.stringify(pr.timings), pr.video_path, mock ? JSON.stringify(mock.stats()) : ''); setTimeout(() => process.exit(0), 300);
  }
});
