// Radar Brasil: busca productos digitales (PDF/ebook) que se venden en Brasil
// y mide la oportunidad de crear una versión ORIGINAL en español.
import { searchJSON, generateJSON } from './ai.js';

const SYSTEM_RADAR = `Eres un analista de mercado de productos digitales (infoprodutos) de Brasil y Latinoamérica.
Usas la búsqueda de Google para encontrar datos reales y recientes. Nunca inventas productos, URLs ni cifras:
si un dato no aparece en las fuentes, escribe "sin dato". Respondes SOLO con JSON válido, sin texto extra.`;

export async function radarBrasil({ nicho = '' }) {
  const foco = nicho
    ? `del nicho "${nicho}" (busque también los términos en portugués)`
    : 'de cualquier nicho que resuelva problemas concretos (dinero, salud, relaciones, maternidad, mascotas, cocina, emprendimiento, productividad...)';

  const prompt = `Busque en Google productos digitales en formato ebook, PDF, guía, planner o plantillas ${foco}
que se estén vendiendo bien AHORA en Brasil en Hotmart, Kiwify, Eduzz, Monetizze o Amazon.com.br.
Señales de venta a buscar: "mais vendidos", temperatura alta en Hotmart, muchos afiliados, anuncios activos
durante meses, muchas reseñas, presencia en rankings.

De cada producto anote también los BONOS que ofrece en su página de venta (si no los encuentra, lista vacía).
Para cada producto (entre 6 y 10), compruebe también si ya existe algo parecido EN ESPAÑOL
(Hotmart en español, Amazon en español, Google en México, Colombia, España, Argentina).

Devuelva este JSON:
{
  "productos": [
    {
      "nombre": "nombre original en portugués",
      "plataforma": "Hotmart | Kiwify | Eduzz | Monetizze | Amazon | otra",
      "url": "URL encontrada o sin dato",
      "problema": "problema concreto que resuelve, en español",
      "promesa": "promesa principal de venta, en español",
      "publico": "a quién va dirigido",
      "formato": "ebook | planner | plantillas | guía | checklist | otro",
      "precio": "precio en BRL o sin dato",
      "senales": ["señales de venta encontradas"],
      "bonos": [{"nombre": "nombre del bono en portugués", "tipo": "checklist | plantilla | planilla | guía | recetario | planner | videoclases | grupo/comunidad | otro", "descripcion": "qué aporta, en español"}],
      "demanda_brasil": 1-5,
      "competencia_es": 1-5,
      "interes_hispano": 1-5,
      "oportunidad": 0-100,
      "por_que": "por qué es (o no) una oportunidad en español, 1-2 frases",
      "idea_es": "idea de producto ORIGINAL en español que resuelva el mismo problema, con un enfoque propio"
    }
  ]
}
"oportunidad" sube con más demanda en Brasil y más interés hispano, y baja con más competencia en español.
Ordene de mayor a menor oportunidad.`;

  const { json, sources, sinBusqueda } = await searchJSON('radar', prompt, { system: SYSTEM_RADAR });
  const productos = (json.productos || []).sort((a, b) => (b.oportunidad || 0) - (a.oportunidad || 0));
  return { productos, sources, sinBusqueda: !!sinBusqueda };
}

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Analiza una página de venta (URL o texto pegado) y extrae el problema y la promesa. */
export async function analizarPagina({ url = '', texto = '' }) {
  let contenido = texto;
  if (!contenido && url) {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (VisionFlow analizador)' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`No se pudo abrir la página (${res.status}). Pegue el texto de la página.`);
    contenido = htmlToText(await res.text());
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
