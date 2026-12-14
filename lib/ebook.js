// Creador de ebooks: idea -> 3 enfoques -> estructura -> capítulos -> ilustraciones -> portadas -> PDF.
import fs from 'node:fs/promises';
import path from 'node:path';
import { generateJSON, geminiImage, verificarTitulo, config } from './ai.js';
import { makeImage } from './images.js';
import { renderEbookPDF, renderBonusPDF, renderCoverPreview, renderSalesPage } from './pdf.js';

const SYSTEM_WRITER = `Eres un autor experto de ebooks prácticos que resuelven problemas reales.
Escribes contenido 100% ORIGINAL: nunca copias ni traduces textos de otros autores.
Escribes en español neutro latinoamericano, claro, cálido y directo (tú), con ejemplos concretos,
pasos accionables, cifras realistas y ejercicios. Respondes SOLO con JSON válido.`;

export async function proponerAngulos({ descripcion, idioma = 'español' }) {
  const prompt = `Quiero crear un ebook en ${idioma} sobre esto:
"""${descripcion}"""

Propón 3 enfoques DISTINTOS para convertir este tema en un ebook que la gente quiera comprar.
Cada uno con un título vendedor (máx. 70 caracteres), un subtítulo con promesa concreta y medible,
a quién va dirigido, y por qué se vendería.
JSON: {"angulos":[{"titulo":"","subtitulo":"","publico":"","promesa":"","por_que_vende":""}]}`;
  const r = await generateJSON('angulos', prompt, { system: SYSTEM_WRITER, temperature: 1 });
  return r.angulos.slice(0, 3);
}

/** Calcula capítulos y palabras según las páginas pedidas (~250 palabras por página). */
export function plan(paginas) {
  const p = Math.max(15, Math.min(150, Number(paginas) || 25));
  const capitulos = Math.max(5, Math.min(12, Math.round(p / 10)));
  const palabrasCapitulo = Math.round((p * 230) / capitulos);
  return { paginas: p, capitulos, palabrasCapitulo };
}

const ESTILOS = {
  editorial: 'clean modern editorial illustration, soft natural light, muted warm palette, high detail',
  vector: 'flat vector illustration, minimal, clean lines, soft pastel palette, white background',
  cinematico: 'cinematic photograph, dramatic lighting, shallow depth of field, rich colors',
  acuarela: 'delicate watercolor illustration, soft textures, light paper background',
};

export function estiloPrompt(estilo) {
  return ESTILOS[estilo] || ESTILOS.editorial;
}

/**
 * Portada completa con el título escrito por la IA (Gemini Image). Hasta 2 intentos, comprobando
 * que el título esté bien escrito. Devuelve el nombre del archivo o null para usar el plan B.
 */
async function portadaConTexto(dir, n, { prompt, titulo }) {
  const modo = (process.env.COVER_MODE || 'ia').toLowerCase();
  if (modo !== 'ia' || config.demo || (process.env.IMAGE_PROVIDER || 'gemini') !== 'gemini') return null;
  for (let intento = 1; intento <= 2; intento++) {
    try {
      const buf = await geminiImage(prompt, { aspect: '3:4' });
      if (!buf) continue;
      const v = await verificarTitulo(buf, titulo);
      if (!v.ok) { console.warn(`[portada ${n}] título mal escrito ("${v.leido}"), reintentando`); continue; }
      const file = `portada${n}_final.${buf[0] === 0x89 ? 'png' : 'jpg'}`;
      await fs.writeFile(path.join(dir, file), buf);
      return file;
    } catch (e) { console.warn(`[portada ${n}]`, e.message); }
  }
  return null;
}

async function saveState(job) {
  await fs.writeFile(path.join(job.dir, 'estado.json'), JSON.stringify(job.public(), null, 2));
}

/**
 * Construye el ebook completo. `job` aporta: dir, input, emit(evento), data.
 */
export async function construirEbook(job) {
  const { titulo, subtitulo, publico = '', promesa = '', descripcion = '', paginas, estilo, autor = '' } = job.input;
  const { capitulos: nCap, palabrasCapitulo } = plan(paginas);
  const arte = estiloPrompt(estilo);
  const fotoTema = job.input.busqueda || titulo;
  const d = job.data;
  d.titulo = titulo; d.subtitulo = subtitulo; d.autor = autor;

  // 1. Estructura
  job.emit({ paso: 'estructura', estado: 'activo', mensaje: 'Diseñando la estructura…' });
  const est = await generateJSON('estructura', `Ebook: "${titulo}" — ${subtitulo}
Público: ${publico}. Promesa: ${promesa}. Contexto: ${descripcion}
Diseña un índice de ${nCap} capítulos que lleve al lector paso a paso desde su problema hasta el resultado.
Cada capítulo: título, resumen de 1 frase, 3-5 secciones, y un prompt de ilustración EN INGLÉS
que muestre una escena concreta del capítulo (personas, objetos, acción; sin texto en la imagen),
y "busqueda_foto": 2-4 palabras EN INGLÉS para encontrar una foto de banco de imágenes de ese capítulo
(cosas concretas y fotografiables del tema, ej.: "cat playing toy", "woman budget notebook", "baby sleeping crib").
JSON: {"introduccion_idea":"","capitulos":[{"titulo":"","resumen":"","secciones":[""],"prompt_ilustracion":"","busqueda_foto":""}],"cierre_idea":""}`,
  { system: SYSTEM_WRITER });
  d.capitulos = est.capitulos.slice(0, nCap).map((c) => ({ ...c }));
  job.emit({ paso: 'estructura', estado: 'hecho', capitulos: d.capitulos.map((c) => c.titulo) });
  await saveState(job);

  // 2. Escritura (capítulo por capítulo para respetar los límites del nivel gratis)
  job.emit({ paso: 'escritura', estado: 'activo', mensaje: 'Escribiendo tu ebook…' });
  const indice = d.capitulos.map((c, i) => `${i + 1}. ${c.titulo}`).join('\n');
  const intro = await generateJSON('introduccion', `Ebook "${titulo}" — ${subtitulo}. Público: ${publico}.
Índice:\n${indice}\nEscribe la introducción (300-450 palabras): conecta con el problema del lector,
promete el resultado y explica cómo usar el libro.
JSON: {"bloques":[{"tipo":"p","texto":""}]}`, { system: SYSTEM_WRITER });
  d.introduccion = intro.bloques;

  for (let i = 0; i < d.capitulos.length; i++) {
    if (job.cancelado) throw new Error('Cancelado');
    const c = d.capitulos[i];
    job.emit({ paso: 'escritura', estado: 'activo', mensaje: `Capítulo ${i + 1} de ${d.capitulos.length}: ${c.titulo}`, progreso: i / d.capitulos.length });
    const r = await generateJSON('capitulo', `Ebook "${titulo}" — ${subtitulo}. Público: ${publico}.
Índice completo:\n${indice}

Escribe COMPLETO el capítulo ${i + 1}: "${c.titulo}" (${c.resumen}).
Secciones: ${c.secciones.join(' | ')}.
Extensión: unas ${palabrasCapitulo} palabras. Incluye ejemplos concretos, al menos un "consejo",
un "ejercicio" práctico al final y, si sirve, una "tabla" o "lista" de pasos.
Tipos de bloque: "h3" (subtítulo, usa "texto"), "p" ("texto"), "lista" ("items"), "pasos" ("items"),
"consejo" ("texto"), "ejercicio" ("texto" + "items"), "cita" ("texto"), "tabla" ("filas": matriz, la primera fila es el encabezado).
JSON: {"bloques":[{"tipo":"h3","texto":""}],"puntos_clave":["3-5 ideas"]}`,
    { system: SYSTEM_WRITER });
    c.bloques = r.bloques;
    c.puntos_clave = r.puntos_clave || [];
    job.emit({ paso: 'escritura', estado: 'activo', capituloListo: i, progreso: (i + 1) / d.capitulos.length });
    await saveState(job);
  }
  const cierre = await generateJSON('cierre', `Ebook "${titulo}". Escribe la conclusión (250-350 palabras)
con un plan de acción de 7 días y una despedida motivadora, y una sección "Fuentes y lecturas recomendadas"
solo con referencias generales reales y verificables (organismos oficiales, libros conocidos).
JSON: {"bloques":[{"tipo":"p","texto":""}],"fuentes":[""]}`, { system: SYSTEM_WRITER });
  d.conclusion = cierre.bloques;
  d.fuentes = cierre.fuentes || [];
  job.emit({ paso: 'escritura', estado: 'hecho' });

  // 3. Ilustraciones
  job.emit({ paso: 'ilustraciones', estado: 'activo', mensaje: 'Creando ilustraciones…' });
  for (let i = 0; i < d.capitulos.length; i++) {
    if (job.cancelado) throw new Error('Cancelado');
    const c = d.capitulos[i];
    c.imagen = await makeImage(job.dir, `cap${i + 1}`, `${c.prompt_ilustracion}. ${arte}. No text, no letters, no watermark.`,
      { aspect: '16:9', hue: (i * 37) % 360, label: c.titulo, busqueda: c.busqueda_foto || fotoTema });
    job.emit({ paso: 'ilustraciones', estado: 'activo', mensaje: `Ilustración ${i + 1} de ${d.capitulos.length}`, imagen: c.imagen, progreso: (i + 1) / d.capitulos.length });
  }
  job.emit({ paso: 'ilustraciones', estado: 'hecho' });
  await saveState(job);

  // 4. Portadas: la IA diseña la portada completa CON el título escrito (como un diseñador).
  //    Se verifica que el título esté bien escrito; si no, se usa el arte con el título rotulado encima.
  job.emit({ paso: 'portadas', estado: 'activo', mensaje: 'Diseñando tus portadas…' });
  const cp = await generateJSON('portadas', `Ebook "${titulo}" — ${subtitulo}. Tema: ${descripcion || promesa}
1) "categoria": el nicho en 1-2 palabras en español (ej.: "Gatos", "Finanzas", "Repostería", "Calma y bienestar").
2) "sujeto": EN INGLÉS, el sujeto visual protagonista que mejor representa el tema, concreto y fotografiable
   (ej.: "a tabby cat with intense green eyes", "golden scissors cutting a credit card in half with shards flying",
   "a beautiful berry cake on a stand in a rustic kitchen", "a woman doing squats in a bright living room").
3) "prompts": 3 descripciones EN INGLÉS de la escena para 3 portadas distintas, todas con ese sujeto:
   [foto cálida y cinematográfica en primer plano, escena dramática de alto contraste con fondo oscuro, foto luminosa y minimalista estilo lifestyle].
4) "busqueda_foto": 3 búsquedas EN INGLÉS de 2-3 palabras para encontrar en un banco de fotos una foto impactante del tema
   para cada portada (ej.: ["tabby cat portrait", "cat eyes dark", "cat sofa home"]).
JSON: {"categoria":"","sujeto":"","prompts":["","",""],"busqueda_foto":["","",""]}`, { system: SYSTEM_WRITER });
  d.categoria = cp.categoria || '';
  const TIPO = [
    `Elegant white serif title typography at the top, small subtitle below it in a clean sans-serif. Warm cinematic photographic style, rich detail, soft vignette.`,
    `Huge bold condensed UPPERCASE sans-serif title filling the top half, white letters with some key words highlighted in red or yellow, dark dramatic background, small subtitle text at the bottom. High-impact bestseller look.`,
    `Thin elegant dark gray serif title at the top on a light airy background, subtitle in italic below, lots of white space, bright soft natural light, beige and cream tones.`,
  ];
  d.portadas = [];
  d.promptsPortada = [];
  for (let i = 0; i < 3; i++) {
    const escena = `${cp.prompts?.[i] || cp.sujeto}`;
    const promptPortada = `Professional bestselling ebook cover, vertical portrait 3:4 aspect ratio, front cover only. Scene: ${escena}.
Write this exact title, spelled exactly as given, in Spanish with its accents: "${titulo}".
Write this exact subtitle, smaller: "${subtitulo}".${autor ? ` Author name at the bottom: "${autor}".` : ''}
${TIPO[i]} No other text, no watermark, no mockup, flat front cover only.`;
    d.promptsPortada.push(promptPortada);
    let preview = await portadaConTexto(job.dir, i + 1, { prompt: promptPortada, titulo });
    let img = preview;
    if (!preview) {
      img = await makeImage(job.dir, `portada${i + 1}`, `${escena}. Book cover art, vertical, no text, no letters, empty space at the top.`,
        { aspect: '3:4', hue: [35, 0, 200][i], label: `Diseño ${i + 1}`, busqueda: cp.busqueda_foto?.[i] || cp.busqueda_foto?.[0] || fotoTema });
      preview = await renderCoverPreview(job.dir, { titulo, subtitulo, autor, imagen: img, diseno: i + 1 });
    }
    d.portadas.push({ diseno: i + 1, imagen: img, preview });
    job.emit({ paso: 'portadas', estado: 'activo', mensaje: `Diseño ${i + 1} de 3`, portada: d.portadas[i] });
  }
  job.emit({ paso: 'portadas', estado: 'esperando', mensaje: 'Elige tu portada', portadas: d.portadas, prompts: d.promptsPortada });
  await saveState(job);

  // El usuario elige portada (o se usa la 1 si no elige en 10 minutos)
  d.portadaElegida = await job.esperarPortada();
  job.emit({ paso: 'portadas', estado: 'hecho', elegida: d.portadaElegida });

  // 5. PDF
  job.emit({ paso: 'pdf', estado: 'activo', mensaje: 'Montando tu PDF: índice y capítulos…' });
  const { file, paginas: totalPaginas } = await renderEbookPDF(job.dir, d);
  d.pdf = file; d.totalPaginas = totalPaginas;
  job.emit({ paso: 'pdf', estado: 'hecho', pdf: file, paginas: totalPaginas });
  await saveState(job);
}

const BONOS_POR_DEFECTO = [
  { nombre: 'Checklist', tipo: 'checklist', descripcion: 'Lista de verificación para aplicar el método paso a paso' },
  { nombre: 'Plantilla', tipo: 'plantilla', descripcion: 'Plantilla para rellenar con su propia situación' },
  { nombre: 'Reto de 30 días', tipo: 'planner', descripcion: 'Plan diario de 30 días para obtener el resultado' },
  { nombre: 'Guía rápida', tipo: 'guía', descripcion: 'Resumen de una página con lo esencial' },
];

// Bonos que no son PDF en el original (videoclases, grupos, planillas de Excel): se entregan como su equivalente escrito.
const EQUIVALENTE = {
  videoclases: 'guía escrita paso a paso que cubra lo que enseñarían esas clases',
  'grupo/comunidad': 'guía de acompañamiento con preguntas frecuentes, plan de seguimiento semanal y espacios para anotar avances',
  planilla: 'plantilla en formato tabla lista para imprimir o copiar a Excel/Google Sheets',
};

/**
 * Bonos en PDF. Si el ebook replica un producto de Brasil, crea el MISMO tipo de bonos que ofrece el original,
 * en español y con contenido propio. Si no, crea 4 bonos estándar.
 */
export async function crearBonos(job) {
  const d = job.data;
  const origen = (job.input.bonosOrigen || []).filter((b) => b?.nombre);
  const lista = origen.length ? origen : BONOS_POR_DEFECTO;
  const resumen = d.capitulos.map((c, i) => `${i + 1}. ${c.titulo}: ${(c.puntos_clave || []).join('; ')}`).join('\n');
  d.bonos = [];
  for (let i = 0; i < lista.length; i++) {
    const b = lista[i];
    const formato = EQUIVALENTE[b.tipo] ? `Como el original es "${b.tipo}" y aquí se entrega en PDF, conviértelo en: ${EQUIVALENTE[b.tipo]}.` : '';
    const r = await generateJSON('bono', `Ebook principal: "${d.titulo}" — ${d.subtitulo}.
Contenido del ebook:\n${resumen}

${origen.length
  ? `El producto original de Brasil incluye este bono: "${b.nombre}" (tipo: ${b.tipo || 'sin dato'}; ${b.descripcion || ''}).
Crea el bono EQUIVALENTE en español para nuestro ebook: mismo propósito y mismo formato, con un título en español
atractivo (adaptado, no traducido palabra por palabra) y contenido 100% ORIGINAL, adaptado a lectores hispanohablantes
(moneda, ejemplos y costumbres de Latinoamérica). No copies ni traduzcas el bono original.`
  : `Crea el bono "${b.nombre}": ${b.descripcion}.`}
${formato}
Extensión: 2-5 páginas, muy práctico y listo para usar.
Tipos de bloque: "h3", "p", "lista", "pasos", "consejo", "ejercicio" (con "items" para casillas), "tabla" ("filas", la primera es el encabezado).
JSON: {"titulo":"","descripcion":"una frase de lo que aporta","bloques":[{"tipo":"h3","texto":""}]}`, { system: SYSTEM_WRITER });
    const file = await renderBonusPDF(job.dir, { ...r, numero: i + 1, ebook: d.titulo });
    d.bonos.push({ titulo: r.titulo, descripcion: r.descripcion, pdf: file, origen: origen.length ? b.nombre : '' });
    job.emit?.({ paso: 'bonos', estado: 'activo', mensaje: `Bono ${i + 1} de ${lista.length}: ${r.titulo}` });
  }
  await saveState(job);
  return d.bonos;
}

/** Página de venta en HTML lista para publicar. */
export async function crearPaginaVenta(job, { precio = '', enlacePago = '' }) {
  const d = job.data;
  const r = await generateJSON('venta', `Escribe el texto de una página de venta en español para el ebook
"${d.titulo}" — ${d.subtitulo}.
Capítulos: ${d.capitulos.map((c) => c.titulo).join(' | ')}.
Bonos: ${(d.bonos || []).map((b) => b.titulo).join(' | ') || 'ninguno'}.
Persuasivo pero honesto: sin promesas de resultados garantizados ni testimonios inventados.
JSON: {"titular":"","subtitular":"","problema":"","beneficios":[""],"para_quien":[""],"no_es_para":[""],
"garantia":"","faq":[{"p":"","r":""}],"cta":""}`, { system: SYSTEM_WRITER });
  const file = await renderSalesPage(job.dir, d, r, { precio, enlacePago });
  d.paginaVenta = file;
  await saveState(job);
  return file;
}
