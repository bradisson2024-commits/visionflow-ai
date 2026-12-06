// Genera las imágenes representativas del catálogo de estilos con el proveedor de imágenes configurado.
import fs from 'node:fs';
import path from 'node:path';
import { STYLES, buildImagePrompt } from '../server/styles.js';
import { generateImage } from '../server/providers/image.js';
import { ffmpeg } from '../server/providers/media.js';

const OUT = path.resolve(import.meta.dirname, '../web/public/styles');
const SCENE = {
  stickman: 'the main character standing next to a big lightbulb, pointing at it with an excited expression',
  'golden-magic': 'the main character walking through an ancient library where floating golden books glow',
  cinematic: 'a lone explorer on a cliff overlooking a vast foggy valley at sunrise, wide shot',
  illustration: 'the main character discovering a hidden garden with giant colorful flowers',
  realism: 'an old fisherman repairing a net on a wooden dock at dawn, close-up of his hands',
  anime: 'the main character on a rooftop at sunset looking at a futuristic city skyline',
  'dark-history': 'a medieval castle on a hill during a thunderstorm, torches glowing in the windows',
  '3d-cartoon': 'the main character cooking in a cozy kitchen, flour flying in the air',
  watercolor: 'a small boat on a calm lake surrounded by misty mountains',
  comic: 'the main character examining footprints with a magnifying glass in a rainy alley at night',
};
for (const s of STYLES) {
  const dest = path.join(OUT, `${s.id}.jpg`);
  if (fs.existsSync(dest) && !process.argv.includes('--force')) { console.log('✓', s.id); continue; }
  const tmp = dest + '.src';
  const t = Date.now();
  const r = await generateImage({ prompt: buildImagePrompt(s, s.defaultCharacter, SCENE[s.id]), width: 768, height: 432, seed: 42, out: tmp, onWait: w => console.log(`  ${s.id}: cuota, espera ${w}s`) });
  await ffmpeg(['-i', tmp, '-vf', 'scale=640:360:force_original_aspect_ratio=increase,crop=640:360', '-q:v', '4', dest]);
  fs.rmSync(tmp, { force: true });
  console.log('✓', s.id, r.provider, Date.now() - t, 'ms');
}
