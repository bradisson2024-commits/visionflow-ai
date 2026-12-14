// Radar Brasil: busca productos digitales (PDF/ebook) que se venden en Brasil
// y mide la oportunidad de crear una versión ORIGINAL en español.
import { generateJSON } from './ai.js';

import { amazonKindle, paginasInfoprodutos, abrirPagina, htmlToText } from './fuentes.js';
import { config } from './ai.js';
import { demoResponder } from './demo.js';

const SYSTEM_RADAR = `Eres un analista de mercado de productos digitales (infoprodutos) de Brasil y Latinoamérica.
Solo trabajas con el texto REAL de las páginas que se te dan. Nunca inventas productos, URLs, precios, reseñas
ni bonos: si un dato no aparece en el texto, escribe "sin dato" (o lista vacía). Respondes SOLO con JSON válido.`;

/**
 * Radar con datos reales: abre el ranking de más vendidos de Amazon Brasil (Kindle) y páginas de venta
 * de Hotmart/Kiwify/Eduzz encontradas con un buscador. La IA solo resume lo que dicen esas páginas.
 */
export async function radarBrasil({ nicho = '' }) {
  if (config.demo) {
    const json = demoResponder('radar', '');
    return { productos: json.productos || [], sources: [], reales: false, demo: true };
  }
  nicho = String(nicho).trim();
  const errores = [];
  // Amazon Brasil y los buscadores brasileños funcionan mejor con el nicho en portugués
  if (nicho) {
    try {
      const t = await generateJSON('traducir', `Traduzca al portugués de Brasil este nicho de mercado, tal como lo buscaría un brasileño: "${nicho}". Devuelva {"pt": "..."}`, { temperature: 0 });
      if (t?.pt) nicho = String(t.pt).trim();
    } catch { /* se usa tal cual */ }
  }
  const [amz, info] = await Promise.all([
    amazonKindle(nicho).catch((e) => { errores.push(`Amazon Brasil: ${e.message}`); return []; }),
    paginasInfoprodutos(nicho).catch((e) => { errores.push(`Hotmart/Kiwify: ${e.message}`); return []; }),
  ]);
  const fuentes = [...info, ...amz];
  console.log(`[radar] Páginas reales leídas: ${info.length} de Hotmart/Kiwify/Eduzz, ${amz.length} de Amazon Brasil`);
  if (!fuentes.length) {
    return { productos: [], sources: [], reales: true, errores,
      mensaje: 'No se pudo leer ninguna página real ahora mismo (sin conexión o las páginas bloquearon la consulta). Inténtelo de nuevo en unos minutos o use "Analizar una página de venta concreta".' };
  }

  const bloques = fuentes.map((f, i) => `### FUENTE ${i}
Plataforma: ${f.plataforma}${f.posicion ? `\nPosición en el ranking de Amazon Brasil: #${f.posicion}${nicho ? ` (búsqueda "${nicho}", ordenada por más vendidos)` : ' (más vendidos Kindle)'}` : ''}
Título: ${f.titulo}
Texto de la página:
"""${(f.texto || '').slice(0, f.posicion ? 500 : 3000)}"""`).join('\n\n');

  const prompt = `Estas son páginas REALES leídas ahora mismo de Amazon Brasil y de plataformas de infoprodutos brasileñas.
${nicho ? `El usuario busca el nicho "${nicho}".` : ''}

${bloques}

Elija hasta 10 FUENTES que sean productos digitales vendibles (ebook, guía, planner, plantillas, curso con PDF)
y que resuelvan un problema concreto${nicho ? ` del nicho "${nicho}"` : ''}. Descarte páginas que no sean un producto
(listados genéricos, artículos de blog, páginas de error o de login).

Devuelva este JSON (textos en español salvo el nombre):
{
  "productos": [
    {
      "fuente": número de la FUENTE,
      "nombre": "nombre tal como aparece en la página",
      "problema": "problema concreto que resuelve",
      "promesa": "promesa principal según la página",
      "publico": "a quién va dirigido",
      "formato": "ebook | planner | plantillas | guía | checklist | curso | otro",
      "precio": "precio tal como aparece, o sin dato",
      "senales": ["señales de venta QUE APARECEN en el texto: posición en ranking, nº de reseñas/avaliações, nota, 'mais vendido', nº de alunos..."],
      "bonos": [{"nombre": "nombre del bono tal como aparece", "tipo": "checklist | plantilla | planilla | guía | recetario | planner | videoclases | grupo/comunidad | otro", "descripcion": "qué aporta, en español"}],
      "demanda_brasil": 1-5,
      "competencia_es": 1-5,
      "interes_hispano": 1-5,
      "oportunidad": 0-100,
      "por_que": "por qué es (o no) una oportunidad en español, 1-2 frases",
      "idea_es": "idea de producto ORIGINAL en español que resuelva el mismo problema, con un enfoque propio"
    }
  ]
}
"demanda_brasil" se basa SOLO en las señales reales (mejor posición en el ranking y más reseñas = más demanda).
"competencia_es" e "interes_hispano" son su valoración como analista. Los bonos SOLO si aparecen en el texto.`;

  const json = await generateJSON('radar', prompt, { system: SYSTEM_RADAR, temperature: 0.3 });
  const vistos = new Set();
  const productos = (json.productos || [])
    .filter((p) => Number.isInteger(Number(p.fuente)) && fuentes[Number(p.fuente)] && !vistos.has(Number(p.fuente)) && vistos.add(Number(p.fuente)))
    .map((p) => {
      const f = fuentes[Number(p.fuente)];
      // La URL y la plataforma salen de la página leída, nunca de la IA
      const senales = [...(p.senales || [])];
      if (f.posicion && !senales.some((s) => s.includes('#'))) senales.unshift(`#${f.posicion} en Amazon Brasil`);
      return { ...p, url: f.url, plataforma: f.plataforma, senales, verificado: true };
    })
    .sort((a, b) => (b.oportunidad || 0) - (a.oportunidad || 0));
  const sources = fuentes.map((f) => ({ title: `${f.plataforma}: ${f.titulo}`.slice(0, 90), url: f.url }));
  return { productos, sources, reales: true, errores };
}

/** Analiza una página de venta (URL o texto pegado) y extrae el problema y la promesa. */
export async function analizarPagina({ url = '', texto = '' }) {
  let contenido = texto;
  if (!contenido && url) {
    try {
      // Chrome real: funciona también con páginas que se cargan con JavaScript (Hotmart, Kiwify...)
      contenido = (await abrirPagina(url, { espera: 2500 })).texto;
    } catch {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) }).catch(() => null);
      if (!res?.ok) throw new Error('No se pudo abrir la página. Pegue el texto de la página.');
      contenido = htmlToText(await res.text());
    }
  }
  if (!contenido) throw new Error('Indique una URL o pegue el texto de la página de venta.');

  const prompt = `Esta es una página de venta de un producto digital (probablemente en portugués).
Analícela SOLO para entender qué problema resuelve y por qué se vende. No copie su texto.

PÁGINA:
"""${contenido.slice(0, 15000)}"""

Devuelva este JSON (todo en español):
{
  "nombre": "", "problema": "", "promesa": "", "publico": "", "formato": "", "precio": "",
  "estructura_visible": ["temas o módulos que se mencionan"],
  "bonos": [{"nombre": "nombre del bono en portugués", "tipo": "checklist | plantilla | planilla | guía | recetario | planner | videoclases | grupo/comunidad | otro", "descripcion": "qué aporta, en español"}],
  "puntos_fuertes": ["por qué vende"],
  "puntos_debiles": ["qué le falta o se puede mejorar"],
  "idea_es": "idea de producto ORIGINAL en español que resuelva el mismo problema, mejor y con enfoque propio"
}`;
  return generateJSON('analizar', prompt);
}

/** Normaliza la lista de bonos del producto original (texto o objetos) a objetos. */
export function bonosOrigen(p) {
  return (p.bonos || []).map((b) => (typeof b === 'string' ? { nombre: b, tipo: '', descripcion: '' } : b))
    .filter((b) => b.nombre).slice(0, 8);
}

/** Convierte un producto del radar/analizador en la descripción inicial del ebook propio. */
export function replicarDescripcion(p) {
  return [
    p.idea_es || '',
    p.problema ? `Problema que resuelve: ${p.problema}.` : '',
    p.publico ? `Público: ${p.publico}, adaptado a lectores hispanohablantes.` : '',
    p.puntos_debiles?.length ? `Debe mejorar lo que les falta a otros: ${p.puntos_debiles.join('; ')}.` : '',
  ].filter(Boolean).join(' ');
}
