// Fuentes REALES para el radar: se abren páginas de verdad desde el ordenador del usuario
// (ranking de más vendidos de Amazon Brasil, páginas de Hotmart/Kiwify/Eduzz encontradas con un buscador).
// La IA solo lee y resume lo que dicen esas páginas: nunca inventa productos ni URLs.
import { browser } from './pdf.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const decodeHtml = (s = '') => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<[^>]+>/g, '').trim();

/** Abre una página con Chrome (como un navegador normal) y devuelve su texto visible. */
export async function abrirPagina(url, { evaluar, espera = 1500 } = {}) {
  const b = await browser();
  const page = await b.newPage();
  try {
    await page.setUserAgent(UA);
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'pt-BR,pt;q=0.9,es;q=0.8' });
    await page.setViewport({ width: 1366, height: 900 });
    await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
    await page.setRequestInterception(true);
    page.on('request', (r) => (['image', 'media', 'font'].includes(r.resourceType()) ? r.abort() : r.continue()));
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await new Promise((r) => setTimeout(r, espera));
    const titulo = await page.title();
    const final = page.url();
    const datos = evaluar ? await page.evaluate(evaluar) : null;
    const texto = await page.evaluate(() => document.body?.innerText || '');
    return { titulo, url: final, texto: texto.replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim(), datos };
  } finally {
    await page.close().catch(() => {});
  }
}

// ---------- Buscador web (sin clave): DuckDuckGo y, si falla, Bing ----------
export function parsearDuckDuckGo(html) {
  const out = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    let href = decodeHtml(m[1]);
    const u = href.match(/[?&]uddg=([^&]+)/);
    if (u) href = decodeURIComponent(u[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    if (href.startsWith('http') && !/duckduckgo\.com\/y\.js/.test(href)) out.push({ url: href, titulo: decodeHtml(m[2]) });
  }
  return out;
}

/** Bing a veces da enlaces de redirección (bing.com/ck/a?...&u=a1<base64>): se saca la URL real. */
export function urlRealBing(href) {
  const m = href.match(/[?&]u=a1([^&]+)/);
  if (!/bing\.com\/ck\//.test(href) || !m) return href;
  try { return Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return href; }
}

export function parsearBing(html) {
  const out = [];
  const re = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const href = urlRealBing(decodeHtml(m[1]));
    if (href.startsWith('http')) out.push({ url: href, titulo: decodeHtml(m[2]) });
  }
  return out;
}

export async function buscarWeb(q) {
  try {
    const res = await fetch('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', 'Accept-Language': 'pt-BR,pt;q=0.9' },
      body: new URLSearchParams({ q, kl: 'br-pt' }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const r = parsearDuckDuckGo(await res.text());
      if (r.length) return r;
    }
  } catch (e) { console.warn('[radar] DuckDuckGo no respondió:', e.message); }
  try {
    const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=pt-BR&cc=BR`, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR,pt;q=0.9' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const r = parsearBing(await res.text());
      if (r.length) return r;
    }
  } catch (e) { console.warn('[radar] Bing no respondió:', e.message); }
  // Último recurso: el buscador abierto con Chrome, como lo haría una persona
  for (const url of [
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}&kl=br-pt`,
    `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=pt-BR&cc=BR`,
  ]) {
    try {
      const { datos } = await abrirPagina(url, {
        espera: 1500,
        evaluar: () => [...document.querySelectorAll('a.result__a, li.b_algo h2 a')]
          .map((a) => ({ url: a.href, titulo: a.innerText.trim() })),
      });
      const r = (datos || []).map((d) => {
        let u = urlRealBing(d.url);
        const dd = u.match(/[?&]uddg=([^&]+)/);
        if (dd) u = decodeURIComponent(dd[1]);
        return { ...d, url: u };
      }).filter((d) => d.url.startsWith('http'));
      if (r.length) return r;
    } catch (e) { console.warn('[radar] Buscador con Chrome falló:', e.message); }
  }
  return [];
}

// ---------- Amazon Brasil: ranking real de ebooks Kindle ----------
export function extraerAmazon() {
  // Se ejecuta DENTRO de la página de Amazon
  const items = [];
  const cards = document.querySelectorAll('div[data-component-type="s-search-result"], div[id^="gridItemRoot"], .zg-grid-general-faceout');
  cards.forEach((c, i) => {
    const a = c.querySelector('a[href*="/dp/"]');
    if (!a) return;
    const titulo = (c.querySelector('h2')?.innerText || c.querySelector('[class*="line-clamp"]')?.innerText || a.innerText || '').trim();
    const rank = (c.querySelector('.zg-bdg-text')?.innerText || '').replace('#', '').trim();
    items.push({ posicion: rank || String(i + 1), titulo, url: a.href.split('?')[0].split('/ref=')[0], texto: c.innerText.slice(0, 500) });
  });
  return items;
}

export async function amazonKindle(nicho) {
  const url = nicho
    ? `https://www.amazon.com.br/s?k=${encodeURIComponent(nicho)}&i=digital-text&s=exact-aware-popularity-rank`
    : 'https://www.amazon.com.br/gp/bestsellers/digital-text';
  const { datos, texto } = await abrirPagina(url, { evaluar: extraerAmazon, espera: 2000 });
  if (!datos?.length && /captcha|robot/i.test(texto)) throw new Error('Amazon pidió un captcha');
  const vistos = new Set();
  return (datos || []).filter((d) => d.titulo && !vistos.has(d.url) && vistos.add(d.url)).slice(0, 12)
    .map((d) => ({ ...d, plataforma: 'Amazon Brasil (Kindle)', origen: url }));
}

// ---------- Hotmart / Kiwify / Eduzz: páginas reales encontradas con el buscador ----------
const PLATAFORMAS = [
  { nombre: 'Hotmart', re: /hotmart\.com\/(pt-br\/)?(marketplace\/produtos|product)|go\.hotmart\.com|pay\.hotmart\.com/i },
  { nombre: 'Kiwify', re: /kiwify\.com\.br/i },
  { nombre: 'Eduzz', re: /eduzz\.com|sun\.eduzz/i },
  { nombre: 'Monetizze', re: /monetizze\.com\.br/i },
];
const plataformaDe = (url) => PLATAFORMAS.find((p) => p.re.test(url))?.nombre;

export async function paginasInfoprodutos(nicho, max = 8) {
  const tema = nicho || 'ebook mais vendido';
  const consultas = [
    `site:hotmart.com/pt-br/marketplace/produtos ${tema} ebook`,
    `hotmart ${tema} ebook pdf bônus`,
    `kiwify ${tema} ebook pdf`,
    `eduzz ${tema} ebook`,
  ];
  const urls = new Map();
  for (const q of consultas) {
    const res = await buscarWeb(q);
    for (const r of res) {
      const plat = plataformaDe(r.url);
      if (plat && !urls.has(r.url)) urls.set(r.url, { ...r, plataforma: plat });
    }
    if (urls.size >= max * 2) break;
  }
  const lista = [...urls.values()].slice(0, max);
  console.log(`[radar] El buscador encontró ${urls.size} páginas de Hotmart/Kiwify/Eduzz`);
  if (!lista.length) throw new Error('el buscador no devolvió páginas de Hotmart/Kiwify/Eduzz para ese nicho');
  const out = [];
  let ultimoError = '';
  // Se abren de 3 en 3 para no tardar demasiado
  for (let i = 0; i < lista.length; i += 3) {
    const lote = await Promise.allSettled(lista.slice(i, i + 3).map((r) => abrirPagina(r.url)));
    lote.forEach((x, j) => {
      const r = lista[i + j];
      if (x.status === 'fulfilled' && x.value.texto.length > 200) {
        out.push({ plataforma: r.plataforma, titulo: x.value.titulo || r.titulo, url: x.value.url, texto: x.value.texto.slice(0, 3500) });
      } else if (x.status === 'rejected') ultimoError = x.reason?.message || String(x.reason);
    });
  }
  if (!out.length) throw new Error(`se encontraron ${lista.length} páginas pero no se pudieron abrir${ultimoError ? ` (${ultimoError.slice(0, 160)})` : ''}`);
  return out;
}
