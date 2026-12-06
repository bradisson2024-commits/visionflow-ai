// Descarga Kokoro-82M v1.0 (ONNX fp32) y las voces españolas, verificando el SHA-256 oficial de Hugging Face.
// Fuente principal: huggingface.co (onnx-community/Kokoro-82M-v1.0-ONNX).
// Respaldo (si la red bloquea el CDN de Hugging Face): espejos en npm, aceptados SOLO si el SHA-256 coincide con el oficial.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(process.env.MODELS_DIR || path.join(ROOT, 'models'), 'kokoro');
const HF = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main';
const FILES = {
  'model.onnx': { hf: 'onnx/model.onnx', sha: '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb' },
  'ef_dora.bin': { hf: 'voices/ef_dora.bin', sha: 'f66ec66bd295acb18372e37008533a9a3228483ccd294e7538d5d9294ac9a532' },
  'em_alex.bin': { hf: 'voices/em_alex.bin', sha: '27809e9eafdcbcfff90a3016c697568676531de2a2c39cee29c96c7bd6b83e95' },
  'em_santa.bin': { hf: 'voices/em_santa.bin', sha: 'ad43b774e1ca24d05c6161297d8aeb770ac3d29bb95daf516727af5f7d543683' },
};
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
fs.mkdirSync(DIR, { recursive: true });

async function get(url) {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const total = Number(r.headers.get('content-length')) || 0;
  const chunks = []; let got = 0, shown = -1;
  for await (const c of r.body) { // progreso visible: el modelo pesa ~310 MB y sin esto parece colgado
    chunks.push(c); got += c.length;
    const mb = Math.floor(got / 1048576);
    if (total > 5e6 && process.stdout.isTTY && mb !== shown) { shown = mb; process.stdout.write(`\r   ${mb} / ${Math.round(total / 1048576)} MB (${Math.floor(got / total * 100)} %)   `); }
  }
  if (total > 5e6 && process.stdout.isTTY) process.stdout.write('\n');
  return Buffer.concat(chunks);
}
async function npmTarFiles(pkg) {
  const meta = await (await fetch(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}/latest`)).json();
  const tmp = fs.mkdtempSync(path.join(DIR, '.npm-'));
  fs.writeFileSync(path.join(tmp, 'p.tgz'), await get(meta.dist.tarball));
  execFileSync('tar', ['-xzf', path.join(tmp, 'p.tgz'), '-C', tmp]); // sin ejecutar scripts del paquete
  return tmp;
}
async function fromMirror(name) {
  if (name === 'model.onnx') {
    const parts = [];
    for (const p of ['kokoro-fp32a-shards', 'kokoro-fp32b-shards', 'kokoro-fp32c-shards']) {
      const t = await npmTarFiles(p);
      for (const f of fs.readdirSync(path.join(t, 'package'))) if (f.endsWith('.bin')) parts.push(path.join(t, 'package', f));
    }
    parts.sort((a, b) => Number(a.match(/part(\d+)/)[1]) - Number(b.match(/part(\d+)/)[1]));
    return Buffer.concat(parts.map(p => fs.readFileSync(p)));
  }
  const t = await npmTarFiles('expo-kokoro');
  return fs.readFileSync(path.join(t, 'package', 'build', 'voices', name));
}

for (const [name, f] of Object.entries(FILES)) {
  const dest = path.join(DIR, name);
  if (fs.existsSync(dest) && sha(fs.readFileSync(dest)) === f.sha) { console.log(`✓ ${name} ya instalado`); continue; }
  let buf = null;
  for (const [label, fn] of [['Hugging Face', () => get(`${HF}/${f.hf}`)], ['espejo npm', () => fromMirror(name)]]) {
    try {
      process.stdout.write(`↓ ${name} desde ${label}… `);
      const b = await fn();
      if (sha(b) !== f.sha) { console.log('SHA-256 NO coincide, descartado'); continue; }
      buf = b; console.log('OK (SHA-256 verificado)'); break;
    } catch (e) { console.log('falló: ' + e.message); }
  }
  if (!buf) { console.error(`✗ No se pudo obtener ${name}`); process.exit(1); }
  fs.writeFileSync(dest, buf);
}
for (const d of fs.readdirSync(DIR)) if (d.startsWith('.npm-')) fs.rmSync(path.join(DIR, d), { recursive: true, force: true });
// Paquete de voces (npz) que usa kokoro-onnx
execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c', `
import numpy as np, sys, os
d = sys.argv[1]
v = {n: np.fromfile(os.path.join(d, n + '.bin'), dtype=np.float32).reshape(-1, 1, 256) for n in ['ef_dora', 'em_alex', 'em_santa']}
np.savez(os.path.join(d, 'voices-es.npz'), **v)
`, DIR]);
console.log('✓ Kokoro listo en', DIR);
