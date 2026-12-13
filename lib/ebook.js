// Creador de ebooks: idea -> 3 enfoques -> estructura -> capítulos -> ilustraciones -> portadas -> PDF.
import fs from 'node:fs/promises';
import path from 'node:path';
import { generateJSON } from './ai.js';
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
  const d = job.data;
  d.titulo = titulo; d.subtitulo = subtitulo; d.autor = autor;

  // 1. Estructura
  job.emit({ paso: 'estructura', estado: 'activo', mensaje: 'Diseñando la estructura…' });
  const est = await generateJSON('estructura', `Ebook: "${titulo}" — ${subtitulo}
Público: ${publico}. Promesa: ${promesa}. Contexto: ${descripcion}
Diseña un índice de ${nCap} capítulos que lleve al lector paso a paso desde su problema hasta el resultado.
Cada capítulo: título, resumen de 1 frase, 3-5 secciones, y un prompt de ilustración EN INGLÉS
que muestre una escena concreta del capítulo (personas, objetos, acción; sin texto en la imagen).
JSON: {"introduccion_idea":"","capitulos":[{"titulo":"","resumen":"","secciones":[""],"prompt_ilustracion":""}],"cierre_idea":""}`,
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
      { aspect: '16:9', hue: (i * 37) % 360, label: c.titulo });
    job.emit({ paso: 'ilustraciones', estado: 'activo', mensaje: `Ilustración ${i + 1} de ${d.capitulos.length}`, imagen: c.imagen, progreso: (i + 1) / d.capitulos.length });
  }
  job.emit({ paso: 'ilustraciones', estado: 'hecho' });
  await saveState(job);

  // 4. Portadas: 3 artes distintos; el título se rotula con diseño (texto siempre legible)
  job.emit({ paso: 'portadas', estado: 'activo', mensaje: 'Diseñando tus portadas…' });
  const cp = await generateJSON('portadas', `Ebook "${titulo}" — ${subtitulo}.
Escribe 3 prompts EN INGLÉS para el arte de fondo de 3 portadas muy diferentes entre sí
(1: simbólica y oscura con un objeto metafórico iluminado; 2: impactante, contraste alto, objeto protagonista;
3: luminosa y minimalista tipo foto de escritorio). Sin texto en la imagen, espacio libre arriba para el título.
JSON: {"prompts":["","",""]}`, { system: SYSTEM_WRITER });
  d.portadas = [];
  for (let i = 0; i < 3; i++) {
    const img = await makeImage(job.dir, `portada${i + 1}`, `${cp.prompts[i]}. Book cover art, vertical, no text, no letters.`,
      { aspect: '3:4', hue: [35, 0, 200][i], label: `Diseño ${i + 1}` });
    const preview = await renderCoverPreview(job.dir, { titulo, subtitulo, autor, imagen: img, diseno: i + 1 });
    d.portadas.push({ diseno: i + 1, imagen: img, preview });
    job.emit({ paso: 'portadas', estado: 'activo', mensaje: `Diseño ${i + 1} de 3`, portada: d.portadas[i] });
  }
  job.emit({ paso: 'portadas', estado: 'esperando', mensaje: 'Elige tu portada', portadas: d.portadas });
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

/** 4 bonos cortos en PDF: checklist, plantilla, plan de 30 días y guía rápida. */
export async function crearBonos(job) {
  const d = job.data;
  const resumen = d.capitulos.map((c, i) => `${i + 1}. ${c.titulo}: ${(c.puntos_clave || []).join('; ')}`).join('\n');
  const r = await generateJSON('bonos', `Ebook "${d.titulo}" — ${d.subtitulo}.
Contenido:\n${resumen}
Crea 4 bonos complementarios, cortos y muy prácticos (cada uno 2-5 páginas):
1) checklist, 2) plantilla para rellenar, 3) plan o reto de 30 días, 4) guía rápida de una página.
Mismos tipos de bloque que un capítulo: h3, p, lista, pasos, consejo, ejercicio, tabla.
JSON: {"bonos":[{"titulo":"","descripcion":"","bloques":[{"tipo":"h3","texto":""}]}]}`, { system: SYSTEM_WRITER });
  d.bonos = [];
  for (let i = 0; i < r.bonos.length; i++) {
    const b = r.bonos[i];
    const file = await renderBonusPDF(job.dir, { ...b, numero: i + 1, ebook: d.titulo });
    d.bonos.push({ titulo: b.titulo, descripcion: b.descripcion, pdf: file });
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
