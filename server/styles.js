/**
 * Catálogo de estilos visuales. Cada estilo define cómo se construye el prompt de imagen.
 * character: true => el estilo usa un personaje recurrente con ficha maestra fija.
 */
export const STYLES = [
  {
    id: 'stickman', name: 'Stickman', character: true,
    tag: 'stickman doodle, black ink stick figure drawing on plain white background', short: 'a black stick figure with a round white head and a red scarf',
    desc: 'Personaje de palitos minimalista sobre fondos limpios. Explica ideas con claridad y humor.',
    prefix: 'minimalist hand-drawn stickman illustration, clean black ink lines, flat pastel background, simple shapes, whiteboard explainer style, 2D, no text',
    suffix: 'consistent character design, centered composition, high contrast, clean vector look',
    defaultCharacter: 'a stick figure man with a perfectly round white head outlined in thick black, two small black dot eyes, a simple curved smile, thin black line body, line arms and legs, a small red scarf around the neck; same proportions in every image (head as wide as the shoulders, body four heads tall)',
  },
  {
    id: 'golden-magic', name: 'Realismo mágico dorado', character: true,
    tag: 'golden magical realism painting', short: 'a young traveler with long dark wavy hair in a cream linen coat',
    desc: 'Escenas realistas bañadas en luz dorada, atmósfera onírica y detalles brillantes.',
    prefix: 'magical realism painting, warm golden hour light, glowing golden particles, dreamy atmosphere, rich detail, cinematic depth of field',
    suffix: 'golden and amber palette, soft volumetric light, enchanted mood, ultra detailed',
    defaultCharacter: 'a young traveler with long dark wavy hair, olive skin, amber eyes, wearing a long cream linen coat with golden embroidery and a brown leather satchel',
  },
  {
    id: 'cinematic', name: 'Cinematográfico', character: false,
    tag: 'cinematic movie still, dramatic light',
    desc: 'Fotogramas de película: encuadres amplios, iluminación dramática y gradación de color.',
    prefix: 'cinematic film still, anamorphic widescreen, dramatic lighting, teal and orange color grade, shallow depth of field, 35mm film grain',
    suffix: 'epic composition, highly detailed, photorealistic, movie scene',
  },
  {
    id: 'illustration', name: 'Ilustración', character: true,
    tag: 'colorful storybook illustration', short: 'a ten-year-old girl with a black bob, yellow raincoat and red boots',
    desc: 'Ilustración digital de libro ilustrado: colores vivos, trazo suave y personajes expresivos.',
    prefix: 'vibrant digital storybook illustration, soft painterly brushwork, expressive characters, colorful, warm lighting',
    suffix: 'children book art style, cohesive palette, detailed background',
    defaultCharacter: 'a curious girl of about ten with a short black bob haircut, big brown eyes, freckles, wearing a yellow raincoat, red boots and a green backpack',
  },
  {
    id: 'realism', name: 'Realismo', character: false,
    tag: 'realistic documentary photo',
    desc: 'Fotografía realista y documental. Ideal para historia, ciencia y curiosidades.',
    prefix: 'photorealistic documentary photograph, natural lighting, sharp focus, realistic textures',
    suffix: 'high resolution, professional photography, true to life colors',
  },
  {
    id: 'anime', name: 'Anime', character: true,
    tag: 'anime key visual', short: 'a teenage boy with spiky silver hair in a black jacket',
    desc: 'Estilo anime japonés con cielos brillantes y personajes expresivos.',
    prefix: 'anime style key visual, cel shading, vibrant colors, detailed sky, expressive anime character',
    suffix: 'high quality anime art, clean line art, studio quality',
    defaultCharacter: 'a teenage boy with spiky silver hair, bright blue eyes, wearing a black high-collar jacket with a red stripe, white shirt and dark trousers',
  },
  {
    id: 'dark-history', name: 'Historia oscura', character: false,
    tag: 'dark moody oil painting',
    desc: 'Pintura al óleo sombría y misteriosa, para misterios, crímenes y leyendas.',
    prefix: 'dark moody oil painting, chiaroscuro lighting, mysterious atmosphere, muted desaturated colors, historical scene',
    suffix: 'dramatic shadows, painterly texture, eerie mood',
  },
  {
    id: '3d-cartoon', name: '3D Cartoon', character: true,
    tag: '3D animated movie render', short: 'a chubby bearded man with round glasses and a blue sweater',
    desc: 'Render 3D estilo película animada: personajes redondeados y luz suave.',
    prefix: '3D cartoon render, animated movie style, soft global illumination, rounded friendly shapes, vibrant colors',
    suffix: 'pixar-like quality, cute, detailed, octane render',
    defaultCharacter: 'a chubby friendly man in his forties with a short brown beard, round glasses, wearing a blue sweater with a white collar and brown trousers',
  },
  {
    id: 'watercolor', name: 'Acuarela', character: false,
    tag: 'soft watercolor painting',
    desc: 'Acuarela delicada con manchas y bordes suaves; tono sereno y artístico.',
    prefix: 'delicate watercolor painting, soft washes, bleeding edges, paper texture, light pastel colors',
    suffix: 'artistic, serene, hand painted',
  },
  {
    id: 'comic', name: 'Cómic', character: true,
    tag: 'comic book panel, bold ink', short: 'a tall detective in a grey trench coat and brown fedora',
    desc: 'Viñetas de cómic con tinta marcada, tramas y colores planos.',
    prefix: 'comic book panel art, bold ink outlines, halftone shading, flat vivid colors, dynamic composition',
    suffix: 'graphic novel style, dramatic angles',
    defaultCharacter: 'a tall detective with a square jaw, short black hair, a grey trench coat, a dark blue tie and a brown fedora hat',
  },
];

export const getStyle = id => STYLES.find(s => s.id === id) || STYLES[0];

export const FORMATS = {
  '16:9': { w: 1280, h: 720, imgW: 1024, imgH: 576, fal: 'landscape_16_9' },
  '9:16': { w: 720, h: 1280, imgW: 576, imgH: 1024, fal: 'portrait_16_9' },
  '1:1': { w: 1080, h: 1080, imgW: 1024, imgH: 1024, fal: 'square_hd' },
};

export const NICHES = [
  { id: 'historia', name: 'Historia', keywords: ['historia', 'imperios', 'civilizaciones antiguas'] },
  { id: 'curiosidades', name: 'Curiosidades', keywords: ['curiosidades', 'datos curiosos', 'sabías que'] },
  { id: 'misterio', name: 'Misterio y terror', keywords: ['misterios sin resolver', 'leyendas', 'casos reales'] },
  { id: 'finanzas', name: 'Finanzas personales', keywords: ['ahorrar dinero', 'invertir', 'finanzas personales'] },
  { id: 'motivacion', name: 'Motivación y estoicismo', keywords: ['estoicismo', 'motivación', 'disciplina'] },
  { id: 'ciencia', name: 'Ciencia y espacio', keywords: ['universo', 'ciencia explicada', 'espacio'] },
  { id: 'biblia', name: 'Historias bíblicas', keywords: ['historias de la biblia', 'personajes bíblicos'] },
  { id: 'psicologia', name: 'Psicología', keywords: ['psicología', 'comportamiento humano', 'hábitos'] },
  { id: 'salud', name: 'Salud y bienestar', keywords: ['salud', 'hábitos saludables', 'cuerpo humano'] },
  { id: 'tecnologia', name: 'Tecnología e IA', keywords: ['inteligencia artificial', 'tecnología', 'gadgets'] },
  { id: 'cuentos', name: 'Cuentos y fábulas', keywords: ['cuentos', 'fábulas', 'historias para dormir'] },
  { id: 'negocios', name: 'Negocios y emprendimiento', keywords: ['emprender', 'negocios', 'historias de empresas'] },
];

/**
 * Construye el prompt final de imagen. Orden pensado para que CUALQUIER modelo lo respete:
 *  1) etiqueta corta del estilo, 2) la escena narrada con el personaje en versión corta (lo que se cuenta manda),
 *  3) estilo completo, 4) ficha maestra completa del personaje, 5) reglas de seguridad.
 * Los modelos con codificador CLIP solo leen ~77 tokens: estilo + escena quedan siempre dentro.
 */
export function buildImagePrompt(style, character, scenePrompt, shortCharacter) {
  let scene = String(scenePrompt).trim().replace(/\.$/, '');
  const hasChar = style.character && character;
  if (hasChar) {
    const short = shortCharacter || (character === style.defaultCharacter ? style.short : character.split(/[,;]/)[0]) || 'the main character';
    if (/the main character/i.test(scene)) scene = scene.replace(/the main character/gi, short);
  }
  return [`${style.tag}: ${scene}`, `${style.prefix}, ${style.suffix}`, hasChar ? `Recurring character, identical in every image: ${character}` : '',
    'safe for work, fully clothed people, no nudity, no gore, no text, no watermark'].filter(Boolean).join('. ');
}
