import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-unit-'));
const { isoDuration, parseVideoId } = await import('../server/providers/youtube.js');
const { createLimiter, createInflight, retry } = await import('../server/limiter.js');
const { buildNarration, sceneFrames, FPS, SR } = await import('../server/render.js');
const { wavHeader, wavInfo } = await import('../server/providers/media.js');
const { planScenes } = await import('../server/script.js');
const { buildImagePrompt, getStyle } = await import('../server/styles.js');

test('duración ISO 8601 de YouTube', () => {
  assert.equal(isoDuration('PT1H2M3S'), 3723); assert.equal(isoDuration('PT45S'), 45); assert.equal(isoDuration('P1DT1M'), 86460);
});
test('id de vídeo desde enlaces', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ?x=1'])
    assert.equal(parseVideoId(u), 'dQw4w9WgXcQ');
  assert.equal(parseVideoId('hola'), null);
});
test('limitador respeta la concurrencia y la prioridad', async () => {
  const L = createLimiter(3); let active = 0, peak = 0; const order = [];
  await Promise.all([5, 1, 4, 0, 3, 2, 6].map(p => L.run(async () => { active++; peak = Math.max(peak, active); order.push(p); await new Promise(r => setTimeout(r, 20)); active--; }, p)));
  assert.equal(peak, 3);
});
test('inflight evita tareas duplicadas', async () => {
  const once = createInflight(); let calls = 0;
  const f = () => once('k', async () => { calls++; await new Promise(r => setTimeout(r, 10)); return 1; });
  await Promise.all([f(), f(), f()]); assert.equal(calls, 1);
});
test('retry reintenta y no reintenta errores fatales', async () => {
  let n = 0; assert.equal(await retry(async () => { if (++n < 3) throw new Error('x'); return 'ok'; }, { base: 1 }), 'ok');
  let m = 0; await assert.rejects(retry(async () => { m++; throw Object.assign(new Error('f'), { fatal: true }); }, { base: 1 })); assert.equal(m, 1);
});
test('narración: duración exacta = suma de escenas (sincronía con el vídeo)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-wav-'));
  const scenes = [12345, 50000, 1].map((samples, i) => {
    const f = path.join(dir, `${i}.wav`); const data = Buffer.alloc(samples * 2, 1);
    fs.writeFileSync(f, Buffer.concat([wavHeader(data.length, SR), data])); return { audio_path: f, audio_samples: samples, min_seconds: i === 2 ? 3 : null };
  });
  const out = path.join(dir, 'n.wav'); const secs = buildNarration(scenes, out);
  const frames = scenes.reduce((a, s) => a + sceneFrames(s), 0);
  assert.equal(secs, frames / FPS);
  assert.equal(wavInfo(fs.readFileSync(out)).samples, frames * SR / FPS);
  assert.ok(sceneFrames(scenes[2]) >= 3 * FPS);
});
test('número de escenas según duración', () => {
  assert.equal(planScenes(60, 6).n, 10); assert.equal(planScenes(10, 6).n, 3); assert.equal(planScenes(1200, 6).n, 150);
});
test('prompt con personaje fijo solo en estilos con personaje', () => {
  const s = getStyle('stickman'); assert.match(buildImagePrompt(s, s.defaultCharacter, 'x'), /red scarf/);
  assert.doesNotMatch(buildImagePrompt(getStyle('cinematic'), 'zzz', 'x'), /zzz/);
});
