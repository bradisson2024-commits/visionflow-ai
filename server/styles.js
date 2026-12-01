import { customStyles } from './store.js';

// Estilos visuales. `prompt` se inyecta en TODAS las escenas para mantener la coherencia.
export const builtinStyles = [
  { id: 'realista', name: 'Realista', featured: true, prompt: 'Photorealistic cinematic photograph, natural lighting, shallow depth of field, 35mm film look, realistic textures, documentary realism', sample: 'A woman reading an old letter by a window in warm afternoon light, cinematic photo' },
  { id: 'stickman-2d', name: '2D Stickman', featured: true, prompt: 'Simple 2D stickman illustration, black stick figures with round heads, minimal flat colored backgrounds, clean thick lines, whiteboard explainer style, humorous and clear', sample: 'A stick figure scientist pointing at a big chalkboard full of simple diagrams' },
  { id: 'personaje-2d', name: '2D Personaje', featured: true, prompt: 'Flat 2D cartoon illustration, expressive characters with simple shapes, soft pastel and warm colors, clean vector outlines, modern explainer animation style', sample: 'A friendly cartoon baker kneading dough in a cozy 1950s bakery' },
  { id: 'stickman-cine', name: 'Stickman Cinemático', featured: true, prompt: 'Cinematic stickman art, white stick figures in dramatic detailed painterly environments, volumetric light, epic wide compositions, moody color grading', sample: 'A lone stick figure standing on a cliff facing a giant glowing moon over the sea' },
  { id: 'anime', name: 'Anime Storytime', featured: true, prompt: 'Anime storytime illustration, Japanese animation style, cel shading, expressive eyes, vibrant colors, detailed backgrounds like a slice-of-life anime', sample: 'An anime girl on a train looking out of the window at a sunset city' },
  { id: '3d-relatos', name: '3D Relatos', featured: true, prompt: '3D animated film style render, stylized characters with soft features, subsurface scattering, warm global illumination, family animated movie look', sample: 'A stylized 3D old clockmaker in a workshop full of glowing clocks' },
  { id: 'documental-oscuro', name: 'Documental Oscuro', featured: true, prompt: 'Dark documentary illustration, low-key lighting, heavy shadows, desaturated teal and amber palette, film grain, mysterious and serious atmosphere', sample: 'An abandoned ship in thick fog at night lit by a single lantern' },
  { id: 'infografia-azul', name: 'Infografía Azul', featured: true, prompt: 'Blue infographic illustration, isometric clean vector shapes, navy and cyan palette, icons, arrows and diagram elements, flat educational design, no readable text', sample: 'Isometric diagram of a satellite orbiting earth with signal waves to a phone' },
  { id: 'acuarela', name: 'Acuarela', prompt: 'Soft watercolor painting, visible paper texture, gentle color bleeds, loose brush strokes, light and poetic', sample: 'A small fishing village by the sea at dawn in watercolor' },
  { id: 'comic', name: 'Cómic', prompt: 'Comic book art, bold ink outlines, halftone shading, dynamic angles, saturated colors, graphic novel panels look', sample: 'A detective in a trench coat under a street lamp, comic style' },
  { id: 'pixel', name: 'Pixel Art', prompt: '16-bit pixel art, limited retro palette, crisp pixels, side view game scene aesthetic', sample: 'A pixel art city street at night with neon shops' },
  { id: 'oleo', name: 'Óleo clásico', prompt: 'Classical oil painting, rich impasto brushwork, chiaroscuro lighting, old masters style, museum quality', sample: 'A merchant ship arriving at a busy harbor, oil painting' },
  { id: 'papel', name: 'Papel recortado', prompt: 'Layered paper cut-out craft style, depth with soft shadows between layers, handmade texture, warm palette', sample: 'A forest with a fox under the moon made of layered paper' },
  { id: 'lowpoly', name: 'Low Poly', prompt: 'Low poly 3D art, faceted geometric shapes, soft gradient lighting, minimal and clean', sample: 'A low poly mountain landscape with a lake at sunset' },
  { id: 'noir', name: 'Cine Negro', prompt: 'Black and white film noir, high contrast, venetian blind shadows, 1940s cinematic look, smoke and rain', sample: 'A rainy city alley at night with a figure in a hat, film noir' },
  { id: 'plastilina', name: 'Plastilina', prompt: 'Claymation stop-motion style, plasticine characters with fingerprints texture, miniature handmade sets, soft studio lighting', sample: 'A clay figure gardener watering big clay flowers' },
  { id: 'cyberpunk', name: 'Cyberpunk', prompt: 'Cyberpunk digital art, neon magenta and cyan lights, rainy futuristic streets, holograms, high-tech atmosphere', sample: 'A futuristic street market with neon signs and flying cars' },
  { id: 'vintage', name: 'Ilustración vintage', prompt: '1950s vintage magazine illustration, gouache texture, retro color palette, mid-century advertising art style', sample: 'A 1950s family admiring a new refrigerator, vintage ad illustration' },
];

export function allStyles() {
  return [...builtinStyles, ...customStyles.all().map(s => ({ ...s, custom: true }))];
}
export function getStyle(styleId) { return allStyles().find(s => s.id === styleId) || builtinStyles[2]; }
