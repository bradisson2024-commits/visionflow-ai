// Cenit Studio — servidor (API + interfaz + trabajador de la cola + planificador semanal).
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { buildApp } from './app.js';
import { startWorker } from './core/jobs.js';
import { startScheduler } from './modules/weekly.js';
import './modules/visuals.js';
import './modules/voices.js';
import './modules/render.js';
import './modules/inspired.js';
import './modules/produce.js';
import { recoverInterrupted } from './modules/thumbnails.js';

// Si el servidor se cae por un error inesperado, el motivo queda guardado en storage/cenit-errores.log
const logCrash = (kind, e) => {
  const line = `[${new Date().toISOString()}] ${kind}: ${e?.stack || e}\n`;
  console.error(line);
  try { fs.mkdirSync(config.storageDir, { recursive: true }); fs.appendFileSync(path.join(config.storageDir, 'cenit-errores.log'), line); } catch { /* sin registro */ }
};
process.on('uncaughtException', (e) => { logCrash('Error no controlado', e); process.exit(1); });
process.on('unhandledRejection', (e) => logCrash('Promesa rechazada sin controlar', e));

await migrate();
const app = await buildApp();
await app.listen({ port: config.port, host: process.env.HOST || '127.0.0.1' });
if (config.runWorker) {
  const n = await recoverInterrupted();
  if (n) console.log(`  ${n} trabajo(s) de Thumbnail Lab se interrumpieron al cerrarse Cénit: se pueden reintentar.`);
  await startWorker(); startScheduler();
}
console.log(`\n  Cenit Studio → http://localhost:${config.port}\n`);
