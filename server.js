import 'dotenv/config';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config, modeloTextoActual } from './lib/ai.js';
import { radarBrasil, analizarPagina, replicarDescripcion, bonosOrigen } from './lib/radar.js';
import { proponerAngulos, construirEbook, crearBonos, crearPaginaVenta, plan } from './lib/ebook.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SALIDA = path.join(__dirname, 'salida');
await fs.mkdir(SALIDA, { recursive: true });

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/salida', express.static(SALIDA));

const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
};

// ---------- Trabajos (un ebook = un trabajo) ----------
const jobs = new Map();

function crearJob(input) {
  const id = new Date().toISOString().slice(0, 10) + '-' + crypto.randomBytes(3).toString('hex');
  const job = {
    id, input, dir: path.join(SALIDA, id), data: {}, eventos: [], clientes: new Set(),
    estado: 'trabajando', cancelado: false, _portada: null,
    emit(ev) {
      const e = { ...ev, t: Date.now() };
      this.eventos.push(e);
      for (const res of this.clientes) res.write(`data: ${JSON.stringify(e)}\n\n`);
    },
    esperarPortada() {
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(1), 10 * 60 * 1000);
        this._portada = (n) => { clearTimeout(timer); resolve(n); };
      });
    },
    public() { return { id: this.id, input: this.input, estado: this.estado, data: this.data }; },
  };
  jobs.set(id, job);
  return job;
}

async function cargarJob(id) {
  if (jobs.has(id)) return jobs.get(id);
  if (!/^[\w-]+$/.test(id)) return null;
  try {
    const s = JSON.parse(await fs.readFile(path.join(SALIDA, id, 'estado.json'), 'utf8'));
    const job = crearJob(s.input);
    jobs.delete(job.id);
    Object.assign(job, { id, dir: path.join(SALIDA, id), data: s.data, estado: s.estado });
    jobs.set(id, job);
    return job;
  } catch { return null; }
}

// ---------- API ----------
app.get('/api/estado', (req, res) => res.json({ demo: config.demo, modelo: modeloTextoActual(), imagenes: process.env.IMAGE_PROVIDER || 'gemini' }));

app.post('/api/radar', wrap((req) => radarBrasil(req.body)));
app.post('/api/analizar', wrap((req) => analizarPagina(req.body)));
app.post('/api/replicar', wrap(async (req) => ({ descripcion: replicarDescripcion(req.body), bonos: bonosOrigen(req.body) })));
app.post('/api/angulos', wrap(async (req) => ({ angulos: await proponerAngulos(req.body) })));
app.get('/api/plan', (req, res) => res.json(plan(req.query.paginas)));

app.post('/api/ebooks', wrap(async (req) => {
  const b = req.body;
  if (!b.titulo) throw new Error('Falta el título');
  const job = crearJob(b);
  await fs.mkdir(job.dir, { recursive: true });
  construirEbook(job)
    .then(() => { job.estado = 'listo'; job.emit({ paso: 'fin', estado: 'hecho', data: job.data }); })
    .catch((e) => { job.estado = 'error'; job.emit({ paso: 'error', estado: 'error', mensaje: e.message }); console.error(e); })
    .finally(() => fs.writeFile(path.join(job.dir, 'estado.json'), JSON.stringify(job.public(), null, 2)).catch(() => {}));
  return { id: job.id };
}));

app.get('/api/ebooks', wrap(async () => {
  const dirs = (await fs.readdir(SALIDA)).sort().reverse();
  const lista = [];
  for (const d of dirs) {
    try {
      const s = JSON.parse(await fs.readFile(path.join(SALIDA, d, 'estado.json'), 'utf8'));
      lista.push({ id: d, titulo: s.data.titulo || s.input.titulo, categoria: s.data.categoria || '', estado: s.estado, pdf: s.data.pdf, portada: s.data.portadas?.find((p) => p.diseno === s.data.portadaElegida)?.preview });
    } catch {}
  }
  return lista;
}));

app.get('/api/ebooks/:id', wrap(async (req) => {
  const job = await cargarJob(req.params.id);
  if (!job) throw new Error('No existe');
  return job.public();
}));

app.get('/api/ebooks/:id/eventos', async (req, res) => {
  const job = await cargarJob(req.params.id);
  if (!job) return res.status(404).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  for (const e of job.eventos) res.write(`data: ${JSON.stringify(e)}\n\n`);
  job.clientes.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); job.clientes.delete(res); });
});

app.post('/api/ebooks/:id/portada', wrap(async (req) => {
  const job = await cargarJob(req.params.id);
  if (!job?._portada) throw new Error('Este ebook no está esperando portada');
  job._portada(Number(req.body.diseno) || 1);
  return { ok: true };
}));

// Portada propia (por ejemplo, hecha gratis en la app de Gemini): se sube la imagen y se usa como diseño 4.
app.post('/api/ebooks/:id/portada-subida', express.raw({ type: 'image/*', limit: '20mb' }), wrap(async (req) => {
  const job = await cargarJob(req.params.id);
  if (!job) throw new Error('No existe');
  const tipo = req.headers['content-type'] || '';
  const ext = tipo.includes('png') ? 'png' : tipo.includes('webp') ? 'webp' : 'jpg';
  if (!req.body?.length) throw new Error('No llegó la imagen');
  const file = `portada_propia_${Date.now()}.${ext}`;
  await fs.writeFile(path.join(job.dir, file), req.body);
  const portada = { diseno: 4, imagen: file, preview: file, propia: true };
  job.data.portadas = (job.data.portadas || []).filter((p) => p.diseno !== 4).concat(portada);
  job.data.portadaElegida = 4;
  if (job._portada) job._portada(4);
  else if (job.data.pdf) {
    // Ebook ya terminado: se vuelve a montar el PDF con la portada nueva.
    const { renderEbookPDF } = await import('./lib/pdf.js');
    const r = await renderEbookPDF(job.dir, job.data);
    job.data.totalPaginas = r.paginas;
  }
  await fs.writeFile(path.join(job.dir, 'estado.json'), JSON.stringify(job.public(), null, 2));
  return { portada };
}));

// Cambiar la foto de un capítulo por una propia (por ejemplo, creada en Flow) y volver a montar el PDF
app.post('/api/ebooks/:id/capitulo/:n/imagen', express.raw({ type: 'image/*', limit: '20mb' }), wrap(async (req) => {
  const job = await cargarJob(req.params.id);
  const n = Number(req.params.n);
  const cap = job?.data?.capitulos?.[n];
  if (!cap) throw new Error('Ese capítulo no existe');
  if (!req.body?.length) throw new Error('No llegó la imagen');
  const tipo = req.headers['content-type'] || '';
  const ext = tipo.includes('png') ? 'png' : tipo.includes('webp') ? 'webp' : 'jpg';
  cap.imagen = `cap${n + 1}_propia_${Date.now()}.${ext}`;
  await fs.writeFile(path.join(job.dir, cap.imagen), req.body);
  if (job.data.pdf) {
    const { renderEbookPDF } = await import('./lib/pdf.js');
    const r = await renderEbookPDF(job.dir, job.data);
    job.data.totalPaginas = r.paginas;
  }
  await fs.writeFile(path.join(job.dir, 'estado.json'), JSON.stringify(job.public(), null, 2));
  return { imagen: cap.imagen };
}));

app.post('/api/ebooks/:id/cancelar', wrap(async (req) => {
  const job = await cargarJob(req.params.id);
  if (job) { job.cancelado = true; job._portada?.(1); }
  return { ok: true };
}));

app.post('/api/ebooks/:id/bonos', wrap(async (req) => {
  const job = await cargarJob(req.params.id);
  if (!job?.data?.capitulos) throw new Error('El ebook aún no está listo');
  return { bonos: await crearBonos(job) };
}));

app.post('/api/ebooks/:id/venta', wrap(async (req) => {
  const job = await cargarJob(req.params.id);
  if (!job?.data?.capitulos) throw new Error('El ebook aún no está listo');
  return { pagina: await crearPaginaVenta(job, req.body) };
}));

const PORT = Number(process.env.PORT) || 3210;
app.listen(PORT, () => {
  console.log(`\n  VisionFlow listo en  http://localhost:${PORT}`);
  console.log(config.demo
    ? '  MODO DEMO: sin GEMINI_API_KEY. Copie .env.example a .env y ponga su clave gratuita.\n'
    : `  Gemini activo (${config.textModel}).\n`);
});
