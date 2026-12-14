const $ = (s) => document.querySelector(s);
const esc = (s = '') => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function api(url, body) {
  const res = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Error');
  return data;
}

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.add('hidden'), 7000);
}

async function busy(btn, fn) {
  const txt = btn.textContent; btn.disabled = true; btn.classList.add('spin');
  try { return await fn(); } catch (e) { toast(e.message); } finally { btn.disabled = false; btn.classList.remove('spin'); btn.textContent = txt; }
}

// ---------- Pestañas ----------
function tab(name) {
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
  if (name === 'mis') cargarMis();
}
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => tab(b.dataset.tab)));

api('/api/estado').then((s) => {
  const m = $('#modo');
  if (s.demo) { m.textContent = 'MODO DEMO · sin clave de Gemini'; m.classList.add('demo'); }
  else m.textContent = `Gemini · ${s.modelo}`;
});

// ---------- Radar ----------
const color = (n) => (n >= 75 ? '#3ccf91' : n >= 50 ? '#f6a623' : '#ff6b6b');
const estrellas = (n) => '●'.repeat(n || 0) + '○'.repeat(5 - (n || 0));

function tarjetaProducto(p, i) {
  return `<div class="prod">
    <div class="score" style="border-color:${color(p.oportunidad)};color:${color(p.oportunidad)}">${p.oportunidad ?? '?'}</div>
    <div>
      <h3>${esc(p.nombre)}</h3>
      <div class="meta">${esc(p.plataforma)} · ${esc(p.formato)} · ${esc(p.precio)}
        ${p.url && p.url.startsWith('http') ? ` · <a href="${esc(p.url)}" target="_blank" style="color:inherit">${p.verificado ? '✅ ver página real' : 'ver página'}</a>` : ''}</div>
      <div><b>Problema:</b> ${esc(p.problema)}</div>
      <div><b>Promesa:</b> ${esc(p.promesa)}</div>
      <div class="tags">
        <span class="tag">Demanda Brasil ${estrellas(p.demanda_brasil)}</span>
        <span class="tag">Competencia en español ${estrellas(p.competencia_es)}</span>
        <span class="tag">Interés hispano ${estrellas(p.interes_hispano)}</span>
        ${(p.senales || []).map((s) => `<span class="tag">${esc(s)}</span>`).join('')}
      </div>
      <p class="muted small">${esc(p.por_que)}</p>
      ${(p.bonos || []).length ? `<div class="bonosOrig">🎁 <b>Bonos del original (se replican en español):</b>
        ${p.bonos.map((b) => `<span class="tag">${esc(typeof b === 'string' ? b : b.nombre)}${b.tipo ? ` · ${esc(b.tipo)}` : ''}</span>`).join('')}</div>` : ''}
      <div class="idea">💡 <b>Tu versión en español:</b> ${esc(p.idea_es)}</div>
      <button class="primary" data-replicar="${i}">Crear mi versión original en español →</button>
    </div></div>`;
}

let productos = [];
function mostrarProductos(list, sources = []) {
  productos = list;
  $('#radarRes').innerHTML = `<div class="aviso">Las plataformas no publican cifras de ventas: la puntuación se calcula con señales públicas
    (rankings, afiliados, anuncios, reseñas). Compruebe los datos antes de invertir. Nunca copie ni traduzca el contenido de otro autor:
    el replicador crea un ebook <b>nuevo</b> que resuelve el mismo problema.</div>` +
    list.map(tarjetaProducto).join('') +
    (sources.length ? `<div class="fuentes"><b>Fuentes consultadas:</b> ${sources.map((s) => `<a href="${esc(s.url)}" target="_blank">${esc(s.title)}</a>`).join(' · ')}</div>` : '');
  document.querySelectorAll('[data-replicar]').forEach((b) => (b.onclick = () => replicar(productos[b.dataset.replicar])));
}

$('#btnRadar').onclick = (e) => busy(e.target, async () => {
  $('#radarRes').innerHTML = '<p class="muted">Leyendo páginas reales: ranking de más vendidos de Amazon Brasil y páginas de Hotmart, Kiwify y Eduzz… (puede tardar 1-2 minutos)</p>';
  const r = await api('/api/radar', { nicho: $('#nicho').value });
  if (!r.productos.length) {
    return ($('#radarRes').innerHTML = `<p class="muted">${esc(r.mensaje || 'No se encontraron productos en las páginas leídas. Pruebe con otro nicho (mejor en portugués, por ejemplo "finanças pessoais").')}</p>`
      + (r.errores?.length ? `<p class="muted small">${r.errores.map(esc).join('<br>')}</p>` : ''));
  }
  mostrarProductos(r.productos, r.sources);
  if (r.reales) $('#radarRes').insertAdjacentHTML('afterbegin', `<div class="aviso" style="border-color:#3ccf91;color:#3ccf91">
    ✅ <b>Datos reales:</b> cada producto sale de una página leída ahora mismo (ranking de Amazon Brasil o página de venta de Hotmart/Kiwify/Eduzz).
    Pulse "ver página real" para comprobarlo.${r.errores?.length ? `<br><small>No se pudo leer: ${r.errores.map(esc).join(' · ')}</small>` : ''}</div>`);
  if (r.demo) $('#radarRes').insertAdjacentHTML('afterbegin', '<div class="aviso">Modo demo: productos de ejemplo. Ponga su clave de Gemini para ver datos reales.</div>');
});

$('#btnAnalizar').onclick = (e) => busy(e.target, async () => {
  const p = await api('/api/analizar', { url: $('#urlAnalizar').value, texto: $('#textoAnalizar').value });
  mostrarProductos([{ ...p, plataforma: 'Análisis', demanda_brasil: 0, competencia_es: 0, interes_hispano: 0, oportunidad: '–',
    por_que: [`Fuertes: ${(p.puntos_fuertes || []).join('; ')}`, `A mejorar: ${(p.puntos_debiles || []).join('; ')}`].join(' · '),
    senales: (p.estructura_visible || []).slice(0, 6) }]);
});

let bonosOrigen = [];
function pintarBonos() {
  $('#bonosBox').classList.toggle('hidden', !bonosOrigen.length);
  $('#bonosLista').innerHTML = bonosOrigen.map((b, i) => `<label class="bonoItem">
    <input type="checkbox" data-bono="${i}" ${b.off ? '' : 'checked'}>
    <span><b>${esc(b.nombre)}</b>${b.tipo ? ` <span class="tag">${esc(b.tipo)}</span>` : ''}<br><small class="muted">${esc(b.descripcion || '')}</small></span></label>`).join('');
  document.querySelectorAll('[data-bono]').forEach((c) => (c.onchange = () => { bonosOrigen[c.dataset.bono].off = !c.checked; }));
}
$('#btnBonoExtra').onclick = () => {
  const nombre = $('#bonoExtra').value.trim();
  if (!nombre) return;
  bonosOrigen.push({ nombre, tipo: '', descripcion: 'Bono añadido por usted' });
  $('#bonoExtra').value = ''; pintarBonos();
};
// Si el usuario escribe su propio tema, ya no es una réplica: se olvidan los bonos del original
$('#descripcion').addEventListener('input', () => { bonosOrigen = []; pintarBonos(); });

async function replicar(p) {
  const { descripcion, bonos } = await api('/api/replicar', p);
  $('#descripcion').value = descripcion;
  bonosOrigen = bonos || [];
  pintarBonos();
  irPaso('paso1');
  tab('crear');
  $('#btnAngulos').click();
}

// ---------- Creador (asistente) ----------
function irPaso(id) {
  document.querySelectorAll('.paso').forEach((p) => p.classList.toggle('hidden', p.id !== id));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
document.querySelectorAll('[data-volver]').forEach((b) => (b.onclick = () => irPaso(b.dataset.volver)));

let elegido = {};
$('#btnAngulos').onclick = (e) => busy(e.target, async () => {
  const descripcion = $('#descripcion').value.trim();
  if (!descripcion) throw new Error('Describa el tema del ebook');
  const { angulos } = await api('/api/angulos', { descripcion });
  $('#angulos').innerHTML = angulos.map((a, i) => `<div class="angulo" data-i="${i}">
    <h3>${esc(a.titulo)}</h3><p>${esc(a.subtitulo)}</p>
    <p class="muted">Para: ${esc(a.publico)}</p><p class="por">Por qué se vendería: ${esc(a.por_que_vende)}</p></div>`).join('');
  document.querySelectorAll('.angulo').forEach((el) => (el.onclick = () => {
    elegido = { ...angulos[el.dataset.i], descripcion };
    $('#titulo').value = elegido.titulo; $('#subtitulo').value = elegido.subtitulo;
    irPaso('paso3'); actualizarPlan();
  }));
  irPaso('paso2');
});

async function actualizarPlan() {
  const p = $('#paginas').value;
  $('#paginasTxt').textContent = `${p} páginas aprox.`;
  const pl = await api(`/api/plan?paginas=${p}`);
  $('#planTxt').textContent = `${pl.capitulos} capítulos de unas ${pl.palabrasCapitulo} palabras, con una ilustración por capítulo. ` +
    (p > 60 ? 'Los ebooks largos tardan más y gastan más cuota gratuita de Gemini.' : '');
}
$('#paginas').oninput = actualizarPlan;

let fuente;
$('#btnCrear').onclick = (e) => busy(e.target, async () => {
  const body = { ...elegido, titulo: $('#titulo').value, subtitulo: $('#subtitulo').value, autor: $('#autor').value,
    paginas: $('#paginas').value, estilo: $('#estilo').value,
    bonosOrigen: bonosOrigen.filter((b) => !b.off).map(({ off, ...b }) => b) };
  const { id } = await api('/api/ebooks', body);
  seguir(id, body.titulo);
});

const PASOS = [['estructura', 'Estructura'], ['escritura', 'Escritura'], ['ilustraciones', 'Ilustraciones'], ['portadas', 'Portadas'], ['pdf', 'PDF']];
let actual = null;

function seguir(id, titulo) {
  actual = id;
  irPaso('paso4');
  $('#construyendoTitulo').textContent = titulo;
  $('#pasos').innerHTML = PASOS.map(([k, n]) => `<li data-p="${k}">${n}</li>`).join('');
  $('#miniaturas').innerHTML = ''; $('#eligePortada').classList.add('hidden'); $('#barra').style.width = '0';
  fuente?.close();
  fuente = new EventSource(`/api/ebooks/${id}/eventos`);
  fuente.onmessage = (m) => manejar(JSON.parse(m.data));
}

function manejar(ev) {
  const idx = PASOS.findIndex(([k]) => k === ev.paso);
  if (idx >= 0) {
    const li = $(`#pasos li[data-p="${ev.paso}"]`);
    li.className = ev.estado === 'hecho' ? 'hecho' : 'activo';
    const prog = ev.progreso ?? (ev.estado === 'hecho' ? 1 : 0);
    $('#barra').style.width = `${((idx + prog) / PASOS.length) * 100}%`;
  }
  if (ev.mensaje) $('#mensaje').textContent = ev.mensaje;
  if (ev.imagen) $('#miniaturas').insertAdjacentHTML('beforeend', `<img src="/salida/${actual}/${ev.imagen}">`);
  if (ev.paso === 'portadas' && ev.estado === 'esperando') {
    $('#eligePortada').classList.remove('hidden');
    $('#portadas').innerHTML = ev.portadas.map((p) => `<figure data-d="${p.diseno}">
      <img src="/salida/${actual}/${p.preview}?t=${ev.t}"><figcaption>Usar diseño ${p.diseno}</figcaption></figure>`).join('');
    pintarPromptsFlow(ev.prompts);
    document.querySelectorAll('#portadas figure').forEach((f) => (f.onclick = async () => {
      $('#eligePortada').classList.add('hidden');
      await api(`/api/ebooks/${actual}/portada`, { diseno: f.dataset.d });
    }));
  }
  if (ev.paso === 'fin') { fuente.close(); mostrarListo(actual, ev.data); }
  if (ev.paso === 'error') { fuente.close(); toast(`Error: ${ev.mensaje}`); }
}

const ESTILOS_FLOW = ['Foto cálida, título elegante', 'Impacto, letras gruesas', 'Minimalista y luminosa'];
function pintarPromptsFlow(prompts = []) {
  document.querySelectorAll('.flowPrompts').forEach((cont) => {
    cont.innerHTML = prompts.map((p, i) => `<div class="flow">
      <div class="flowHead"><b>Prompt ${i + 1} · ${ESTILOS_FLOW[i] || ''}</b>
        <button data-copiar="${i}">📋 Copiar prompt</button></div>
      <textarea readonly rows="4">${esc(p)}</textarea></div>`).join('') || '<p class="muted small">No hay prompts para este ebook.</p>';
    cont.querySelectorAll('[data-copiar]').forEach((b) => (b.onclick = async () => {
      const texto = prompts[b.dataset.copiar];
      try { await navigator.clipboard.writeText(texto); }
      catch { const t = b.closest('.flow').querySelector('textarea'); t.select(); document.execCommand('copy'); }
      b.textContent = '✓ Copiado: pégalo en Flow';
      setTimeout(() => (b.textContent = '📋 Copiar prompt'), 4000);
    }));
  });
}

document.querySelectorAll('.subirPortada').forEach((input) => (input.onchange = async () => {
  const file = input.files[0];
  if (!file || !actual) return;
  const res = await fetch(`/api/ebooks/${actual}/portada-subida`, { method: 'POST', headers: { 'Content-Type': file.type || 'image/jpeg' }, body: file });
  const r = await res.json();
  input.value = '';
  if (!res.ok) return toast(r.error || 'No se pudo subir');
  $('#eligePortada').classList.add('hidden');
  // Si el ebook ya estaba listo, refrescar la vista con la portada nueva
  if (!$('#paso5').classList.contains('hidden')) {
    const j = await api(`/api/ebooks/${actual}`);
    mostrarListo(actual, j.data);
    $('#portadaFinal').src += `?t=${Date.now()}`;
  }
}));

$('#btnCancelar').onclick = () => actual && api(`/api/ebooks/${actual}/cancelar`, {});

function mostrarListo(id, d) {
  actual = id;
  irPaso('paso5');
  const portada = d.portadas?.find((p) => p.diseno === d.portadaElegida) || d.portadas?.[0];
  $('#portadaFinal').src = portada ? `/salida/${id}/${portada.preview}` : '';
  $('#infoFinal').textContent = `${d.titulo} · ${d.totalPaginas} páginas · ${d.capitulos.length} capítulos`;
  $('#descargar').href = $('#abrir').href = `/salida/${id}/${d.pdf}?t=${Date.now()}`;
  $('#descargarPortada').href = portada ? `/salida/${id}/${portada.preview}` : '#';
  pintarPromptsFlow(d.promptsPortada);
  pintarFotosCap(id, d);
  $('#bonos').innerHTML = (d.bonos || []).map((b) => `<li><a href="/salida/${id}/${b.pdf}" target="_blank">${esc(b.titulo)}</a>${b.origen ? ` <small class="muted">(como «${esc(b.origen)}»)</small>` : ''}</li>`).join('');
  api(`/api/ebooks/${id}`).then((j) => {
    const n = (j.input.bonosOrigen || []).length;
    $('#btnBonos').textContent = n ? `Crear ${n} bonos en español (como el original de Brasil)` : 'Crear 4 bonos';
    $('#bonosInfo').textContent = n
      ? `Bonos del producto de Brasil: ${j.input.bonosOrigen.map((b) => b.nombre).join(' · ')}. Se crean equivalentes en español con contenido propio.`
      : '4 PDFs cortos para vender junto al ebook: checklist, plantilla, reto de 30 días y guía rápida.';
  });
  $('#venta').innerHTML = d.paginaVenta ? `<a href="/salida/${id}/${d.paginaVenta}" target="_blank">Abrir página de venta</a>` : '';
}

const promptCap = (c) => `${c.prompt_ilustracion || c.titulo}. Photorealistic editorial photograph, horizontal 16:9, natural light, high detail. No text, no letters, no watermark.`;
function pintarFotosCap(id, d) {
  $('#fotosCap').innerHTML = (d.capitulos || []).map((c, i) => `<div class="flow fotoCap">
    ${c.imagen ? `<img src="/salida/${id}/${c.imagen}?t=${Date.now()}" alt="">` : ''}
    <div><div class="flowHead"><b>${i + 1}. ${esc(c.titulo)}</b></div>
      <textarea readonly rows="3">${esc(promptCap(c))}</textarea>
      <button data-copiarcap="${i}">📋 Copiar prompt</button>
      <label class="btn subir">📤 Subir foto<input type="file" accept="image/*" data-subircap="${i}" hidden></label></div></div>`).join('');
  document.querySelectorAll('[data-copiarcap]').forEach((b) => (b.onclick = async () => {
    const t = b.parentElement.querySelector('textarea');
    try { await navigator.clipboard.writeText(t.value); } catch { t.select(); document.execCommand('copy'); }
    b.textContent = '✓ Copiado: pégalo en Flow';
    setTimeout(() => (b.textContent = '📋 Copiar prompt'), 4000);
  }));
  document.querySelectorAll('[data-subircap]').forEach((input) => (input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    input.parentElement.firstChild.textContent = '⏳ Subiendo y montando el PDF…';
    const res = await fetch(`/api/ebooks/${id}/capitulo/${input.dataset.subircap}/imagen`, { method: 'POST', headers: { 'Content-Type': file.type || 'image/jpeg' }, body: file });
    const r = await res.json();
    if (!res.ok) { toast(r.error || 'No se pudo subir'); input.parentElement.firstChild.textContent = '📤 Subir foto'; return; }
    const j = await api(`/api/ebooks/${id}`);
    mostrarListo(id, j.data);
    toast('Foto cambiada: el PDF ya la incluye');
  }));
}

$('#btnBonos').onclick = (e) => busy(e.target, async () => {
  const { bonos } = await api(`/api/ebooks/${actual}/bonos`, {});
  $('#bonos').innerHTML = bonos.map((b) => `<li><a href="/salida/${actual}/${b.pdf}" target="_blank">${esc(b.titulo)}</a> — ${esc(b.descripcion)}${b.origen ? ` <small class="muted">(como «${esc(b.origen)}»)</small>` : ''}</li>`).join('');
});

$('#btnVenta').onclick = (e) => busy(e.target, async () => {
  const { pagina } = await api(`/api/ebooks/${actual}/venta`, { precio: $('#precio').value, enlacePago: $('#enlacePago').value });
  $('#venta').innerHTML = `<a href="/salida/${actual}/${pagina}" target="_blank">Abrir página de venta</a> · el archivo está en la carpeta salida/${actual}/`;
});

$('#btnNuevo').onclick = () => { $('#descripcion').value = ''; bonosOrigen = []; pintarBonos(); irPaso('paso1'); };

// ---------- Mis ebooks ----------
async function cargarMis() {
  const lista = await api('/api/ebooks');
  $('#misLista').innerHTML = lista.length ? `<h2>Mis ebooks</h2>
    <p class="muted">Tus ebooks creados: portada, capítulos ilustrados, PDF listo para vender y página de venta.</p>
    <div class="galeria">${lista.map((e) => `<a href="#" class="libro" data-id="${e.id}">
      ${e.portada ? `<img src="/salida/${e.id}/${e.portada}">` : '<div class="sin-portada"></div>'}
      <span class="nicho">${esc(e.categoria || (e.estado === 'listo' ? 'Ebook' : e.estado))}</span>
      <b>${esc(e.titulo)}</b></a>`).join('')}</div>`
    : '<p class="muted">Aún no ha creado ebooks.</p>';
  document.querySelectorAll('#misLista a').forEach((a) => (a.onclick = async (ev) => {
    ev.preventDefault();
    const j = await api(`/api/ebooks/${a.dataset.id}`);
    tab('crear');
    if (j.estado === 'listo') mostrarListo(j.id, j.data); else seguir(j.id, j.data.titulo || j.input.titulo);
  }));
}
