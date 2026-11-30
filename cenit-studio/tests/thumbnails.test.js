// Thumbnail Lab: subida por partes de un vídeo real (FFmpeg), análisis con fotogramas y narración, investigación de
// YouTube, tres propuestas, edición y exportación 1280×720. PostgreSQL, FFmpeg y cola reales; YouTube y Gemini con dobles.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startFakes } from './fakes.js';

let app, fakes, sql, idle, u1, u2, lab;
const DB = 'cenit_thumb_test';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenit-tl-'));
const call = async (method, url, { token, body, raw, headers = {} } = {}) => {
  const r = await app.inject({ method, url, payload: raw ?? (body !== undefined ? body : undefined), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
  const json = (() => { try { return r.json(); } catch { return null; } })();
  return { status: r.statusCode, body: json, raw: r.rawPayload, headers: r.headers };
};
const ok = async (...a) => { const r = await call(...a); if (r.status >= 300) throw new Error(`${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const chunk = (id, offset, buf, token = u1.token) => call('PUT', `/api/miniaturas/${id}/video?offset=${offset}`, { token, raw: buf, headers: { 'content-type': 'application/octet-stream' } });
const multipart = (field, filename, buf, type, extra = {}) => {
  const b = '----cenit' + Date.now();
  const pre = Object.entries(extra).map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('');
  return { raw: Buffer.concat([Buffer.from(`${pre}--${b}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--\r\n`)]), headers: { 'content-type': `multipart/form-data; boundary=${b}` } };
};

// Vídeo de prueba: 24 s, imagen cambiante con un tramo negro al principio y voz simulada (tono).
const VIDEO = path.join(dir, 'Mi vídeo del faro.mp4');
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=24', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=24',
  '-vf', "drawbox=enable='lt(t,1.6)':x=0:y=0:w=iw:h=ih:color=black:t=fill", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', VIDEO]);
const NOAUDIO = path.join(dir, 'sin-audio.mov');
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=25:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', NOAUDIO]);

async function upload(file, token = u1.token, pieces = 3) {
  const buf = fs.readFileSync(file);
  const l = await ok('POST', '/api/miniaturas', { token, body: { filename: path.basename(file), size: buf.length, mime: 'video/mp4' } });
  const step = Math.ceil(buf.length / pieces);
  for (let o = 0; o < buf.length; o += step) { const r = await chunk(l.id, o, buf.subarray(o, o + step), token); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  return ok('POST', `/api/miniaturas/${l.id}/video/completar`, { token });
}

before(async () => {
  execFileSync('su', ['postgres', '-c', `dropdb --if-exists ${DB}; createdb ${DB}`]);
  fakes = await startFakes();
  Object.assign(process.env, fakes.env, { DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:5432/${DB}`, LOCAL_JWT_SECRET: 'secreto-de-pruebas', STORAGE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'cenit-tls-')), RUN_WORKER: 'false', THUMB_MAX_MB: '50' });
  ({ sql } = await import('../server/db/index.js'));
  const { migrate } = await import('../server/db/migrate.js');
  await migrate();
  ({ idle } = await import('../server/core/jobs.js'));
  await import('../server/modules/thumbnails.js');
  const { buildApp } = await import('../server/app.js');
  app = await buildApp();
  u1 = await ok('POST', '/api/auth/register', { body: { email: 'ana@ejemplo.com', password: 'clave-segura-1' } });
  u2 = await ok('POST', '/api/auth/register', { body: { email: 'luis@ejemplo.com', password: 'clave-segura-2' } });
});
after(async () => { await app?.close(); fakes?.server.close(); const { closeDb } = await import('../server/db/index.js'); await closeDb(); });

test('subida: formatos, tamaño, partes en orden, reanudación y validación con FFprobe', async () => {
  const lim = await ok('GET', '/api/miniaturas/limites', { token: u1.token });
  assert.deepEqual(lim.formats, ['mp4', 'mov', 'm4v', 'webm']);
  assert.equal(lim.maxBytes, 50 * 1024 * 1024);
  let r = await call('POST', '/api/miniaturas', { token: u1.token, body: { filename: 'video.avi', size: 1000 } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Formato no admitido.*MP4, MOV/);
  r = await call('POST', '/api/miniaturas', { token: u1.token, body: { filename: 'enorme.mp4', size: 60 * 1024 * 1024 } });
  assert.equal(r.status, 413); assert.match(r.body.error, /límite es 50 MB/);

  // Partes fuera de orden → 409 con lo recibido, para reanudar
  const buf = fs.readFileSync(VIDEO);
  const l = await ok('POST', '/api/miniaturas', { token: u1.token, body: { filename: 'Mi vídeo del faro.mp4', size: buf.length } });
  assert.equal(l.status, 'subiendo');
  await ok('PUT', `/api/miniaturas/${l.id}/video?offset=0`, { token: u1.token, raw: buf.subarray(0, 50000), headers: { 'content-type': 'application/octet-stream' } });
  r = await chunk(l.id, 0, buf.subarray(0, 50000));
  assert.equal(r.status, 409); assert.equal(r.body.received, 50000);
  r = await call('POST', `/api/miniaturas/${l.id}/video/completar`, { token: u1.token });
  assert.equal(r.status, 409, 'no se completa con datos a medias');
  assert.equal((await chunk(l.id, 50000, buf.subarray(50000), u2.token)).status, 404, 'otro usuario no puede subir a mi laboratorio');
  await ok('PUT', `/api/miniaturas/${l.id}/video?offset=50000`, { token: u1.token, raw: buf.subarray(50000), headers: { 'content-type': 'application/octet-stream' } });
  lab = await ok('POST', `/api/miniaturas/${l.id}/video/completar`, { token: u1.token });
  assert.equal(lab.status, 'subido');
  assert.ok(Math.abs(lab.video.duration - 24) < 0.5, `duración medida: ${lab.video.duration}`);
  assert.equal(lab.video.width, 1280); assert.equal(lab.video.hasAudio, true);
  assert.ok(lab.video.poster);
  // Vista previa: el vídeo se sirve con rangos a su dueño y a nadie más
  const k = encodeURIComponent(lab.video.key);
  const pv = await call('GET', `/api/archivo?key=${k}`, { token: u1.token, headers: { range: 'bytes=0-99' } });
  assert.equal(pv.status, 206); assert.equal(pv.headers['content-type'], 'video/mp4');
  assert.equal((await call('GET', `/api/archivo?key=${k}`, { token: u2.token })).status, 404);
  assert.equal((await call('GET', `/api/miniaturas/${lab.id}`, { token: u2.token })).status, 404);

  // Un archivo que no es vídeo se rechaza y se avisa
  const fake = Buffer.from('esto no es un vídeo'.repeat(100));
  const bad = await ok('POST', '/api/miniaturas', { token: u1.token, body: { filename: 'falso.mp4', size: fake.length } });
  await chunk(bad.id, 0, fake);
  r = await call('POST', `/api/miniaturas/${bad.id}/video/completar`, { token: u1.token });
  assert.equal(r.status, 422); assert.match(r.body.error, /no es un vídeo legible/);
});

test('sin análisis no hay búsqueda ni miniaturas', async () => {
  let r = await call('POST', `/api/miniaturas/${lab.id}/crear`, { token: u1.token });
  assert.equal(r.status, 400); assert.match(r.body.error, /analizar tu vídeo/);
  r = await call('POST', `/api/miniaturas/${lab.id}/investigar`, { token: u1.token });
  assert.equal(r.status, 400);
});

test('cancelar: el análisis se detiene sin perder el vídeo', async () => {
  let l = await ok('POST', `/api/miniaturas/${lab.id}/analizar`, { token: u1.token });
  assert.equal(l.status, 'analizando');
  assert.equal((await call('POST', `/api/miniaturas/${lab.id}/analizar`, { token: u1.token })).status, 409, 'no se lanza dos veces');
  assert.equal((await call('DELETE', `/api/miniaturas/${lab.id}/video`, { token: u1.token })).status, 409, 'no se borra el vídeo mientras se analiza');
  await ok('POST', `/api/miniaturas/${lab.id}/cancelar`, { token: u1.token });
  await idle();
  l = await ok('GET', `/api/miniaturas/${lab.id}`, { token: u1.token });
  assert.equal(l.status, 'subido'); assert.equal(l.analysis, null); assert.ok(l.video.duration, 'el vídeo sigue cargado');
  assert.equal(l.job.status, 'cancelado');
  assert.equal(l.error, null);
});

test('análisis real: fotogramas repartidos, narración con tiempos e informe sin inventar', { timeout: 120000 }, async () => {
  const before = (await ok('GET', '/api/me', { token: u1.token })).credits;
  await ok('POST', `/api/miniaturas/${lab.id}/analizar`, { token: u1.token });
  await idle();
  const l = await ok('GET', `/api/miniaturas/${lab.id}`, { token: u1.token });
  assert.equal(l.status, 'analizado', l.error);
  // fotogramas en orden temporal y repartidos por todo el vídeo (no sólo el principio)
  assert.equal(l.frames.length, 8);
  assert.deepEqual(l.frames.map((f) => f.t), [...l.frames.map((f) => f.t)].sort((a, b) => a - b));
  assert.ok(l.frames[0].t < 3 && l.frames.at(-1).t > 20, JSON.stringify(l.frames.map((f) => f.t)));
  assert.ok(l.frames[0].t > 1.6, 'el fotograma negro del principio se sustituye por otro del mismo tramo');
  assert.equal(fakes.calls.lastReportImages, 8, 'Gemini recibe los 8 fotogramas');
  // narración transcrita y cobertura declarada
  assert.ok(l.transcript.segments.length >= 3);
  assert.equal(l.coverage.audio.full, true);
  assert.match(l.coverage.framesNote, /8 fotogramas repartidos/);
  assert.equal(l.coverage.complete, false, 'no se finge un análisis de cada fotograma');
  // el informe no conserva lo que no existe
  const a = l.analysis;
  assert.equal(a.emocion_principal, 'misterio');
  assert.ok(!a.momentos.some((m) => /dragón/.test(m.descripcion)), 'un momento con fotograma y tiempo inexistentes se descarta');
  assert.ok(a.descartados.some((d) => /dragón/.test(d)));
  assert.ok(a.momentos.some((m) => m.fotograma == null && m.tiempo === 8.5), 'momento de la narración con tiempo real');
  assert.ok(!a.elementos.some((e) => e.nombre === 'Unicornio'), 'elemento sin fotograma ni mención se descarta');
  assert.deepEqual(a.mejor_concepto.fotogramas, [2]);
  assert.ok(!a.imagenes_representativas.some((x) => x.fotograma === 77));
  assert.equal(a.texto_recomendado.frase, '¿QUIÉN LA APAGÓ?');
  assert.deepEqual(a.busquedas_youtube, ['misterio faro abandonado', 'faro abandonado historia']);
  assert.equal(l.title, 'La luz del faro abandonado');
  const after = (await ok('GET', '/api/me', { token: u1.token })).credits;
  assert.ok(after < before, 'se cobran los créditos del análisis');
  // fotograma accesible para su dueño
  assert.equal((await call('GET', `/api/archivo?key=${encodeURIComponent(l.frames[0].key)}`, { token: u1.token })).status, 200);
});

test('vídeo sin audio: se analiza sólo con imágenes y se dice', { timeout: 60000 }, async () => {
  const l0 = await upload(NOAUDIO);
  assert.equal(l0.video.hasAudio, false);
  await ok('POST', `/api/miniaturas/${l0.id}/analizar`, { token: u1.token });
  await idle();
  const l = await ok('GET', `/api/miniaturas/${l0.id}`, { token: u1.token });
  assert.equal(l.status, 'analizado');
  assert.match(l.coverage.audioNote, /no tiene pista de audio/);
  assert.equal(l.transcript.segments.length, 0);
  await ok('DELETE', `/api/miniaturas/${l0.id}`, { token: u1.token });
  assert.equal((await call('GET', `/api/miniaturas/${l0.id}`, { token: u1.token })).status, 404);
});

test('investigación de YouTube basada en el tema del vídeo: rendimiento público y patrones', { timeout: 60000 }, async () => {
  const s0 = fakes.calls.search;
  await ok('POST', `/api/miniaturas/${lab.id}/investigar`, { token: u1.token, body: { queries: ['misterio faro abandonado', '  ', 'faro abandonado historia'] } });
  await idle();
  const l = await ok('GET', `/api/miniaturas/${lab.id}`, { token: u1.token });
  assert.equal(l.status, 'investigado', l.error);
  const R = l.research;
  assert.equal(fakes.calls.search - s0, 2, 'una búsqueda por consulta derivada del vídeo');
  assert.deepEqual(R.queries, ['misterio faro abandonado', 'faro abandonado historia']);
  assert.ok(R.references.length >= 3);
  assert.ok(R.references.every((x) => !/Volcanes|normal/.test(x.title)), 'las no relacionadas se descartan');
  assert.ok(R.discarded.length >= 1);
  assert.ok(R.references.every((x) => !x.is_short), 'mismo formato que mi vídeo (horizontal)');
  assert.ok(R.references.every((x) => x.url.startsWith('https://www.youtube.com/watch?v=') && x.thumbnail));
  assert.ok(R.references.every((x, i, a) => i === 0 || a[i - 1].score >= x.score), 'ordenadas por rendimiento público');
  assert.ok(R.references[0].why.some((w) => /vistas\/día/.test(w)));
  assert.match(R.note, /no publica el CTR/);
  // un patrón necesita al menos 2 miniaturas relacionadas; referencias inexistentes no cuentan
  assert.deepEqual(R.patterns.map((p) => p.name), ['Haz de luz en la oscuridad', 'Pregunta en mayúsculas']);
  assert.equal(R.patterns[1].frequency, 2);
  assert.ok(R.quotaUnits >= 200);
});

test('tres propuestas distintas basadas en mi vídeo + YouTube, con reintento si no cumplen', { timeout: 120000 }, async () => {
  const p0 = fakes.calls.thumbPlan || 0;
  await ok('POST', `/api/miniaturas/${lab.id}/crear`, { token: u1.token, body: { feedback: 'probar fallo de imagen' } });
  await idle();
  const l = await ok('GET', `/api/miniaturas/${lab.id}`, { token: u1.token });
  assert.equal(l.status, 'listo', l.error);
  assert.equal(fakes.calls.thumbPlan - p0, 2, 'la primera respuesta no usaba patrones en la propuesta 3 → se corrige');
  assert.deepEqual(l.proposals.map((p) => p.tipo), ['curiosidad', 'emocion', 'patron']);
  assert.deepEqual(l.proposals.map((p) => p.label), ['Máxima curiosidad', 'Máximo impacto emocional', 'Concepto visual ganador']);
  for (const p of l.proposals) {
    assert.ok(p.frameRefs.length >= 1, 'cada propuesta cita un fotograma real');
    assert.ok(l.frames.some((f) => f.key === p.frameRefs[0].key));
    assert.ok(p.image.key && p.concept && p.why && p.differences);
  }
  assert.deepEqual(l.proposals[2].patterns, ['P1', 'P2']);
  assert.equal(l.proposals[2].patternRefs[0].name, 'Haz de luz en la oscuridad');
  assert.equal(l.proposals[0].image.source, 'ia');
  assert.equal(l.proposals[1].image.source, 'fotograma', 'si la IA de imágenes falla se usa un fotograma real, y se dice');
  assert.match(l.proposals[1].image.note, /no estuvo disponible/);
  // las imágenes son 1280×720
  const { probe } = await import('../server/services/ffmpeg.js');
  const { localPath } = await import('../server/core/storage.js');
  for (const p of l.proposals) { const s = (await probe(await localPath(p.image.key))).streams[0]; assert.deepEqual([s.width, s.height], [1280, 720]); }
  // reintentar sólo una imagen con IA
  const l2 = await ok('POST', `/api/miniaturas/${lab.id}/propuestas/1/imagen`, { token: u1.token, body: { mode: 'ia' } });
  assert.notEqual(l2.proposals[0].image.key, l.proposals[0].image.key);
  const l3 = await ok('POST', `/api/miniaturas/${lab.id}/propuestas/3/imagen`, { token: u1.token, body: { mode: 'fotograma', frame: 5 } });
  assert.equal(l3.proposals[2].image.frame, 5);
});

test('volver a generar, seleccionar, editar y descargar a 1280×720', { timeout: 120000 }, async () => {
  const prev = (await ok('GET', `/api/miniaturas/${lab.id}`, { token: u1.token })).proposals;
  await ok('POST', `/api/miniaturas/${lab.id}/crear`, { token: u1.token });
  await idle();
  let l = await ok('GET', `/api/miniaturas/${lab.id}`, { token: u1.token });
  assert.equal(l.proposals.length, 3);
  assert.notEqual(l.proposals[0].image.key, prev[0].image.key, 'propuestas nuevas');
  assert.equal((await call('POST', `/api/miniaturas/${lab.id}/final`, { token: u1.token, ...multipart('file', 'x.png', Buffer.from('x'), 'image/png') })).status, 400, 'sin propuesta elegida');
  l = await ok('PATCH', `/api/miniaturas/${lab.id}`, { token: u1.token, body: { selected: 2 } });
  assert.equal(l.selected, 2);
  // el lienzo del navegador envía su PNG (aquí, uno de otro tamaño: se ajusta a 1280×720)
  const png = path.join(dir, 'lienzo.png');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080', '-frames:v', '1', png]);
  const f = await ok('POST', `/api/miniaturas/${lab.id}/final`, { token: u1.token, ...multipart('file', 'miniatura.png', fs.readFileSync(png), 'image/png', { edit: JSON.stringify({ text: '¿QUIÉN LA APAGÓ?' }) }) });
  assert.deepEqual([f.width, f.height], [1280, 720]);
  assert.ok(f.bytes <= 2 * 1024 * 1024, 'por debajo del límite de 2 MB de YouTube');
  assert.equal(f.edit.text, '¿QUIÉN LA APAGÓ?');
  const dl = await call('GET', `/api/archivo?key=${encodeURIComponent(f.key)}&descargar=1`, { token: u1.token });
  assert.equal(dl.status, 200); assert.match(dl.headers['content-disposition'], /attachment/);
  const list = await ok('GET', '/api/miniaturas', { token: u1.token });
  assert.ok(list.some((x) => x.id === lab.id && x.final_key === f.key));
  assert.equal((await ok('GET', '/api/miniaturas', { token: u2.token })).length, 0);
});

test('cambiar el vídeo reinicia el laboratorio y borra lo anterior', async () => {
  const buf = fs.readFileSync(NOAUDIO);
  const l = await ok('POST', `/api/miniaturas/${lab.id}/video`, { token: u1.token, body: { filename: 'otro.mov', size: buf.length } });
  assert.equal(l.status, 'subiendo'); assert.equal(l.analysis, null); assert.equal(l.proposals.length, 0);
  await chunk(lab.id, 0, buf);
  const done = await ok('POST', `/api/miniaturas/${lab.id}/video/completar`, { token: u1.token });
  assert.equal(done.video.filename, 'otro.mov'); assert.equal(done.status, 'subido');
  await ok('DELETE', `/api/miniaturas/${lab.id}/video`, { token: u1.token });
  assert.equal((await ok('GET', `/api/miniaturas/${lab.id}`, { token: u1.token })).video.duration, undefined);
});

test('si Cénit se cierra a mitad de un análisis, al reiniciar se puede reintentar enseguida', async () => {
  const l0 = await upload(NOAUDIO);
  const { recoverInterrupted } = await import('../server/modules/thumbnails.js');
  const [j] = await sql`insert into jobs(owner_id, kind, payload, status, locked_at) values (${l0.owner_id}, 'miniatura.analizar', ${sql.json({ labId: l0.id })}, 'en_curso', now()) returning id`;
  await sql`update thumb_labs set status = 'analizando', job_id = ${j.id} where id = ${l0.id}`;
  assert.equal(await recoverInterrupted(), 1);
  const l = await ok('GET', `/api/miniaturas/${l0.id}`, { token: u1.token });
  assert.equal(l.status, 'subido', 'vuelve a «vídeo cargado» y no se queda en «analizando»');
  assert.match(l.error, /se cerró antes de terminar/);
  assert.ok(l.video.duration, 'el vídeo se conserva');
  assert.equal(l.job.status, 'error');
  await ok('POST', `/api/miniaturas/${l0.id}/analizar`, { token: u1.token });
  await idle();
  assert.equal((await ok('GET', `/api/miniaturas/${l0.id}`, { token: u1.token })).status, 'analizado', 'se puede reintentar');
});

test('vídeos largos: la narración se reparte en tramos de 2 min y los límites se respetan', async () => {
  const { audioPlan, framePlan } = await import('../server/modules/thumbnails.js');
  const p = audioPlan(525, 60);
  assert.equal(p.full, true);
  assert.equal(p.windows.length, 5);
  assert.deepEqual(p.windows.at(-1), [480, 525]);
  const long = audioPlan(3 * 3600, 60);
  assert.equal(long.full, false, 'un vídeo de 3 h con límite de 60 min se transcribe por tramos repartidos y se declara');
  assert.equal(long.windows.length, 30);
  assert.ok(long.windows.at(-1)[1] <= 3 * 3600 + 1);
  assert.equal(framePlan(525).n, 35);
});
