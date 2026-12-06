import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-unit-'));
process.env.YOUTUBE_API_KEY = 'test-key';
const { isoDuration, parseVideoId, findChannels, findViralVideos } = await import('../server/providers/youtube.js');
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

// Respuestas con la forma exacta de YouTube Data API v3 (search.list, videos.list, channels.list)
const daysAgo = d => new Date(Date.now() - d * 86400e3).toISOString();
const FIX = {
  search: { items: [{ id: { kind: 'youtube#video', videoId: 'vidAAAAAAA1' } }, { id: { kind: 'youtube#video', videoId: 'vidBBBBBBB2' } }, { id: { kind: 'youtube#video', videoId: 'vidCCCCCCC3' } }] },
  videos: { items: [
    { id: 'vidAAAAAAA1', snippet: { title: 'Roma cayó así', channelId: 'UCnew', channelTitle: 'Nuevo Canal', publishedAt: daysAgo(10), thumbnails: { high: { url: 'x' } }, defaultAudioLanguage: 'es' }, statistics: { viewCount: '900000', likeCount: '40000', commentCount: '1200' }, contentDetails: { duration: 'PT8M12S' } },
    { id: 'vidBBBBBBB2', snippet: { title: 'Historia antigua', channelId: 'UCbig', channelTitle: 'Canal Grande', publishedAt: daysAgo(20), thumbnails: { high: { url: 'y' } } }, statistics: { viewCount: '300000' }, contentDetails: { duration: 'PT20M' } },
    { id: 'vidCCCCCCC3', snippet: { title: 'Vídeo pequeño', channelId: 'UCnew', channelTitle: 'Nuevo Canal', publishedAt: daysAgo(5), thumbnails: { high: { url: 'z' } } }, statistics: { viewCount: '5000' }, contentDetails: { duration: 'PT45S' } },
  ] },
  channels: { items: [
    { id: 'UCnew', snippet: { title: 'Nuevo Canal', publishedAt: daysAgo(120), country: 'MX', thumbnails: { medium: { url: 'a' } } }, statistics: { subscriberCount: '12000', viewCount: '2500000', videoCount: '14', hiddenSubscriberCount: false } },
    { id: 'UCbig', snippet: { title: 'Canal Grande', publishedAt: daysAgo(3000) }, statistics: { subscriberCount: '2000000', viewCount: '900000000', videoCount: '900', hiddenSubscriberCount: false } },
  ] },
};
function mockYouTube() {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opt) => {
    const u = new URL(url); calls.push(u.pathname.split('/').pop());
    assert.equal(opt.headers['x-goog-api-key'], 'test-key');
    return new Response(JSON.stringify(FIX[u.pathname.split('/').pop()]), { status: 200 });
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}
test('buscador de canales: filtra, puntúa canales jóvenes y no afirma monetización', async () => {
  const m = mockYouTube();
  try {
    const res = await findChannels({ q: 'historia', maxSubs: 500000, pages: 1 });
    assert.equal(res.length, 1, 'el canal de 2 M se excluye por máx. suscriptores');
    const c = res[0];
    assert.equal(c.id, 'UCnew'); assert.equal(c.ageDays, 120); assert.equal(c.viewsPerSub, 208);
    assert.equal(c.topVideos[0].id, 'vidAAAAAAA1');
    assert.equal(c.monetization.confirmed, false);
    assert.match(c.monetization.note, /no publica/);
    assert.ok(c.score > 50 && c.insights.length >= 2);
    const n = m.calls.length;
    await findChannels({ q: 'historia', maxSubs: 500000, pages: 1 });
    assert.equal(m.calls.length, n, 'la segunda búsqueda sale de caché (sin gastar cuota)');
  } finally { m.restore(); }
});
test('buscador de vídeos virales: mínimo de vistas, canal pequeño creciendo, orden por vistas/día', async () => {
  const m = mockYouTube();
  try {
    const v = await findViralVideos({ q: 'roma', minViews: 10000, range: '7d' });
    assert.deepEqual(v.map(x => x.id), ['vidAAAAAAA1', 'vidBBBBBBB2']);
    assert.equal(v[0].duration, 492); assert.equal(v[0].channelSubs, 12000);
    assert.equal(v[0].smallChannelViral, true); assert.equal(v[1].smallChannelViral, false);
  } finally { m.restore(); }
});

test('subtítulos: bloques cortos, tiempos dentro de la voz y SRT válido', async () => {
  const { chunkText, sceneCues, toSrt } = await import('../server/subtitles.js');
  const text = 'Hace dos mil años, los romanos movían agua durante kilómetros sin bombas, usando únicamente gravedad.';
  const chunks = chunkText(text, 7);
  assert.equal(chunks.join(' '), text.replace(/\s+/g, ' '));
  assert.ok(chunks.every(c => c.split(' ').length <= 9 && !/ sin$/.test(c)));
  const cues = sceneCues(text, 0.12, 6, false);
  assert.equal(cues[0].start, 0.12);
  assert.ok(Math.abs(cues.at(-1).end - 6.12) < 1e-9);
  assert.match(toSrt(cues), /^1\n00:00:00,120 --> 00:00:0\d,\d{3}\nHace dos mil años,/);
});

test('SEO: capítulos que cumplen las reglas de YouTube', async () => {
  const { pickChapters } = await import('../server/publish.js');
  const starts = [0, 7.9, 14.2, 21, 28];
  const raw = [1, 2, 3, 4, 5].map(n => ({ scene: n, title: 'C' + n }));
  assert.deepEqual(pickChapters(raw, starts, 35).map(c => c.at), []); // 0, 14.2 y 28 dejaría el último con 7 s → menos de 3 válidos
  assert.deepEqual(pickChapters(raw, starts, 45).map(c => c.at), [0, 14.2, 28]);
  assert.deepEqual(pickChapters(raw, starts, 25), []); // vídeo < 30 s
});
