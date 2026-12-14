// Maquetación: HTML + CSS -> PDF/PNG con Chrome (Puppeteer).
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';

let browserPromise;

// Si el Chrome que descarga Puppeteer no está, se usa el Chrome o Edge que ya tiene instalado el ordenador
function chromeInstalado() {
  const env = process.env;
  const candidatos = [
    env.CHROME_PATH, env.PUPPETEER_EXECUTABLE_PATH,
    `${env.PROGRAMFILES || 'C:\\Program Files'}\\Google\\Chrome\\Application\\chrome.exe`,
    `${env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'}\\Google\\Chrome\\Application\\chrome.exe`,
    env.LOCALAPPDATA && `${env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${env.PROGRAMFILES || 'C:\\Program Files'}\\Microsoft\\Edge\\Application\\msedge.exe`,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidatos.find((c) => existsSync(c));
}

export function browser() {
  if (!browserPromise) {
    const opciones = { headless: true, args: ['--no-sandbox'] };
    let propio = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
    if (!propio) {
      try { if (!existsSync(puppeteer.executablePath())) propio = chromeInstalado(); } catch { propio = chromeInstalado(); }
    }
    browserPromise = puppeteer.launch({ ...opciones, executablePath: propio || undefined })
      .catch(async (e) => {
        const alt = chromeInstalado();
        if (alt && alt !== propio) return puppeteer.launch({ ...opciones, executablePath: alt });
        throw e;
      })
      .catch((e) => { browserPromise = null; throw e; });
  }
  return browserPromise;
}

const esc = (s = '') => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// **negrita** en el texto de la IA
const rich = (s = '') => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

export function bloquesHTML(bloques = []) {
  return bloques.map((b) => {
    const items = (b.items || []).map((i) => `<li>${rich(i)}</li>`).join('');
    switch (b.tipo) {
      case 'h3': return `<h3>${rich(b.texto)}</h3>`;
      case 'lista': return `<ul>${items}</ul>`;
      case 'pasos': return `<ol class="pasos">${items}</ol>`;
      case 'consejo': return `<div class="box consejo"><b>Consejo</b><p>${rich(b.texto)}</p></div>`;
      case 'ejercicio': return `<div class="box ejercicio"><b>Ejercicio</b><p>${rich(b.texto)}</p>${items ? `<ul class="check">${items}</ul>` : ''}</div>`;
      case 'cita': return `<blockquote>${rich(b.texto)}</blockquote>`;
      case 'tabla': {
        const [head = [], ...rows] = b.filas || [];
        return `<table><thead><tr>${head.map((h) => `<th>${rich(h)}</th>`).join('')}</tr></thead>
          <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${rich(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      }
      default: return `<p>${rich(b.texto)}</p>`;
    }
  }).join('\n');
}

const BASE_CSS = `
@page { size: A4; margin: 22mm 20mm 24mm; }
* { box-sizing: border-box; }
body { font-family: Georgia, 'Times New Roman', serif; color: #1f2933; font-size: 11.5pt; line-height: 1.6; margin: 0; }
h1, h2, h3, .sans { font-family: 'Segoe UI', Helvetica, Arial, sans-serif; }
h3 { color: #0f5b66; font-size: 14pt; margin: 1.4em 0 .4em; }
p { margin: .55em 0; text-align: justify; }
ul, ol { padding-left: 1.3em; } li { margin: .25em 0; }
ol.pasos { counter-reset: p; list-style: none; padding-left: 0; }
ol.pasos li { counter-increment: p; position: relative; padding-left: 2.2em; margin: .5em 0; }
ol.pasos li::before { content: counter(p); position: absolute; left: 0; top: 0; width: 1.6em; height: 1.6em; border-radius: 50%;
  background: #0f5b66; color: #fff; font: bold 9.5pt/1.6em sans-serif; text-align: center; }
.box { border-radius: 10px; padding: .8em 1em; margin: 1em 0; break-inside: avoid; font-family: 'Segoe UI', Arial, sans-serif; font-size: 10.5pt; }
.box b { display: block; text-transform: uppercase; letter-spacing: .08em; font-size: 8.5pt; margin-bottom: .2em; }
.consejo { background: #e6f4f1; border-left: 5px solid #14917f; } .consejo b { color: #0d7466; }
.ejercicio { background: #fff6e0; border-left: 5px solid #e3a21a; } .ejercicio b { color: #a86f00; }
ul.check { list-style: none; padding-left: .2em; } ul.check li::before { content: '☐  '; }
blockquote { margin: 1em 0; padding: .4em 1em; border-left: 4px solid #c9a227; font-style: italic; color: #4a5560; }
table { width: 100%; border-collapse: collapse; margin: 1em 0; font: 10pt 'Segoe UI', Arial, sans-serif; break-inside: avoid; }
th { background: #0f5b66; color: #fff; text-align: left; } th, td { padding: .45em .6em; border: 1px solid #d5dde3; }
tr:nth-child(even) td { background: #f4f7f9; }
.salto { break-before: page; }
`;

const COVER_CSS = `
.cover { width: 600px; height: 800px; position: relative; overflow: hidden; background: #111 center/cover no-repeat;
  font-family: 'Segoe UI', Helvetica, Arial, sans-serif; color: #fff; }
.cover .shade { position: absolute; inset: 0; }
.cover .t { position: absolute; left: 44px; right: 44px; }
.cover h1 { margin: 0; line-height: 1.02; }
.cover .sub { margin-top: 18px; font-size: 19px; line-height: 1.35; }
.cover .autor { position: absolute; bottom: 34px; left: 0; right: 0; text-align: center; letter-spacing: .25em; font-size: 14px; text-transform: uppercase; }
.d1 .shade { background: linear-gradient(180deg, rgba(5,10,25,.88) 0%, rgba(5,10,25,.25) 55%, rgba(5,10,25,.8) 100%); }
.d1 .t { top: 56px; text-align: center; } .d1 h1 { font-family: Georgia, 'Times New Roman', serif; font-size: 50px; font-weight: 400; text-shadow: 0 2px 12px rgba(0,0,0,.6); }
.d1 .sub { font-size: 15px; text-transform: uppercase; letter-spacing: .06em; font-weight: 600; }
.d1 .sub { color: #f2c86b; }
.d2 .shade { background: linear-gradient(180deg, rgba(0,0,0,.15) 0%, rgba(0,0,0,.2) 45%, rgba(0,0,0,.9) 100%); }
.d2 .t { top: 46px; } .d2 h1 { font-size: 62px; font-weight: 900; text-transform: uppercase; letter-spacing: -.01em; line-height: .95;
  background: #f6c343; color: #111; display: inline; box-decoration-break: clone; -webkit-box-decoration-break: clone; padding: 2px 10px; }
.d2 .sub { position: absolute; top: 640px; left: 0; right: 0; font-size: 18px; font-weight: 600; }
.d3 .shade { background: linear-gradient(180deg, rgba(255,255,255,.92) 0%, rgba(255,255,255,.75) 38%, rgba(255,255,255,0) 60%); }
.d3 .t { top: 64px; text-align: center; color: #2b2b2b; } .d3 h1 { font-family: Georgia, serif; font-size: 46px; font-weight: 400; }
.d3 .sub { color: #a8322d; font-family: Georgia, serif; font-style: italic; } .d3 .autor { color: #2b2b2b; }
`;

const marcaAgua = (img = '') => img.includes('.p.');

function coverHTML({ titulo, subtitulo, autor, imagen, diseno }) {
  const recorte = marcaAgua(imagen) ? 'background-size:auto 110%;background-position:center top;' : '';
  return `<div class="cover d${diseno}" style="background-image:url('${imagen}');${recorte}"><div class="shade"></div>
    <div class="t"><h1>${esc(titulo)}</h1><div class="sub">${esc(subtitulo)}</div></div>
    ${autor ? `<div class="autor">${esc(autor)}</div>` : ''}</div>`;
}

async function withPage(dir, name, html, fn) {
  const file = path.join(dir, `_${name}.html`);
  let page;
  try {
    await fs.writeFile(file, html);
    page = await (await browser()).newPage();
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    return await fn(page);
  } finally {
    await page?.close();
    await fs.rm(file, { force: true });
  }
}

/** PNG de la portada (600x800) para elegir y para la primera página del PDF. */
export async function renderCoverPreview(dir, cover) {
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0}${COVER_CSS}</style>${coverHTML(cover)}`;
  const out = `portada${cover.diseno}_final.png`;
  await withPage(dir, out, html, async (page) => {
    await page.setViewport({ width: 600, height: 800, deviceScaleFactor: 2 });
    await page.screenshot({ path: path.join(dir, out) });
  });
  return out;
}

async function countPages(file) {
  const buf = await fs.readFile(file, 'latin1');
  return (buf.match(/\/Type\s*\/Page[^s]/g) || []).length;
}

const footer = (titulo) => `<div style="width:100%;font:8px Arial,sans-serif;color:#8a96a0;padding:0 20mm;display:flex;justify-content:space-between">
  <span>${esc(titulo)}</span><span class="pageNumber"></span></div>`;

export async function renderEbookPDF(dir, d) {
  const portada = d.portadas?.find((p) => p.diseno === d.portadaElegida) || d.portadas?.[0];
  const indice = d.capitulos.map((c, i) => `<li><span>${String(i + 1).padStart(2, '0')}</span>${esc(c.titulo)}</li>`).join('');
  const capitulos = d.capitulos.map((c, i) => `
    <section class="cap salto">
      <div class="num">${String(i + 1).padStart(2, '0')}</div>
      <h2>${esc(c.titulo)}</h2>
      <p class="resumen">${esc(c.resumen)}</p>
      ${c.imagen ? `<div class="ilus${marcaAgua(c.imagen) ? ' recorte' : ''}"><img src="${c.imagen}"></div>` : ''}
      ${bloquesHTML(c.bloques)}
      ${c.puntos_clave?.length ? `<div class="clave"><b>Puntos clave</b><ul>${c.puntos_clave.map((k) => `<li>${rich(k)}</li>`).join('')}</ul></div>` : ''}
    </section>`).join('');

  const html = `<!doctype html><html lang="es"><meta charset="utf-8"><style>${BASE_CSS}
  .portada { width: 100%; height: 252mm; display: flex; align-items: center; justify-content: center; }
  .portada img { max-width: 100%; max-height: 100%; box-shadow: 0 10px 30px rgba(0,0,0,.25); }
  .titulo { height: 240mm; display: flex; flex-direction: column; justify-content: center; text-align: center; }
  .titulo h1 { font-size: 30pt; color: #0f2f3a; margin: 0 0 .3em; } .titulo p { text-align: center; font-size: 14pt; color: #4a5560; }
  .indice h2, .intro h2, .fin h2 { font-size: 22pt; color: #0f2f3a; border-bottom: 3px solid #c9a227; padding-bottom: .2em; }
  .indice ol { list-style: none; padding: 0; font-family: 'Segoe UI', Arial, sans-serif; font-size: 12.5pt; }
  .indice li { padding: .55em 0; border-bottom: 1px dotted #c3ccd3; } .indice li span { color: #c9a227; font-weight: 700; margin-right: 1em; }
  .cap .num { font: 800 46pt 'Segoe UI', Arial, sans-serif; color: #c9a227; line-height: 1; }
  .cap h2 { font-size: 23pt; color: #0f2f3a; margin: .1em 0 .2em; line-height: 1.15; }
  .cap .resumen { font-style: italic; color: #5b6770; text-align: left; }
  .ilus { width: 100%; aspect-ratio: 16/9; border-radius: 10px; margin: .8em 0 1em; overflow: hidden; }
  .ilus img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .ilus.recorte img { height: 110%; object-position: center top; }
  .clave { background: #0f2f3a; color: #fff; border-radius: 10px; padding: .9em 1.2em; margin-top: 1.4em; break-inside: avoid; font-family: 'Segoe UI', Arial, sans-serif; font-size: 10.5pt; }
  .clave b { color: #f2c86b; text-transform: uppercase; letter-spacing: .08em; font-size: 8.5pt; }
  .fuentes li { font-size: 10pt; }
  </style><body>
  ${portada ? `<div class="portada"><img src="${portada.preview}"></div>` : ''}
  <div class="titulo salto"><h1>${esc(d.titulo)}</h1><p>${esc(d.subtitulo)}</p>${d.autor ? `<p class="sans">${esc(d.autor)}</p>` : ''}</div>
  <div class="indice salto"><h2>Contenido</h2><ol><li><span>··</span>Introducción</li>${indice}<li><span>··</span>Conclusión y plan de acción</li></ol></div>
  <div class="intro salto"><h2>Introducción</h2>${bloquesHTML(d.introduccion)}</div>
  ${capitulos}
  <div class="fin salto"><h2>Conclusión y plan de acción</h2>${bloquesHTML(d.conclusion)}
    ${d.fuentes?.length ? `<h3>Fuentes y lecturas recomendadas</h3><ul class="fuentes">${d.fuentes.map((f) => `<li>${rich(f)}</li>`).join('')}</ul>` : ''}
  </div></body></html>`;

  const out = 'ebook.pdf';
  await withPage(dir, 'ebook', html, (page) => page.pdf({
    path: path.join(dir, out), format: 'A4', printBackground: true,
    displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: footer(d.titulo),
  }));
  return { file: out, paginas: await countPages(path.join(dir, out)) };
}

export async function renderBonusPDF(dir, b) {
  const html = `<!doctype html><html lang="es"><meta charset="utf-8"><style>${BASE_CSS}
  .head { background: #0f2f3a; color: #fff; border-radius: 12px; padding: 1.4em 1.6em; margin-bottom: 1.2em; }
  .head small { color: #f2c86b; letter-spacing: .15em; text-transform: uppercase; font: 700 8.5pt sans-serif; }
  .head h1 { margin: .2em 0; font-size: 22pt; } .head p { color: #cfd8dc; text-align: left; margin: 0; }
  </style><body><div class="head"><small>Bono ${b.numero} · ${esc(b.ebook)}</small><h1>${esc(b.titulo)}</h1><p>${esc(b.descripcion)}</p></div>
  ${bloquesHTML(b.bloques)}</body></html>`;
  const out = `bono${b.numero}.pdf`;
  await withPage(dir, out, html, (page) => page.pdf({ path: path.join(dir, out), format: 'A4', printBackground: true }));
  return out;
}

export async function renderSalesPage(dir, d, t, { precio, enlacePago }) {
  const portada = d.portadas?.find((p) => p.diseno === d.portadaElegida) || d.portadas?.[0];
  const li = (arr = []) => arr.map((x) => `<li>${rich(x)}</li>`).join('');
  const boton = `<a class="btn" href="${esc(enlacePago || '#')}">${esc(t.cta || 'Quiero mi ebook')}${precio ? ` · ${esc(precio)}` : ''}</a>`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.titulo)}</title><style>
body{margin:0;font-family:'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2933;background:#f7f5f0;line-height:1.6}
.wrap{max-width:860px;margin:0 auto;padding:0 22px} header{background:#0f2f3a;color:#fff;padding:56px 0}
header .wrap{display:grid;grid-template-columns:1.3fr 1fr;gap:36px;align-items:center}
h1{font-size:2.3rem;line-height:1.15;margin:0 0 .4em} header p{color:#cfe0e3;font-size:1.15rem}
header img{width:100%;border-radius:8px;box-shadow:0 20px 40px rgba(0,0,0,.4)}
.btn{display:inline-block;background:#f6b93b;color:#1a1a1a;font-weight:800;padding:16px 28px;border-radius:999px;text-decoration:none;font-size:1.1rem;margin-top:12px}
section{padding:40px 0;border-bottom:1px solid #e5e1d8} h2{color:#0f2f3a;font-size:1.6rem}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px} .card{background:#fff;border-radius:12px;padding:18px 22px}
ul{padding-left:1.2em} details{background:#fff;border-radius:10px;padding:12px 18px;margin:10px 0} summary{font-weight:700;cursor:pointer}
.center{text-align:center} @media(max-width:720px){header .wrap,.grid{grid-template-columns:1fr} h1{font-size:1.8rem}}
</style></head><body>
<header><div class="wrap"><div><h1>${esc(t.titular)}</h1><p>${esc(t.subtitular)}</p>${boton}</div>
${portada ? `<img src="${portada.preview}" alt="Portada">` : ''}</div></header>
<div class="wrap">
<section><h2>¿Te pasa esto?</h2><p>${rich(t.problema)}</p></section>
<section><h2>Lo que vas a lograr</h2><ul>${li(t.beneficios)}</ul></section>
<section><h2>Contenido del ebook</h2><ol>${li(d.capitulos.map((c) => c.titulo))}</ol>
${d.bonos?.length ? `<h2>Bonos incluidos</h2><ul>${li(d.bonos.map((b) => `**${b.titulo}**: ${b.descripcion}`))}</ul>` : ''}</section>
<section class="grid"><div class="card"><h2>Es para ti si…</h2><ul>${li(t.para_quien)}</ul></div>
<div class="card"><h2>No es para ti si…</h2><ul>${li(t.no_es_para)}</ul></div></section>
<section><h2>Garantía</h2><p>${rich(t.garantia)}</p></section>
<section><h2>Preguntas frecuentes</h2>${(t.faq || []).map((f) => `<details><summary>${esc(f.p)}</summary><p>${rich(f.r)}</p></details>`).join('')}</section>
<section class="center">${boton}</section></div></body></html>`;
  const out = 'pagina-venta.html';
  await fs.writeFile(path.join(dir, out), html);
  return out;
}
