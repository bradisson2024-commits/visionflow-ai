// Genera de una vez las miniaturas reales de estilos e ideas con el motor de imágenes configurado.
import { builtinStyles } from '../styles.js';
import { categories } from '../catalog.js';
import { ensureThumb } from '../thumbs.js';
import { imageAvailable } from '../providers/image.js';

if (!imageAvailable()) { console.error('Configura GEMINI_API_KEY, OPENAI_API_KEY o FAL_KEY para generar miniaturas.'); process.exit(1); }
const only = process.argv[2]; // "styles" | "ideas" | (vacío = todo)
const jobs = [];
if (only !== 'ideas') for (const s of builtinStyles) jobs.push(['style', s.id, `${s.prompt}. ${s.sample}. No text.`, s.name]);
if (only !== 'styles') for (const c of categories) for (const i of c.ideas)
  jobs.push(['idea', i.id, `Editorial cinematic illustration for a YouTube video thumbnail about: "${i.title}". ${i.desc}. Rich detail, dramatic lighting, no text.`, i.title]);
let done = 0;
const queue = [...jobs];
await Promise.all([0, 1, 2].map(async () => {
  while (queue.length) {
    const [kind, key, prompt, label] = queue.shift();
    const f = await ensureThumb(kind, key, prompt);
    console.log(`${++done}/${jobs.length} ${f ? '✓' : '✗'} ${kind} · ${label}`);
  }
}));
