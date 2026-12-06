// Instala las dependencias de Python de Kokoro (funciona en Windows, macOS y Linux) y descarga el modelo verificado.
import { spawnSync } from 'node:child_process';
const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const r = spawnSync(py, ['-m', 'pip', 'install', '-r', 'server/tts/requirements.txt'], { stdio: 'inherit' });
if (r.error || r.status !== 0) { console.error(`\nNo se pudo ejecutar "${py} -m pip". Instala Python 3.10+ (marca "Add python.exe to PATH" en Windows) y vuelve a intentarlo.`); process.exit(1); }
await import('./fetch-kokoro.mjs');
