import { api } from './api.js';
import { icon } from './icons.js';
import { t, getLang, setLang } from './i18n.js';

// ── Estado global ──────────────────────────────────────
const S = { config: null, catalog: [], styles: [], voices: null, project: null, view: null, pollTimer: null, audio: null };
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDur = s => { s = Math.round(s || 0); const m = Math.floor(s / 60), r = s % 60; return m ? `${m} min ${r} s` : `${r} s`; };
const fmtClock = s => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : m) + ':' + String(r).padStart(2, '0'); };
const words = s => (String(s).match(/\S+/g) || []).length;
const sceneCount = (dur, spi) => Math.max(1, Math.round(dur / spi));
const SCRIPT_LANGS = [['es', 'Español'], ['en', 'English'], ['pt', 'Português'], ['fr', 'Français'], ['it', 'Italiano'], ['de', 'Deutsch']];
const debounce = (fn, ms) => { let h; return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }; };

function toast(msg, err) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : ''); el.textContent = msg;
  document.body.appendChild(el); setTimeout(() => el.remove(), err ? 6000 : 3000);
}
async function safe(fn) { try { return await fn(); } catch (e) { toast(e.message, true); throw e; } }
const go = hash => { if (location.hash === hash) render(); else location.hash = hash; };

// ── Cabecera ───────────────────────────────────────────
function renderTopbar(step) {
  const steps = [['1', t('Contenido')], ['2', t('Estilo')], ['3', t('Generar')]];
  const stepper = step ? `<nav class="stepper" aria-label="Progreso">${steps.map(([n, l], i) => {
    const num = i + 1, cls = num < step ? 'done' : num === step ? 'current' : '';
    const canClick = S.project && num < step && step <= 3;
    return `${i ? `<span class="step-sep ${num <= step ? 'done' : ''}"></span>` : ''}<span class="step ${cls} ${canClick ? 'clickable' : ''}" data-step="${num}">
      <span class="dot">${num < step ? icon('check') : n}</span><span class="lbl">${l}</span></span>`;
  }).join('')}</nav>` : '<span></span>';
  document.getElementById('topbar').innerHTML = `
    <a class="logo" href="#/"><span class="logo-mark">${icon('logo')}</span>${esc(S.config?.appName || '3 Clics')}</a>
    ${stepper}
    <div class="top-right">
      <select class="lang-select" id="ui-lang" aria-label="Idioma">
        <option value="es" ${getLang() === 'es' ? 'selected' : ''}>🌐 Español</option>
        <option value="en" ${getLang() === 'en' ? 'selected' : ''}>🌐 English</option>
      </select>
    </div>`;
  $('#ui-lang').onchange = e => { setLang(e.target.value); render(); };
  $$('.step.clickable').forEach(el => el.onclick = () => go(`#/p/${S.project.id}/${el.dataset.step}`));
}

// ── Router ─────────────────────────────────────────────
async function render() {
  stopPoll();
  S.audio?.pause();
  document.body.querySelectorAll('.modal-back,.lightbox').forEach(m => m.remove());
  const h = location.hash.replace(/^#/, '') || '/';
  const parts = h.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  try {
    if (!parts.length) return viewHome();
    if (parts[0] === 'c') return viewCategory(parts[1]);
    if (parts[0] === 'nuevo') { const p = await api.post('/api/projects', { language: getLang() }); return go(`#/p/${p.id}/1`); }
    if (parts[0] === 'p') {
      S.project = await api.get(`/api/projects/${parts[1]}`);
      const v = parts[2];
      if (v === '1') return viewContent();
      if (v === '2') return viewStyle();
      if (v === '3') return viewReview();
      if (v === 'gen') return viewGenerate();
      if (v === 'done') return viewDone();
    }
    go('#/');
  } catch (e) {
    renderTopbar(0);
    app.innerHTML = `<div class="wrap"><div class="status err">${icon('alert', 'ico')}<div>${esc(e.message)}</div></div><div class="actions" style="justify-content:flex-start"><a class="btn" href="#/">${icon('arrowL')} ${t('Categorías')}</a></div></div>`;
  }
}

// ── Sondeo del proyecto (tareas y generación) ─────────
function startPoll(onUpdate, ms = 1000) {
  stopPoll();
  const tick = async () => {
    try {
      const p = await api.get(`/api/projects/${S.project.id}`);
      S.project = p; onUpdate(p);
    } catch { /* reintento en el siguiente ciclo */ }
    if (S.pollTimer !== null) S.pollTimer = setTimeout(tick, ms);
  };
  S.pollTimer = setTimeout(tick, ms);
}
function stopPoll() { if (S.pollTimer) clearTimeout(S.pollTimer); S.pollTimer = null; if (S.stream) { S.stream.close(); S.stream = null; } }
/** Progreso en tiempo real por Server-Sent Events; si el navegador o la red no lo permiten, sondeo cada segundo. */
function startLive(onUpdate) {
  stopPoll();
  if (!window.EventSource) return startPoll(onUpdate, 1000);
  const es = S.stream = new EventSource(`/api/projects/${S.project.id}/stream`);
  es.onmessage = e => { try { const p = JSON.parse(e.data); S.project = p; onUpdate(p); } catch { /* mensaje incompleto */ } };
  es.onerror = () => { if (es.readyState === 2 && S.stream === es) { S.stream = null; startPoll(onUpdate, 1000); } };
}
const anyTaskRunning = p => Object.values(p.tasks || {}).some(x => x.status === 'running');

/** Espera a que termine una tarea concreta, actualizando la UI en cada ciclo. */
function watchTask(name, onUpdate, onDone) {
  startPoll(p => {
    onUpdate(p);
    const tk = p.tasks?.[name];
    if (tk && tk.status !== 'running') { stopPoll(); onDone?.(p, tk); }
  });
}

async function patch(fields) {
  S.project = await api.patch(`/api/projects/${S.project.id}`, fields);
  return S.project;
}

// ══════════════════════════════════════════════════════
// INICIO
// ══════════════════════════════════════════════════════
function viewHome() {
  renderTopbar(0);
  S.project = null;
  app.innerHTML = `<div class="wrap">
    <div class="hero"><h1>${t('¿De qué quieres tu vídeo?')}</h1>
    <p>${t('Elige un tema y después una idea: entras a la app con esa idea y haces tu vídeo paso a paso.')}</p></div>
    <div class="cat-grid">${S.catalog.map(c => `
      <a class="cat-card" href="#/c/${c.id}">
        <span class="cat-icon" style="background:${c.color}1f;color:${c.color}">${icon(c.icon)}</span>
        <span class="cat-body"><span class="cat-name">${esc(c.name)}</span><span class="cat-desc">${esc(c.desc)}</span></span>
        <span class="pill">${c.count} ${t('ideas')}</span>
        <span class="chev">${icon('chevR')}</span>
      </a>`).join('')}
    </div>
    <div class="home-alt"><a class="btn btn-ghost" href="#/nuevo">${icon('paste')} ${t('o empieza con tu propio guion')}</a></div>
  </div>`;
}

// ══════════════════════════════════════════════════════
// CATÁLOGO DE IDEAS
// ══════════════════════════════════════════════════════
function viewCategory(catId) {
  renderTopbar(0);
  const c = S.catalog.find(x => x.id === catId);
  if (!c) return go('#/');
  app.innerHTML = `<div class="wrap-wide">
    <div class="crumbs">
      <a class="btn btn-sm" href="#/">${icon('arrowL')} ${t('Otras categorías')}</a>
      <span class="crumb-cat"><span class="cat-icon" style="width:36px;height:36px;border-radius:10px;background:${c.color}1f;color:${c.color}">${icon(c.icon)}</span>${esc(c.name)}</span>
      <span class="pill">${c.count} ${t('ideas')}</span>
    </div>
    <div class="idea-grid">${c.ideas.map(i => `
      <button class="idea-card" data-idea="${i.id}">
        <div class="idea-thumb"><img loading="lazy" src="/api/thumb/idea/${i.id}" alt=""><span class="dur">${icon('clock', 'ico').replace('<svg', '<svg width="11" height="11" style="display:inline;vertical-align:-1px"')} ${i.minutes} ${t('min')}</span></div>
        <div class="idea-body">
          <div class="tags">${i.tags.map(g => `<span class="tag">${esc(g)}</span>`).join('')}</div>
          <div class="idea-title">${esc(i.title)}</div>
          <div class="idea-desc">${esc(i.desc)}</div>
          <div class="idea-cta">${t('Usar esta idea')} ${icon('arrowR').replace('<svg', '<svg width="15" height="15"')}</div>
        </div>
      </button>`).join('')}
    </div></div>`;
  $$('[data-idea]').forEach(b => b.onclick = () => safe(async () => {
    b.disabled = true;
    const p = await api.post('/api/projects', { ideaId: b.dataset.idea, language: getLang() === 'en' ? 'en' : 'es' });
    go(`#/p/${p.id}/1`);
  }));
}

// ══════════════════════════════════════════════════════
// ETAPA 1 — CONTENIDO
// ══════════════════════════════════════════════════════
async function viewContent() {
  renderTopbar(1);
  const p = S.project;
  const method = p.inputMethod || 'paste';
  app.innerHTML = `<div class="wrap">
    <div class="hero"><h1>${t('¿De qué trata tu vídeo?')}</h1><p>${t('Pega tu guion o empieza con una idea. Nosotros nos encargamos del resto.')}</p></div>
    ${p.idea ? `<div class="idea-chip"><img src="/api/thumb/idea/${p.idea.id}" alt=""><div class="grow"><div class="small muted">${t('Idea')} · ${esc(p.idea.categoryName)}</div><div class="t">${esc(p.idea.title)}</div></div><a class="btn btn-sm btn-ghost" href="#/c/${p.idea.categoryId}">${t('Cambiar idea')}</a></div>` : ''}

    <div class="panel"><div class="panel-title">${t('Formato')}</div>
      <div class="format-grid">
        <button class="choice ${p.format === '16:9' ? 'selected' : ''}" data-format="16:9"><span class="ar" style="width:34px;height:20px"></span><span><span class="t">${t('Vídeo largo')} — 16:9</span><br><span class="s">YouTube · 1920×1080</span></span></button>
        <button class="choice ${p.format === '9:16' ? 'selected' : ''}" data-format="9:16"><span class="ar" style="width:16px;height:28px"></span><span><span class="t">${t('Short')} — 9:16</span><br><span class="s">Shorts · Reels · TikTok · 1080×1920</span></span></button>
      </div>
    </div>

    <div class="tabs" role="tablist">
      ${[['paste', 'paste', 'Pegar guion'], ['idea', 'bulb', 'Desde una idea'], ['youtube', 'yt', 'Desde YouTube'], ['audio', 'mic', 'Subir audio']].map(([k, ic, l]) =>
        `<button class="tab ${method === k ? 'active' : ''}" data-method="${k}" role="tab">${icon(ic)} ${t(l)}</button>`).join('')}
    </div>
    <div id="method"></div>
    <div id="script-panel"></div>
    <div id="voice-panel"></div>
    <div id="voice-status"></div>
    <div class="actions" id="step1-actions"></div>
  </div>`;

  $$('[data-format]').forEach(b => b.onclick = () => safe(async () => {
    await patch({ format: b.dataset.format });
    $$('[data-format]').forEach(x => x.classList.toggle('selected', x === b));
  }));
  $$('[data-method]').forEach(b => b.onclick = () => safe(async () => {
    await patch({ inputMethod: b.dataset.method });
    $$('[data-method]').forEach(x => x.classList.toggle('active', x === b));
    renderMethod(); renderScriptPanel(); renderVoicePanel(); renderStep1Actions();
  }));
  renderMethod(); renderScriptPanel(); await renderVoicePanel(); renderStep1Actions();
  const running = Object.entries(p.tasks || {}).find(([k, x]) => x.status === 'running' && ['script', 'youtube', 'audio', 'voice'].includes(k));
  if (running) followStep1Task(running[0]);
}

function taskStatusHtml(tk, doneLabel) {
  if (!tk) return '';
  if (tk.status === 'running') return `<div class="status"><span class="spin"></span><div class="grow"><div>${esc(tk.message || 'Procesando…')}</div><div class="bar" style="margin-top:8px"><i style="width:${Math.round((tk.progress || 0) * 100)}%"></i></div></div></div>`;
  if (tk.status === 'error') return `<div class="status err">${icon('alert', 'ico')}<div>${esc(tk.error)}</div></div>`;
  if (doneLabel) return `<div class="status ok">${icon('check', 'ico')}<div>${doneLabel}</div></div>`;
  return '';
}

function renderMethod() {
  const p = S.project, el = $('#method');
  const m = p.inputMethod || 'paste';
  if (m === 'paste') {
    el.innerHTML = `<div class="notice" style="margin-bottom:18px">${icon('paste').replace('<svg', '<svg width="15" height="15" style="display:inline;vertical-align:-3px"')} Pega abajo el guion completo que ya tengas. Puedes editarlo libremente antes de generar la voz.</div>`;
  } else if (m === 'idea') {
    el.innerHTML = `<div class="panel">
      <div class="grid-2">
        <div><label class="label" for="lang">${t('Idioma del guion')}</label>
          <select class="field" id="lang">${SCRIPT_LANGS.map(([k, n]) => `<option value="${k}" ${p.language === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
        <div><label class="label">${t('Duración')}: <span class="range-val" id="dur-val" style="font-size:15px;color:var(--text)">${p.durationMin} min</span></label>
          <input type="range" class="range" id="dur" min="5" max="60" step="1" value="${p.durationMin}"><div class="range-scale"><span>5 min</span><span>30 min</span><span>60 min</span></div></div>
      </div>
      <div class="spacer"></div>
      <label class="label" for="idea">${t('Tu idea o tema')}</label>
      <textarea class="field" id="idea" maxlength="3000" rows="6" placeholder="Describe el tema, el enfoque, qué debe explicar, ejemplos, qué debe incluir, el tono y qué cosas debe evitar…">${esc(p.ideaText)}</textarea>
      <div class="counter" id="idea-count"></div>
      <div class="row between" style="margin-top:10px"><span class="small dim">≈ ${(S.config?.wordsPerMinute || 150)} palabras por minuto de narración</span>
        <button class="btn btn-primary" id="write">${icon('sparkle')} ${t('Escribir guion')}</button></div>
      <div id="script-task"></div>
    </div>`;
    const idea = $('#idea'), cnt = $('#idea-count'), dur = $('#dur');
    const upd = () => { cnt.textContent = `${idea.value.length} / 3.000`; cnt.classList.toggle('over', idea.value.length >= 3000); };
    const setPct = () => dur.style.setProperty('--pct', `${(dur.value - 5) / 55 * 100}%`);
    upd(); setPct();
    const save = debounce(() => patch({ ideaText: idea.value, durationMin: Number(dur.value), language: $('#lang').value }).catch(() => {}), 600);
    idea.oninput = () => { upd(); save(); };
    dur.oninput = () => { $('#dur-val').textContent = `${dur.value} min`; setPct(); save(); };
    $('#lang').onchange = save;
    $('#write').onclick = () => writeScriptAction();
    $('#script-task').innerHTML = taskStatusHtml(p.tasks?.script, null);
  } else if (m === 'youtube') {
    el.innerHTML = `<div class="panel">
      <label class="label" for="yt">URL del vídeo de YouTube</label>
      <input class="field" id="yt" placeholder="https://www.youtube.com/watch?v=…" value="${esc(p.youtubeUrl || '')}">
      <div class="spacer"></div>
      <div class="grid-2">
        <label class="choice selected" style="cursor:pointer"><input type="radio" name="ytmode" value="rewrite" checked style="accent-color:var(--coral)"><span><span class="t">Reescribir como guion original</span><br><span class="s">La IA usa el vídeo como referencia</span></span></label>
        <label class="choice" style="cursor:pointer"><input type="radio" name="ytmode" value="transcript" style="accent-color:var(--coral)"><span><span class="t">Usar la transcripción</span><br><span class="s">Texto de los subtítulos tal cual</span></span></label>
      </div>
      <div class="spacer"></div>
      <div class="grid-2"><div><label class="label" for="lang">${t('Idioma del guion')}</label><select class="field" id="lang">${SCRIPT_LANGS.map(([k, n]) => `<option value="${k}" ${p.language === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div><label class="label" for="ytx">Instrucciones (opcional)</label><input class="field" id="ytx" placeholder="Ej.: más tono de misterio, sin mencionar marcas"></div></div>
      <div class="row between" style="margin-top:14px"><span class="small dim">Se usan los subtítulos públicos del vídeo.</span><button class="btn btn-primary" id="yt-go">${icon('yt')} Obtener guion</button></div>
      <div id="yt-task">${taskStatusHtml(p.tasks?.youtube, null)}</div>
    </div>`;
    $$('input[name=ytmode]').forEach(r => r.onchange = () => $$('input[name=ytmode]').forEach(x => x.closest('.choice').classList.toggle('selected', x.checked)));
    $('#yt-go').onclick = () => safe(async () => {
      await patch({ language: $('#lang').value });
      S.project = await api.post(`/api/projects/${S.project.id}/youtube`, { url: $('#yt').value, mode: $('input[name=ytmode]:checked').value, instructions: $('#ytx').value });
      followStep1Task('youtube');
    });
  } else if (m === 'audio') {
    const a = p.audio?.uploaded ? p.audio : null;
    el.innerHTML = `<div class="panel">
      <div class="grid-2" style="margin-bottom:14px"><div><label class="label" for="lang">Idioma del audio</label><select class="field" id="lang">${SCRIPT_LANGS.map(([k, n]) => `<option value="${k}" ${p.language === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div><div></div></div>
      <label class="dropzone" id="drop">${icon('upload')}<div><b>Sube tu narración</b></div><div class="small">MP3, WAV, M4A, OGG, FLAC… o un vídeo del que extraer el audio</div><input type="file" id="audio-file" accept="audio/*,video/*" hidden></label>
      ${a ? `<div class="small muted" style="margin-top:12px">${esc(a.fileName)} · ${fmtDur(a.duration)}</div><audio controls src="${a.url}"></audio>` : ''}
      <div id="audio-task">${taskStatusHtml(p.tasks?.audio, p.audio?.ready && a ? 'Audio transcrito: el texto aparece abajo' : null)}</div>
    </div>`;
    $('#lang').onchange = () => patch({ language: $('#lang').value });
    const input = $('#audio-file'), drop = $('#drop');
    const send = file => safe(async () => {
      const fd = new FormData(); fd.append('file', file);
      $('#audio-task').innerHTML = `<div class="status"><span class="spin"></span>Subiendo ${esc(file.name)}…</div>`;
      S.project = await api.post(`/api/projects/${S.project.id}/audio`, fd);
      renderMethod(); followStep1Task('audio');
    }).catch(() => { $('#audio-task').innerHTML = ''; });
    input.onchange = () => input.files[0] && send(input.files[0]);
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('drag'); };
    drop.ondragleave = () => drop.classList.remove('drag');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('drag'); e.dataTransfer.files[0] && send(e.dataTransfer.files[0]); };
  }
}

async function writeScriptAction() {
  const p = S.project;
  if (p.script && p.script !== p.scriptOriginal && !confirm('Has editado el guion. ¿Generar uno nuevo y reemplazarlo? (el actual se perderá)')) return;
  await safe(async () => {
    S.project = await api.post(`/api/projects/${p.id}/script`, { ideaText: $('#idea')?.value ?? p.ideaText, durationMin: Number($('#dur')?.value ?? p.durationMin), language: $('#lang')?.value ?? p.language });
    followStep1Task('script');
  });
}

function followStep1Task(name) {
  const slot = { script: '#script-task', youtube: '#yt-task', audio: '#audio-task', voice: '#voice-status' }[name];
  const btns = ['#write', '#yt-go', '#gen-voice'];
  btns.forEach(b => $(b) && ($(b).disabled = true));
  watchTask(name, p => {
    if ($(slot)) $(slot).innerHTML = name === 'voice' ? voiceStatusHtml(p) : taskStatusHtml(p.tasks[name], null);
  }, (p, tk) => {
    btns.forEach(b => $(b) && ($(b).disabled = false));
    if (tk.status === 'error') { toast(tk.error, true); renderStep1Actions(); return; }
    if (name === 'voice') {
      $('#voice-status').innerHTML = voiceStatusHtml(p);
      renderStep1Actions();
      setTimeout(() => { if (location.hash.endsWith('/1')) go(`#/p/${p.id}/2`); }, 1400);
      return;
    }
    if ($(slot)) $(slot).innerHTML = '';
    if (name === 'audio') renderMethod();
    renderScriptPanel(true); renderStep1Actions();
    $('#script-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function renderScriptPanel(fresh) {
  const p = S.project, el = $('#script-panel');
  const m = p.inputMethod || 'paste';
  const show = m === 'paste' || p.script;
  if (!show) { el.innerHTML = ''; return; }
  const readOnly = m === 'audio';
  const mins = words(p.script) / (S.config?.wordsPerMinute || 150);
  el.innerHTML = `<div class="panel">
    <div class="panel-title"><span>${t('Guion')} ${readOnly ? '<span class="pill">Transcripción del audio</span>' : ''}</span>
      <span class="row">
        ${p.scriptOriginal && p.script !== p.scriptOriginal && !readOnly ? `<button class="btn btn-sm btn-ghost" id="restore">${icon('refresh')} ${t('Restaurar original')}</button>` : ''}
        ${m === 'idea' && p.script ? `<button class="btn btn-sm" id="regen">${icon('sparkle')} ${t('Volver a generar')}</button>` : ''}
      </span></div>
    <textarea class="field script" id="script" ${readOnly ? 'readonly' : ''} placeholder="Pega aquí tu guion completo…">${esc(p.script)}</textarea>
    <div class="counter" id="script-count">${p.script.length.toLocaleString('es')} ${t('caracteres')} · ${words(p.script).toLocaleString('es')} ${t('palabras')} · ≈ ${fmtDur(mins * 60)} de narración</div>
  </div>`;
  const ta = $('#script');
  const save = debounce(() => patch({ script: ta.value }).then(() => { renderStep1Actions(); }).catch(() => {}), 700);
  ta.oninput = () => {
    S.project.script = ta.value;
    $('#script-count').textContent = `${ta.value.length.toLocaleString('es')} ${t('caracteres')} · ${words(ta.value).toLocaleString('es')} ${t('palabras')} · ≈ ${fmtDur(words(ta.value) / (S.config?.wordsPerMinute || 150) * 60)} de narración`;
    save();
  };
  $('#restore') && ($('#restore').onclick = () => safe(async () => { await patch({ script: S.project.scriptOriginal }); renderScriptPanel(); renderStep1Actions(); }));
  $('#regen') && ($('#regen').onclick = () => writeScriptAction());
  if (fresh) ta.scrollTop = 0;
}

async function renderVoicePanel() {
  const p = S.project, el = $('#voice-panel');
  if ((p.inputMethod || 'paste') === 'audio') { el.innerHTML = ''; return; }
  if (!S.voices) {
    el.innerHTML = `<div class="panel"><div class="panel-title">${t('Voz')}</div><div class="row"><span class="spin"></span><span class="muted">Cargando voces…</span></div></div>`;
    try { S.voices = await api.get('/api/voices'); } catch (e) { S.voices = []; S.voiceError = e.message; }
  }
  if (!S.voices.length) {
    el.innerHTML = `<div class="panel"><div class="panel-title">${t('Voz')}</div><div class="status err">${icon('alert', 'ico')}<div>No hay voces disponibles. ${esc(S.voiceError || 'Configura ELEVENLABS_API_KEY u OPENAI_API_KEY en el servidor.')}</div></div></div>`;
    return;
  }
  if (!p.voiceId || !S.voices.find(v => v.id === p.voiceId)) {
    const def = S.voices.find(v => v.name.toLowerCase().startsWith((S.config.defaultVoiceName || '').toLowerCase())) || S.voices[0];
    await patch({ voiceId: def.id, voiceName: def.name });
  }
  el.innerHTML = `<div class="panel"><div class="panel-title"><span>${t('Voz')}</span><span class="small muted" id="voice-name">${esc(S.project.voiceName)}</span></div>
    <div class="voice-list">${S.voices.map(v => `
      <div class="voice ${v.id === S.project.voiceId ? 'selected' : ''}" data-voice="${esc(v.id)}" role="button" tabindex="0">
        <span class="av">${esc(v.name[0])}</span>
        <span style="min-width:0"><div class="n">${esc(v.name)}</div><div class="d">${esc(v.description || v.provider)}</div></span>
        <button class="play" data-preview="${esc(v.id)}" title="Escuchar">${icon('play')}</button>
      </div>`).join('')}</div></div>`;
  $$('[data-voice]').forEach(card => card.onclick = e => {
    if (e.target.closest('[data-preview]')) return;
    const v = S.voices.find(x => x.id === card.dataset.voice);
    $$('[data-voice]').forEach(x => x.classList.toggle('selected', x === card));
    $('#voice-name').textContent = v.name;
    safe(() => patch({ voiceId: v.id, voiceName: v.name })).then(renderStep1Actions);
  });
  $$('[data-preview]').forEach(b => b.onclick = () => {
    const playing = b.classList.contains('on');
    S.audio?.pause(); $$('[data-preview]').forEach(x => { x.classList.remove('on'); x.innerHTML = icon('play'); });
    if (playing) return;
    S.audio = new Audio(`/api/voices/${encodeURIComponent(b.dataset.preview)}/preview`);
    b.classList.add('on'); b.innerHTML = '<span class="spin" style="width:13px;height:13px"></span>';
    S.audio.onplaying = () => { b.innerHTML = icon('pause'); };
    S.audio.onended = S.audio.onerror = () => { b.classList.remove('on'); b.innerHTML = icon('play'); };
    S.audio.play().catch(() => { b.classList.remove('on'); b.innerHTML = icon('play'); toast('No se pudo reproducir la muestra', true); });
  });
}

function voiceStatusHtml(p) {
  const tk = p.tasks?.voice;
  if (tk?.status === 'running') return taskStatusHtml({ ...tk, message: `Generando la voz · ${tk.message || ''}` });
  if (tk?.status === 'error') return taskStatusHtml(tk);
  if (p.audio?.ready && !p.audio.stale && !p.audio.uploaded) return `<div class="status ok">${icon('check', 'ico')}<div class="grow">${t('Guion listo')} · voz ${esc(p.voiceName)} generada (${fmtDur(p.audio.duration)})<audio controls src="${p.audio.url}"></audio></div></div>`;
  return '';
}

function renderStep1Actions() {
  const p = S.project, el = $('#step1-actions');
  const m = p.inputMethod || 'paste';
  $('#voice-status').innerHTML = m === 'audio' ? '' : voiceStatusHtml(p);
  if (m === 'audio') {
    const ok = p.audio?.uploaded && p.audio.ready;
    el.innerHTML = `<a class="btn btn-ghost" href="#/">${icon('arrowL')} ${t('Atrás')}</a><button class="btn btn-primary btn-lg" id="use-audio" ${ok ? '' : 'disabled'}>Usar este audio y continuar ${icon('arrowR')}</button>`;
    $('#use-audio').onclick = () => go(`#/p/${p.id}/2`);
    return;
  }
  const ready = p.audio?.ready && !p.audio.stale && !p.audio.uploaded && p.audio.voiceId === p.voiceId;
  const busy = p.tasks?.voice?.status === 'running';
  el.innerHTML = `<a class="btn btn-ghost" href="#/">${icon('arrowL')} ${t('Atrás')}</a>
    ${ready ? `<button class="btn" id="gen-voice">${icon('refresh')} Volver a generar voz</button><button class="btn btn-primary btn-lg" id="next">${t('Continuar')} ${icon('arrowR')}</button>`
      : `<button class="btn btn-primary btn-lg" id="gen-voice" ${busy ? 'disabled' : ''}>${icon('mic')} ${t('Generar voz y continuar')}</button>`}`;
  $('#next') && ($('#next').onclick = () => go(`#/p/${p.id}/2`));
  $('#gen-voice').onclick = () => {
    const script = ($('#script')?.value ?? p.script).trim();
    if (!script) return toast('Primero necesitas un guion: pégalo o genéralo desde una idea.', true);
    if (script.replace(/\s/g, '').length < 20) return toast('El guion es demasiado corto.', true);
    safe(async () => {
      S.project = await api.post(`/api/projects/${p.id}/voice`, { script, voiceId: p.voiceId, voiceName: p.voiceName });
      $('#voice-status').innerHTML = voiceStatusHtml(S.project);
      followStep1Task('voice');
    });
  };
}

// ══════════════════════════════════════════════════════
// ETAPA 2 — ESTILO
// ══════════════════════════════════════════════════════
async function viewStyle() {
  const p = S.project;
  if (!p.audio?.ready || p.audio.stale) { toast('Primero genera la voz.', true); return go(`#/p/${p.id}/1`); }
  renderTopbar(2);
  const channels = await api.get('/api/channels').catch(() => []);
  app.innerHTML = `<div class="wrap">
    <div class="hero"><h1>${t('Elige cómo se ve')}</h1><p>${t('Elige el estilo, la duración de cada imagen y el personaje. Para no repetirlo en cada vídeo, guárdalo como canal.')}</p></div>
    <div class="status ok" style="margin:0 0 18px">${icon('check', 'ico')}<div class="grow">${t('Voz lista')} · ${esc(p.voiceName || '')} · ${fmtDur(p.audio.duration)}</div><button class="play" id="vplay" title="Escuchar">${icon('play')}</button></div>
    <div class="panel" style="padding:14px 18px"><div class="channel-row" id="channels"></div></div>
    <div class="panel"><div class="panel-title">${t('Estilo')}</div><div class="style-grid" id="styles"></div></div>
    <div class="panel"><div class="panel-title">${t('Duración de cada imagen')}<span class="range-val" id="spi-val"></span></div>
      <input type="range" class="range" id="spi" min="3" max="15" step="1" value="${p.secondsPerImage}">
      <div class="range-scale"><span>3 s · más dinámico</span><span>15 s · más pausado</span></div>
      <div class="stat-row" id="stats"></div>
    </div>
    <div class="panel"><div class="panel-title">${t('Personaje')}</div><div id="char"></div></div>
    <div class="actions"><a class="btn btn-ghost" href="#/p/${p.id}/1">${icon('arrowL')} ${t('Atrás')}</a><button class="btn btn-primary btn-lg" id="next">${t('Continuar')} ${icon('arrowR')}</button></div>
  </div>`;
  const player = new Audio(p.audio.url);
  S.audio = player;
  $('#vplay').onclick = () => { if (player.paused) { player.play(); $('#vplay').innerHTML = icon('pause'); } else { player.pause(); $('#vplay').innerHTML = icon('play'); } };
  player.onended = () => { $('#vplay').innerHTML = icon('play'); };

  const renderChannels = list => {
    $('#channels').innerHTML = `<span class="small muted" style="margin-right:4px">${t('Tus canales')}:</span>
      ${list.length ? list.map(c => `<button class="channel-chip ${S.project.channelId === c.id ? 'active' : ''}" data-ch="${c.id}">${esc(c.name)}</button>`).join('') : '<span class="small dim">aún no tienes canales</span>'}
      <span class="grow"></span><button class="btn btn-sm" id="save-ch">${icon('save')} ${t('Guardar como canal')}</button>`;
    $$('[data-ch]').forEach(b => b.onclick = () => safe(async () => {
      S.project = await api.post(`/api/projects/${S.project.id}/apply-channel`, { channelId: b.dataset.ch });
      toast('Canal aplicado: estilo, duración y personaje'); viewStyle();
    }));
    $('#save-ch').onclick = () => openModal(`<h2>${t('Guardar como canal')}</h2><p class="muted">Guarda el estilo, la duración por imagen, el personaje y la voz para reutilizarlos en próximos vídeos.</p>
      <label class="label" for="chn">${t('Nombre')}</label><input class="field" id="chn" placeholder="Ej.: Mi canal de historia"><div class="actions"><button class="btn btn-primary" id="chs">${icon('save')} Guardar</button></div>`, m => {
      $('#chs', m).onclick = () => safe(async () => {
        const ch = await api.post('/api/channels', { projectId: S.project.id, name: $('#chn', m).value });
        await patch({ channelId: ch.id });
        closeModal(); toast('Canal guardado'); renderChannels(await api.get('/api/channels'));
      });
    });
  };
  renderChannels(channels);
  renderStyles();
  const spi = $('#spi');
  const upd = () => {
    const n = sceneCount(S.project.audio.duration, Number(spi.value));
    spi.style.setProperty('--pct', `${(spi.value - 3) / 12 * 100}%`);
    $('#spi-val').textContent = `${spi.value} s`;
    $('#stats').innerHTML = `<div class="stat"><div class="v">${fmtDur(S.project.audio.duration)}</div><div class="k">${t('Duración total')}</div></div>
      <div class="stat"><div class="v">${n}</div><div class="k">${t('Escenas')}</div></div>
      <div class="stat"><div class="v">≈ ${n}</div><div class="k">${t('Imágenes')} · ${spi.value} ${t('segundos por imagen')}</div></div>`;
  };
  upd();
  const saveSpi = debounce(() => patch({ secondsPerImage: Number(spi.value) }).catch(() => {}), 400);
  spi.oninput = () => { upd(); saveSpi(); };
  renderCharacterCard();
  $('#next').onclick = () => safe(async () => {
    await patch({ secondsPerImage: Number(spi.value), step: 3 });
    if (S.project.character?.mode !== 'none' && !S.project.character?.confirmed && !confirm('No has configurado el personaje. Se creará automáticamente a partir del guion durante la generación. ¿Continuar?')) return;
    go(`#/p/${S.project.id}/3`);
  });
}

function styleCard(s, selected) {
  return `<button class="style-card ${selected ? 'selected' : ''}" data-style="${esc(s.id)}" title="${esc(s.name)}">
    <div class="img"><img loading="lazy" src="/api/thumb/style/${esc(s.id)}" alt="${esc(s.name)}"></div>
    <div class="nm">${esc(s.name)}${s.custom ? ' <span class="pill coral" style="padding:1px 6px;font-size:10px">IA</span>' : ''}</div>
    <span class="check">${icon('check')}</span></button>`;
}

function renderStyles() {
  const p = S.project;
  const featured = S.styles.filter(s => s.featured);
  const sel = S.styles.find(s => s.id === p.styleId);
  const list = sel && !sel.featured ? [sel, ...featured.slice(0, 7)] : featured;
  $('#styles').innerHTML = list.map(s => styleCard(s, s.id === p.styleId)).join('') +
    `<button class="style-card special" id="all-styles">${icon('grid')}${t('Ver todos los estilos')}</button>
     <button class="style-card special" id="ai-style">${icon('wand')}${t('Crear estilo con IA')}</button>`;
  $$('#styles [data-style]').forEach(b => b.onclick = () => selectStyle(b.dataset.style));
  $('#all-styles').onclick = openAllStyles;
  $('#ai-style').onclick = openAiStyle;
}

async function selectStyle(styleId) {
  await safe(() => patch({ styleId }));
  $$('[data-style]').forEach(x => x.classList.toggle('selected', x.dataset.style === styleId));
  if (!$(`#styles [data-style="${CSS.escape(styleId)}"]`)) renderStyles();
  const c = S.project.character;
  if (c?.mode === 'auto' && c.samples?.length && c.samples[0].styleId !== styleId) toast('Has cambiado el estilo: regenera las muestras del personaje para que coincidan.');
}

function openAllStyles() {
  openModal(`<h2>${t('Ver todos los estilos')}</h2><p class="muted">${S.styles.length} estilos disponibles</p><div class="style-grid" style="margin-top:16px">${S.styles.map(s => styleCard(s, s.id === S.project.styleId)).join('')}</div>`, m => {
    $$('[data-style]', m).forEach(b => b.onclick = async () => { await selectStyle(b.dataset.style); closeModal(); renderStyles(); });
  }, 'wide');
}

function openAiStyle() {
  openModal(`<h2>${t('Crear estilo con IA')}</h2><p class="muted">Describe cómo quieres que se vean las imágenes. La IA lo convierte en una configuración visual que se aplicará igual a todas las escenas.</p>
    <textarea class="field" id="sdesc" rows="5" maxlength="1500" placeholder="Ej.: ilustración tipo grabado antiguo en tinta sepia, con trazos finos, fondos de pergamino y luz de vela"></textarea>
    <div id="sres"></div>
    <div class="actions"><button class="btn btn-primary" id="sgo">${icon('sparkle')} Crear estilo</button></div>`, m => {
    $('#sgo', m).onclick = () => safe(async () => {
      $('#sgo', m).disabled = true;
      $('#sres', m).innerHTML = `<div class="status"><span class="spin"></span>Diseñando el estilo y generando su imagen de muestra…</div>`;
      try {
        const s = await api.post('/api/styles/custom', { description: $('#sdesc', m).value });
        S.styles = await api.get('/api/styles');
        await selectStyle(s.id); closeModal(); renderStyles(); toast(`Estilo «${s.name}» creado y seleccionado`);
      } finally { if ($('#sgo', m)) { $('#sgo', m).disabled = false; $('#sres', m).innerHTML = ''; } }
    });
  });
}

const MODE_LABEL = { auto: 'Automático', upload: 'Subir el mío', channel: 'De tus canales', none: 'Sin personaje' };

function renderCharacterCard() {
  const c = S.project.character || { mode: 'auto' };
  const el = $('#char');
  const img = c.mode !== 'none' && c.ref ? `<img src="${c.ref}" alt="">` : icon(c.mode === 'none' ? 'ban' : 'user');
  const title = c.mode === 'none' ? t('Sin personaje') : c.confirmed ? esc(c.name || 'Personaje') : 'Automático (se creará a partir del guion)';
  const sub = c.mode === 'none' ? 'Escenas sin protagonista recurrente' : c.confirmed ? `${t(MODE_LABEL[c.mode])} · se mantendrá igual en todas las escenas` : 'Configúralo para elegir entre dos muestras, subir el tuyo o usar uno guardado';
  el.innerHTML = `<div class="char-card"><div class="ph">${img}</div><div class="grow"><div style="font-weight:700">${title}</div><div class="small muted">${sub}</div></div>
    <button class="btn" id="char-btn">${icon('user')} ${c.confirmed || c.mode === 'none' ? t('Cambiar') : t('Configurar personaje')}</button></div>`;
  $('#char-btn').onclick = openCharacterModal;
}

// ── Modal genérico ─────────────────────────────────────
function openModal(html, onMount, cls = '') {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true"><button class="close" aria-label="Cerrar">${icon('x')}</button><div class="modal-body">${html}</div></div>`;
  back.addEventListener('mousedown', e => { if (e.target === back) closeModal(); });
  $('.close', back).onclick = closeModal;
  document.body.appendChild(back);
  document.addEventListener('keydown', escClose);
  onMount?.($('.modal', back));
  return $('.modal', back);
}
function closeModal() { document.querySelectorAll('.modal-back').forEach(m => m.remove()); document.removeEventListener('keydown', escClose); S.modalPoll && stopPoll(); S.modalPoll = false; }
function escClose(e) { if (e.key === 'Escape') { if (document.querySelector('.lightbox')) document.querySelector('.lightbox').remove(); else closeModal(); } }
function lightbox(src, text) {
  const lb = document.createElement('div'); lb.className = 'lightbox';
  lb.innerHTML = `<div class="lb-inner"><img src="${src}" alt="" style="margin:0 auto">${text ? `<div class="lb-text">${text}</div>` : ''}</div>`;
  lb.onclick = e => { if (e.target === lb || e.target.tagName === 'IMG') lb.remove(); };
  document.body.appendChild(lb);
}

// ── Modal de personaje ─────────────────────────────────
async function openCharacterModal() {
  const c = S.project.character || { mode: 'auto' };
  const st = { mode: c.mode === 'channel' ? 'channel' : c.mode || 'auto', name: c.name || '', save: !!c.save, instruction: '', savedId: c.savedId || null, selected: c.selected ?? 0 };
  const saved = await api.get('/api/characters').catch(() => []);
  const modal = openModal(`<h2>${t('Personaje')}</h2><p class="muted" style="margin:0">El personaje se mantiene consistente en todas las escenas del vídeo.</p>
    <div class="mode-grid">
      ${[['auto', 'sparkle', 'Automático', 'La IA lee el guion y crea 2 muestras'], ['upload', 'upload', 'Subir el mío', 'Usa tu imagen de referencia'], ['channel', 'folder', 'De tus canales', 'Personajes guardados'], ['none', 'ban', 'Sin personaje', 'Sin protagonista recurrente']]
        .map(([k, ic, tl, s]) => `<button class="mode ${st.mode === k ? 'selected' : ''}" data-mode="${k}">${icon(ic)}<span class="t">${t(tl)}</span><span class="s">${s}</span></button>`).join('')}
    </div><div id="mbody"></div>`, null, 'wide');

  const keep = () => {
    if ($('#cname', modal)) st.name = $('#cname', modal).value;
    if ($('#csave', modal)) st.save = $('#csave', modal).checked;
    if ($('#cinst', modal)) st.instruction = $('#cinst', modal).value;
  };
  const footer = (canConfirm, label = t('Usar este personaje')) => `
    ${st.mode !== 'none' && st.mode !== 'channel' ? `<div class="grid-2" style="margin-top:18px;align-items:end">
      <div><label class="label" for="cname">${t('Nombre')}</label><input class="field" id="cname" value="${esc(st.name)}" placeholder="Ej.: Sofía"></div>
      <label class="toggle" style="padding-bottom:12px"><input type="checkbox" id="csave" ${st.save ? 'checked' : ''}><span class="sw"></span><span>${t('Guardar para próximos vídeos')}</span></label></div>` : ''}
    <div class="actions"><button class="btn btn-ghost" id="ccancel">Cancelar</button><button class="btn btn-primary" id="cok" ${canConfirm ? '' : 'disabled'}>${icon('check')} ${label}</button></div>`;

  const draw = () => {
    const p = S.project, ch = p.character || {};
    const tk = p.tasks?.samples, busy = tk?.status === 'running';
    const body = $('#mbody', modal);
    if (!body) return;
    keep();
    if (st.mode === 'auto') {
      const samples = ch.mode === 'auto' ? ch.samples || [] : [];
      if (!st.name && samples[st.selected]) st.name = samples[st.selected].name;
      body.innerHTML = `
        ${!samples.length && !busy ? `<div class="notice">La IA analizará el guion y el estilo <b>${esc(S.styles.find(s => s.id === p.styleId)?.name || '')}</b> y creará dos muestras de personaje para que elijas una.</div><div class="actions" style="justify-content:flex-start"><button class="btn btn-primary" id="gen-s">${icon('sparkle')} ${t('Generar muestras')}</button></div>` : ''}
        ${busy ? taskStatusHtml(tk) : tk?.status === 'error' ? taskStatusHtml(tk) : ''}
        ${samples.length ? `<div class="samples" style="margin-top:14px">${samples.map((s, i) => `
          <div class="sample ${st.selected === i ? 'selected' : ''}" data-sample="${i}" role="button" tabindex="0">
            <div class="img"><img src="${s.image}" alt=""></div>
            <div class="cap"><span>${t('Muestra')} ${i + 1} · ${esc(s.name)}</span>${s.previous ? '<span class="pill coral">modificada</span>' : ''}</div>
            <button class="zoom" data-zoom="${i}" title="Ampliar">${icon('zoom')}</button><span class="check">${icon('check')}</span>
          </div>`).join('')}</div>
          ${!busy ? `<div class="status ok">${icon('check', 'ico')}<div class="grow">${t('Muestras listas')}</div><button class="btn btn-sm" id="regen-s">${icon('refresh')} ${t('Regenerar muestras')}</button></div>` : ''}
          <div style="margin-top:16px"><label class="label" for="cinst">${t('¿Qué le cambiamos a la muestra?')}</label>
          <div class="row"><input class="field grow" id="cinst" value="${esc(st.instruction)}" placeholder="Ej.: más joven, con chaqueta roja" ${busy ? 'disabled' : ''}><button class="btn" id="mod-s" ${busy ? 'disabled' : ''}>${icon('wand')} ${t('Aplicar cambio')}</button></div></div>` : ''}
        ${footer(samples.length && !busy)}`;
      $('#gen-s', body) && ($('#gen-s', body).onclick = () => genSamples());
      $('#regen-s', body) && ($('#regen-s', body).onclick = () => genSamples());
      $('#mod-s', body) && ($('#mod-s', body).onclick = () => { keep(); if (!st.instruction.trim()) return toast('Escribe qué quieres cambiar', true); safe(async () => { S.project = await api.post(`/api/projects/${p.id}/character/modify`, { index: st.selected, instruction: st.instruction }); st.instruction = ''; follow(); }); });
      $$('[data-sample]', body).forEach(el => el.onclick = e => {
        const i = Number(el.dataset.sample);
        if (e.target.closest('[data-zoom]')) return lightbox(samples[i].image, `${t('Muestra')} ${i + 1} · ${esc(samples[i].name)}<br><span class="small dim">${esc(samples[i].sheet)}</span>`);
        keep(); st.selected = i; st.name = samples[i].name; draw();
      });
    } else if (st.mode === 'upload') {
      const up = ch.mode === 'upload' ? ch : null;
      body.innerHTML = `<div class="grid-2"><label class="dropzone" id="cdrop">${icon('upload')}<div><b>Sube una imagen de referencia</b></div><div class="small">PNG, JPG o WebP · se respetará la identidad del personaje</div><input type="file" id="cfile" accept="image/*" hidden></label>
        <div class="sample" style="cursor:default"><div class="img">${up?.ref ? `<img src="${up.ref}" alt="">` : icon('image').replace('<svg', '<svg width="40" height="40"')}</div></div></div>
        ${busy || tk?.status === 'error' ? taskStatusHtml(tk) : up?.sheet ? `<div class="status ok">${icon('check', 'ico')}<div class="small">${esc(up.sheet)}</div></div>` : ''}
        ${footer(!!up?.ref && !busy)}`;
      const input = $('#cfile', body);
      const send = f => safe(async () => { const fd = new FormData(); fd.append('file', f); S.project = await api.post(`/api/projects/${p.id}/character/upload`, fd); if (!st.name && S.project.character.name) st.name = S.project.character.name; draw(); follow(); });
      input.onchange = () => input.files[0] && send(input.files[0]);
      const dz = $('#cdrop', body);
      dz.ondragover = e => { e.preventDefault(); dz.classList.add('drag'); }; dz.ondragleave = () => dz.classList.remove('drag');
      dz.ondrop = e => { e.preventDefault(); dz.classList.remove('drag'); e.dataTransfer.files[0] && send(e.dataTransfer.files[0]); };
    } else if (st.mode === 'channel') {
      body.innerHTML = saved.length ? `<div class="style-grid">${saved.map(s => `<button class="style-card ${st.savedId === s.id ? 'selected' : ''}" data-saved="${s.id}"><div class="img" style="background:#e9e7e2"><img src="${s.ref}" alt="" style="object-fit:contain"></div><div class="nm">${esc(s.name)}<div class="small dim" style="font-weight:500">${esc(s.styleName || '')}</div></div><span class="check">${icon('check')}</span></button>`).join('')}</div>${footer(!!st.savedId)}`
        : `<div class="notice">Todavía no tienes personajes guardados. Activa «${t('Guardar para próximos vídeos')}» al crear uno.</div>${footer(false)}`;
      $$('[data-saved]', body).forEach(b => b.onclick = () => { st.savedId = b.dataset.saved; draw(); });
    } else {
      body.innerHTML = `<div class="notice">Las escenas se generarán sin un protagonista recurrente: cada imagen mostrará lo que se narra (lugares, objetos, personas anónimas, diagramas…).</div>${footer(true)}`;
    }
    $('#ccancel', body).onclick = closeModal;
    $('#cok', body).onclick = () => { keep(); safe(async () => {
      S.project = await api.post(`/api/projects/${p.id}/character/confirm`, { mode: st.mode, name: st.name, save: st.save, index: st.selected, savedId: st.savedId });
      closeModal(); renderCharacterCard(); toast(st.mode === 'none' ? 'Vídeo sin personaje' : `Personaje «${S.project.character.name}» listo`);
    }); };
  };
  const follow = () => { S.modalPoll = true; draw(); watchTask('samples', () => draw(), (p, tk) => { S.modalPoll = false; if (tk.status === 'error') toast(tk.error, true); draw(); }); };
  const genSamples = () => safe(async () => { S.project = await api.post(`/api/projects/${S.project.id}/character/samples`); st.selected = 0; st.name = ''; follow(); });
  $$('[data-mode]', modal).forEach(b => b.onclick = () => { keep(); st.mode = b.dataset.mode; $$('[data-mode]', modal).forEach(x => x.classList.toggle('selected', x === b)); draw(); });
  draw();
  if (S.project.tasks?.samples?.status === 'running') follow();
}

// ══════════════════════════════════════════════════════
// ETAPA 3 — REVISIÓN Y GENERAR
// ══════════════════════════════════════════════════════
function projectFacts(p, extra = {}) {
  const style = S.styles.find(s => s.id === p.styleId);
  const n = extra.scenes ?? sceneCount(p.audio.duration, p.secondsPerImage);
  const c = p.character || {};
  return [
    ['Duración', fmtDur(extra.duration ?? p.audio.duration)], ['Escenas', n], ['Duración de cada imagen', `${p.secondsPerImage} s`],
    ['Estilo', style?.name || p.styleId], ['Voz', p.voiceName || '—'],
    ['Personaje', c.mode === 'none' ? 'Sin personaje' : c.name || 'Automático'],
    ['Formato', 'MP4'], ['Resolución', p.format === '9:16' ? '1080p · 1080×1920' : '1080p · 1920×1080'], ['Relación de aspecto', p.format],
  ];
}

function viewReview() {
  const p = S.project;
  if (!p.audio?.ready || p.audio.stale) return go(`#/p/${p.id}/1`);
  renderTopbar(3);
  const n = sceneCount(p.audio.duration, p.secondsPerImage);
  // Vista previa del reparto del guion en escenas (estimación proporcional; el reparto exacto se hace con la transcripción).
  const toks = p.script.match(/\S+/g) || [];
  const per = Math.max(1, Math.ceil(toks.length / n));
  const snippets = Array.from({ length: Math.min(n, 12) }, (_, i) => toks.slice(i * per, i * per + 9).join(' '));
  const vertical = p.format === '9:16';
  app.innerHTML = `<div class="wrap">
    <div class="hero"><h1>${t('Todo listo. Revisa y genera.')}</h1><p>${t('Revisa lo que va en tu vídeo y genéralo.')}</p></div>
    <div class="card review">
      <div class="preview">
        <div class="cover ${vertical ? 'v' : ''}"><img src="/api/thumb/style/${esc(p.styleId)}" alt="">
          <span class="badge rev badge-style" style="background:rgba(0,0,0,.6);color:#fff;border-color:transparent">${esc(S.styles.find(s => s.id === p.styleId)?.name || '')}</span>
          ${p.character?.mode !== 'none' && p.character?.ref ? `<div class="char"><img src="${p.character.ref}" alt=""></div>` : ''}</div>
        <div class="strip">${snippets.map((s, i) => `<div class="s"><b>${i + 1}</b>${esc(s)}…</div>`).join('')}</div>
        ${n > 12 ? `<div class="small dim" style="margin-top:8px">+ ${n - 12} escenas más</div>` : ''}
      </div>
      <div class="facts"><h3>${esc(p.title)}</h3>${projectFacts(p).map(([k, v]) => `<div class="fact"><span class="k">${t(k)}</span><span class="v">${esc(v)}</span></div>`).join('')}</div>
    </div>
    <div class="spacer"></div>
    <div class="panel"><div class="panel-title">${t('Música de fondo')} <span class="pill">opcional</span></div><div id="music"></div></div>
    <div class="panel"><div class="panel-title">${t('¿Quién crea las imágenes?')}</div>
      <div class="grid-2" id="img-src">
        <button class="choice" data-src="auto"><span><span class="t">${t('Automático con IA')}</span><br><span class="s">${t('3 Clics crea todas las imágenes por ti (Gemini).')}</span></span></button>
        <button class="choice" data-src="flow"><span><span class="t">Google Flow</span><br><span class="s">${t('Tú las creas en Flow con los prompts de 3 Clics y se importan solas desde tu carpeta de Descargas.')}</span></span></button>
      </div>
      <div id="fp-box" style="margin-top:14px"><div class="label">${t('Prompts para Google Flow')}</div>
        <div class="grid-2" id="fp">
          <button class="choice" data-fp="fast"><span><span class="t">${t('Al instante')}</span><br><span class="s">${t('Listos en segundos, con la narración, el estilo y el personaje de cada escena.')}</span></span></button>
          <button class="choice" data-fp="ai"><span><span class="t">${t('Detallados con IA')}</span><br><span class="s">${t('La IA describe cada escena (encuadre, luz, acción). Tarda varios minutos.')}</span></span></button>
        </div></div></div>
    <div class="panel" id="rev-panel"><label class="toggle"><input type="checkbox" id="rev" ${p.reviewImages ? 'checked' : ''}><span class="sw"></span><span><b>${t('Revisar las imágenes antes de montar')}</b><br><span class="small muted">Se generan las imágenes y podrás corregir cualquier escena antes del montaje final.</span></span></label></div>
    <div class="actions"><a class="btn btn-ghost" href="#/p/${p.id}/2">${icon('arrowL')} ${t('Atrás')}</a><button class="btn btn-primary btn-lg" id="gen">${icon('sparkle')} ${t('Generar vídeo')}</button></div>
  </div>`;
  const drawMusic = () => {
    const m = S.project.music;
    $('#music').innerHTML = m ? `<div class="row wrap"><span class="pill coral">${icon('music').replace('<svg', '<svg width="13" height="13"')} ${esc(m.name)}</span><span class="small muted">Volumen</span><input type="range" class="range" id="mvol" min="0" max="0.5" step="0.01" value="${m.volume}" style="max-width:200px;--pct:${m.volume / 0.5 * 100}%"><button class="btn btn-sm btn-ghost" id="mrem">${icon('x')} Quitar</button></div><audio controls src="${m.url}"></audio>`
      : `<label class="dropzone" style="padding:18px">${icon('music')}<div class="small">Sube una pista de música (se repetirá y quedará por debajo de la voz)</div><input type="file" id="mfile" accept="audio/*" hidden></label>`;
    $('#mfile') && ($('#mfile').onchange = e => safe(async () => { const fd = new FormData(); fd.append('file', e.target.files[0]); $('#music').innerHTML = '<div class="status"><span class="spin"></span>Subiendo música…</div>'; S.project = await api.post(`/api/projects/${p.id}/music`, fd); drawMusic(); }).catch(drawMusic));
    $('#mrem') && ($('#mrem').onclick = () => safe(async () => { await patch({ removeMusic: true }); drawMusic(); }));
    $('#mvol') && ($('#mvol').oninput = debounce(e => { e.target.style.setProperty('--pct', `${e.target.value / 0.5 * 100}%`); patch({ musicVolume: Number(e.target.value) }); }, 300));
  };
  drawMusic();
  $('#rev').onchange = e => patch({ reviewImages: e.target.checked });
  let src = p.imageSource || (S.config.providers?.image ? 'auto' : 'flow');
  let fp = p.flowPrompts || 'fast';
  const drawSrc = () => {
    $$('#img-src [data-src]').forEach(b => b.classList.toggle('selected', b.dataset.src === src));
    $$('#fp [data-fp]').forEach(b => b.classList.toggle('selected', b.dataset.fp === fp));
    $('#rev-panel').hidden = src === 'flow'; // con Flow la revisión es siempre manual
    $('#fp-box').hidden = src !== 'flow';
  };
  $$('#fp [data-fp]').forEach(b => b.onclick = () => { fp = b.dataset.fp; drawSrc(); patch({ flowPrompts: fp }); });
  $$('#img-src [data-src]').forEach(b => b.onclick = () => { src = b.dataset.src; drawSrc(); patch({ imageSource: src }); });
  drawSrc();
  $('#gen').onclick = () => safe(async () => {
    $('#gen').disabled = true;
    try { S.project = await api.post(`/api/projects/${p.id}/generate`, { reviewImages: $('#rev').checked, imageSource: src, flowPrompts: fp }); go(`#/p/${p.id}/gen`); }
    finally { if ($('#gen')) $('#gen').disabled = false; }
  });
}

// ══════════════════════════════════════════════════════
// PANTALLA DE GENERACIÓN
// ══════════════════════════════════════════════════════
const GRID_LIMIT = 40;
function viewGenerate() {
  const p = S.project;
  if (!p.job) return go(`#/p/${p.id}/3`);
  if (p.job.status === 'done') return go(`#/p/${p.id}/done`);
  renderTopbar(4);
  S.showAll = false;
  app.innerHTML = `<div class="wrap-wide">
    <div class="gen-head"><div><span class="badge run" id="badge">${t('GENERANDO')}</span><h1 class="gen-title">${esc(p.title)}</h1></div><div class="pct" id="pct">0%</div></div>
    <div class="card gen-progress">
      <div class="row between"><div class="gen-now" id="now"></div><div class="small muted" id="elapsed"></div></div>
      <div class="bar"><i id="bar" style="width:0"></i></div>
      <div class="gen-meta"><span id="msg"></span><span id="count"></span></div>
      <div class="gen-stats small muted" id="gen-stats"></div>
      <div id="gen-extra"></div>
    </div>
    <div id="flow-panel"></div>
    <div class="gen-layout">
      <div class="card stages" id="stages"></div>
      <div class="card" style="padding:16px"><div class="panel-title"><span>${t('Escenas')} <span class="muted" id="scn"></span></span><span class="small muted" id="grid-hint"></span></div>
        <div class="scene-grid ${p.format === '9:16' ? 'v' : ''}" id="grid"></div><div id="more" style="margin-top:12px;text-align:center"></div></div>
    </div></div>`;
  const tickElapsed = () => {
    const j = S.project.job; if (!j || !$('#elapsed')) return;
    const end = j.status === 'running' ? Date.now() : (j.pausedAt || j.finishedAt || Date.now());
    $('#elapsed').innerHTML = `${icon('clock').replace('<svg', '<svg width="13" height="13" style="display:inline;vertical-align:-2px"')} ${t('Tiempo')} ${fmtClock(((j.elapsedBefore || 0) + end - j.startedAt) / 1000)}`;
  };
  const timer = setInterval(() => { if (!$('#elapsed')) return clearInterval(timer); tickElapsed(); }, 1000);
  const update = p => {
    const j = p.job;
    $('#pct').textContent = `${j.progress}%`;
    $('#bar').style.width = `${j.progress}%`;
    const badge = $('#badge');
    const [cls, txt] = { running: ['run', 'GENERANDO'], review: ['rev', 'REVISIÓN'], error: ['err', 'ERROR'], done: ['ok', 'LISTO'] }[j.status] || ['run', 'GENERANDO'];
    badge.className = `badge ${cls}`; badge.textContent = t(txt);
    const cur = j.stages.find(s => s.key === j.current);
    $('#now').innerHTML = j.status === 'running' ? `<span class="spin"></span>${esc(stageHeadline(cur, p))}` : j.status === 'review' ? `${icon('image').replace('<svg', '<svg width="20" height="20"')} ${p.imageSource === 'flow' ? 'Crea las imágenes en Google Flow' : 'Revisa las imágenes antes de montar'}` : j.status === 'error' ? `${icon('alert').replace('<svg', '<svg width="20" height="20" style="color:var(--red)"')} La generación se ha detenido` : 'Completado';
    $('#msg').textContent = j.status === 'error' ? '' : j.message || '';
    const scenes = p.scenes || [];
    const doneN = scenes.filter(s => s.status === 'done').length;
    $('#count').textContent = scenes.length ? `${doneN} de ${scenes.length} imágenes` : '';
    if (scenes.length) {
      const c = { planned: 0, running: 0, done: 0, errors: 0 };
      for (const s of scenes) { if (s.planned || s.description) c.planned++; if (s.status === 'running') c.running++; else if (s.status === 'done') c.done++; else if (s.status === 'error') c.errors++; }
      const pend = scenes.length - c.done - c.running - c.errors;
      $('#gen-stats').innerHTML = [['Escenas preparadas', `${c.planned}/${scenes.length}`], ['En proceso', c.running], ['Completadas', c.done], ['Pendientes', pend], ['Errores', c.errors]]
        .map(([k, v]) => `<span>${t(k)} <b${k === 'Errores' && v ? ' style="color:var(--red)"' : ''}>${v}</b></span>`).join('');
    } else $('#gen-stats').innerHTML = '';
    $('#scn').textContent = scenes.length ? `— ${scenes.length}` : '';
    $('#stages').innerHTML = j.stages.map((s, i) => `<div class="stage ${s.status}"><span class="si">${s.status === 'done' ? icon('check') : s.status === 'error' ? icon('x') : s.status === 'running' ? '<span class="spin" style="width:14px;height:14px;border-width:2px"></span>' : i + 1}</span>
      <span class="grow">${t(s.label)}${s.status === 'running' || s.status === 'error' ? `<span class="sd">${esc(s.detail || '')}</span>` : ''}</span>${s.status === 'running' ? `<span class="pp">${Math.round((s.progress || 0) * 100)}%</span>` : ''}</div>`).join('');
    const extra = $('#gen-extra');
    if (j.status === 'error') extra.innerHTML = `<div class="status err">${icon('alert', 'ico')}<div class="grow">${esc(j.error)}</div><button class="btn btn-primary" id="retry">${icon('refresh')} ${t('Reintentar')}</button></div>`;
    else if (j.status === 'running' && p.imageSource === 'flow' && j.current !== 'montage') extra.innerHTML = `<div class="status"><span class="spin"></span><div class="grow">Escribiendo los prompts de cada escena para Google Flow. Cuando termine, aquí aparecerá el panel con el botón <b>«Abrir Google Flow»</b> y los prompts para copiar.</div></div>`;
    else if (j.status === 'review' && p.imageSource === 'flow') {
      const missing = scenes.filter(s => s.status !== 'done' || !s.image).map(s => s.n);
      extra.innerHTML = `<div class="status" style="border-color:${missing.length ? 'rgba(245,158,11,.4)' : 'rgba(34,197,94,.45)'}"><div class="grow">${missing.length
        ? `Faltan imágenes en ${missing.length} ${missing.length === 1 ? 'escena' : 'escenas'}: <span class="muted">${missing.slice(0, 15).join(', ')}${missing.length > 15 ? '…' : ''}</span>`
        : `${icon('check').replace('<svg', '<svg width="16" height="16" style="display:inline;vertical-align:-3px;color:var(--green)"')} Las ${scenes.length} escenas tienen imagen. Revisa el orden en la cuadrícula y monta el vídeo.`}</div>
        <button class="btn btn-primary" id="assemble" ${missing.length ? 'disabled' : ''}>${icon('film')} ${t('Montar vídeo')}</button></div>`;
    }
    else if (j.status === 'review') extra.innerHTML = `<div class="status" style="border-color:rgba(245,158,11,.4)"><div class="grow">Pulsa una escena para ver su texto y su prompt, y regenerarla si no corresponde. Cuando todo esté bien, monta el vídeo.</div><button class="btn btn-primary" id="assemble" ${scenes.some(s => s.status !== 'done') ? 'disabled' : ''}>${icon('film')} ${t('Montar vídeo')}</button></div>`;
    else extra.innerHTML = '';
    $('#retry') && ($('#retry').onclick = () => safe(async () => { S.project = await api.post(`/api/projects/${p.id}/retry`); update(S.project); poll(); }));
    $('#assemble') && ($('#assemble').onclick = () => safe(async () => { S.project = await api.post(`/api/projects/${p.id}/assemble`); update(S.project); poll(); }));
    $('#grid-hint').textContent = j.status === 'review' ? 'Pulsa una escena para revisarla' : doneN ? 'Pulsa una imagen para verla' : '';
    drawFlow(p);
    drawGrid(p);
    tickElapsed();
    if (j.status === 'done') { stopPoll(); setTimeout(() => go(`#/p/${p.id}/done`), 900); }
  };
  const waitingFlow = p => p.imageSource === 'flow' && p.job.status === 'review';
  const poll = () => startLive(p => { update(p); if (p.job.status !== 'running' && !waitingFlow(p) && !p.scenes?.some(s => s.status === 'running')) stopPoll(); });
  S.genUpdate = update; S.genPoll = poll;
  update(p);
  if (p.job.status === 'running' || waitingFlow(p) || p.scenes?.some(s => s.status === 'running')) poll();
}

function stageHeadline(stage, p) {
  if (!stage) return '';
  const map = { prep: 'Preparando el proyecto', narration: 'Procesando la narración', transcript: 'Sincronizando la voz con el texto', scenes: 'Describiendo cada escena', character: 'Preparando el personaje', prompts: 'Escribiendo los prompts visuales', images: 'Generando imágenes', montage: 'Montando el vídeo' };
  return map[stage.key] || stage.label;
}

function drawGrid(p) {
  const grid = $('#grid'); if (!grid) return;
  const scenes = p.scenes?.length ? p.scenes : [];
  if (!scenes.length) {
    const n = sceneCount(p.audio.duration, p.secondsPerImage);
    grid.innerHTML = Array.from({ length: Math.min(n, GRID_LIMIT) }, (_, i) => `<div class="tile"><span class="num">${i + 1}</span><span class="st"><span class="pend"></span></span></div>`).join('');
    $('#more').innerHTML = n > GRID_LIMIT ? `<span class="small dim">+ ${n - GRID_LIMIT} escenas</span>` : '';
    return;
  }
  const shown = S.showAll ? scenes : scenes.slice(0, GRID_LIMIT);
  if (grid.children.length !== shown.length || !grid.querySelector('[data-n]')) grid.innerHTML = shown.map(s => `<button class="tile" data-n="${s.n}"></button>`).join('');
  shown.forEach(s => {
    const el = grid.querySelector(`[data-n="${s.n}"]`);
    const key = `${s.status}|${s.thumb}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.className = `tile ${s.status}`;
    el.title = s.text;
    el.innerHTML = `${s.status === 'done' && s.thumb ? `<img src="${s.thumb}" alt="">` : ''}<span class="num">${s.n}</span>
      ${s.status === 'done' ? `<span class="ok">${icon('check')}</span>` : s.status === 'running' ? '<span class="st"><span class="spin"></span></span>' : s.status === 'error' ? `<span class="st" style="color:var(--red)">${icon('alert').replace('<svg', '<svg width="20" height="20"')}</span>` : '<span class="st"><span class="pend"></span></span>'}`;
    el.onclick = () => openScene(s.n);
  });
  const rest = scenes.length - shown.length;
  const allDone = scenes.every(s => s.status === 'done');
  $('#more').innerHTML = rest > 0 ? `<button class="btn btn-sm" id="show-all" ${allDone || p.job.status !== 'running' ? '' : ''}>${allDone ? `Ver las ${rest} escenas restantes` : `Ver las ${rest} escenas restantes (${scenes.slice(GRID_LIMIT).filter(s => s.status === 'done').length} terminadas)`}</button>` : '';
  $('#show-all') && ($('#show-all').onclick = () => { S.showAll = true; grid.innerHTML = ''; drawGrid(S.project); });
}

function openScene(n) {
  const p = S.project, s = p.scenes.find(x => x.n === n);
  if (!s) return;
  if (p.imageSource === 'flow' && p.job.status === 'review') return openFlowScene(n);
  const editable = p.job.status === 'review' || p.job.status === 'error';
  if (!editable) {
    if (s.status === 'done') lightbox(s.image, `<b>Escena ${s.n}</b> · ${fmtClock(s.start)}–${fmtClock(s.end)}<br>«${esc(s.text)}»`);
    return;
  }
  openModal(`<h2>Escena ${s.n} <span class="small muted">${fmtClock(s.start)}–${fmtClock(s.end)} · ${s.duration.toFixed(1)} s</span></h2>
    <div class="grid-2" style="margin-top:14px;align-items:start">
      <div>${s.image ? `<img src="${s.image}" alt="" style="border-radius:12px;width:100%">` : `<div class="notice">Sin imagen todavía</div>`}
        ${s.error ? `<div class="status err">${icon('alert', 'ico')}<div class="small">${esc(s.error)}</div></div>` : ''}</div>
      <div><label class="label">Texto narrado</label><div class="notice" style="color:var(--text)">«${esc(s.text)}»</div>
        <div class="spacer"></div><label class="label" for="sp">Prompt visual (puedes editarlo)</label>
        <textarea class="field" id="sp" rows="9">${esc(s.prompt || '')}</textarea></div>
    </div>
    <div class="actions"><button class="btn btn-ghost" id="sc-close">Cerrar</button><button class="btn btn-primary" id="sc-regen">${icon('refresh')} Regenerar imagen</button></div>`, m => {
    $('#sc-close', m).onclick = closeModal;
    $('#sc-regen', m).onclick = () => safe(async () => {
      S.project = await api.post(`/api/projects/${p.id}/scenes/${n}/regenerate`, { prompt: $('#sp', m).value });
      closeModal(); S.genUpdate?.(S.project); S.genPoll?.();
    });
  }, 'wide');
}

// ══════════════════════════════════════════════════════
// GOOGLE FLOW · prompts para copiar + importación automática de las imágenes
// ══════════════════════════════════════════════════════
const FLOW_URL = 'https://labs.google/fx/tools/flow';
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
}
const sceneHasImage = s => s.status === 'done' && s.image;
/** Siguiente escena para copiar: la primera sin imagen después de la última copiada (o la primera sin imagen). */
function nextFlowScene(p) {
  const empty = p.scenes.filter(s => !sceneHasImage(s));
  return empty.find(s => s.n > (S.flowCopied || 0)) || empty[0] || null;
}
const RESULT_LABEL = { ok: ['green', 'Importada'], duplicate: ['', 'Duplicada'], invalid: ['coral', 'No válida'], extra: ['', 'Sobrante'], swap: ['', 'Orden'], clear: ['', 'Quitada'] };

async function flowUpload(files, scene) {
  const p = S.project;
  const list = [...files].filter(f => /\.(png|jpe?g|webp)$/i.test(f.name) || /^image\//.test(f.type));
  if (!list.length) return toast('No hay imágenes PNG, JPG o WEBP en lo que has elegido', true);
  list.sort((a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name, 'es', { numeric: true }));
  const fd = new FormData();
  list.forEach(f => fd.append('files', f, f.name));
  fd.append('meta', JSON.stringify(list.map(f => ({ name: f.name, lastModified: f.lastModified }))));
  if (scene) fd.append('scene', scene);
  const st = $('#fl-upload-st'); if (st) st.innerHTML = `<span class="spin"></span> Importando ${list.length} ${list.length === 1 ? 'imagen' : 'imágenes'}…`;
  try {
    const r = await api.post(`/api/projects/${p.id}/flow/import`, fd);
    S.project = r.project; S.genUpdate?.(S.project);
    const ok = r.results.filter(x => x.result === 'ok').length, dup = r.results.filter(x => x.result === 'duplicate').length;
    toast(`${ok} ${ok === 1 ? 'imagen importada' : 'imágenes importadas'}${dup ? ` · ${dup} duplicadas` : ''}${r.missing.length ? ` · faltan ${r.missing.length}` : ' · ¡todas las escenas tienen imagen!'}`);
  } finally { if ($('#fl-upload-st')) $('#fl-upload-st').textContent = ''; }
}

function drawFlow(p) {
  const box = $('#flow-panel'); if (!box) return;
  if (p.imageSource !== 'flow' || p.job.status !== 'review' || !p.scenes?.length) { box.innerHTML = ''; box.dataset.built = ''; return; }
  const scenes = p.scenes, total = scenes.length;
  if (!box.dataset.built) {
    box.dataset.built = '1';
    const ch = p.character?.mode !== 'none' && p.character?.ref ? p.character : null;
    box.innerHTML = `<div class="card flow-card">
      <div class="panel-title"><span>${icon('image').replace('<svg', '<svg width="18" height="18" style="display:inline;vertical-align:-3px;margin-right:6px"')}Imágenes con Google Flow</span><span class="pill" id="fl-count"></span></div>
      <ol class="flow-steps">
        <li><div class="grow"><b>Abre Google Flow</b> e inicia sesión con tu cuenta de Google. Elige formato <b>${p.format === '9:16' ? 'vertical 9:16' : 'horizontal 16:9'}</b> y <b>1 imagen por prompt</b>.</div>
          <a class="btn btn-sm" href="${FLOW_URL}" target="_blank" rel="noopener">${icon('arrowR')} Abrir Google Flow</a></li>
        ${ch ? `<li><div class="grow"><b>Personaje:</b> descarga su imagen y añádela en Flow como referencia (ingrediente) para que salga siempre igual.</div>
          <a class="btn btn-sm" href="${ch.ref}" download="personaje-${esc((ch.name || 'ref').replace(/[^\w-]+/g, '-'))}.png">${icon('download')} Imagen del personaje</a></li>` : ''}
        <li><div class="grow"><b>Importación automática:</b> 3 Clics vigila la carpeta donde se guardan tus descargas y coloca cada imagen nueva en su escena.
          <div class="row" style="flex-wrap:wrap;margin-top:8px;gap:8px"><input class="field" id="fl-folder" style="flex:1;min-width:220px" placeholder="Carpeta de descargas" value="${esc(p.flowWatch?.folder || p.flow?.folder || '')}">
          <button class="btn btn-sm" id="fl-watch"></button></div>
          <div class="small" id="fl-watch-st" style="margin-top:6px"></div></div></li>
        <li><div class="grow"><b>Copia el prompt</b>, pégalo en Flow, genera la imagen y pulsa <b>Descargar</b>. Repite con el siguiente: van en orden.</div>
          <button class="btn btn-primary btn-sm" id="fl-next"></button></li>
      </ol>
      <label class="dropzone" id="fl-drop" style="padding:16px;margin-top:14px">${icon('upload')}
        <div class="small"><b>¿Ya tienes las imágenes?</b> Arrástralas aquí todas a la vez, o pulsa para elegirlas. <span class="muted">Se ordenan solas: por número en el nombre (1.png, escena-2.jpg…) o por orden de descarga.</span></div>
        <input type="file" id="fl-files" accept="image/png,image/jpeg,image/webp" multiple hidden></label>
      <div class="row" style="flex-wrap:wrap;margin-top:8px;gap:8px"><button class="btn btn-sm btn-ghost" id="fl-dir">${icon('folder')} Importar una carpeta entera</button><input type="file" id="fl-dir-in" webkitdirectory multiple hidden><span class="small muted" id="fl-upload-st"></span></div>
      <details class="flow-list" id="fl-list-d"><summary><b>Todos los prompts</b> <span class="muted small">(${total})</span></summary>
        <div class="row" style="flex-wrap:wrap;gap:8px;margin:10px 0"><button class="btn btn-sm" id="fl-copy-all">${icon('copy')} Copiar todos (uno por línea)</button>
          <a class="btn btn-sm" href="/api/projects/${p.id}/flow/prompts.txt">${icon('download')} Descargar lista (.txt)</a></div>
        <div class="flow-prompts" id="fl-prompts">${scenes.map(s => `<div class="fp" data-fp="${s.n}"><span class="fn">${s.n}</span><div class="grow"><div class="small">«${esc(s.text.slice(0, 140))}${s.text.length > 140 ? '…' : ''}»</div><div class="small muted fpp">${esc((s.prompt || '').slice(0, 160))}…</div></div><button class="btn btn-sm" data-cp="${s.n}" title="Copiar prompt">${icon('copy')}</button></div>`).join('')}</div>
      </details>
      <div class="flow-log small" id="fl-log"></div>
    </div>`;
    const drop = $('#fl-drop');
    $('#fl-files').onchange = e => safe(() => flowUpload(e.target.files)).finally(() => { e.target.value = ''; });
    $('#fl-dir').onclick = () => $('#fl-dir-in').click();
    $('#fl-dir-in').onchange = e => safe(() => flowUpload(e.target.files)).finally(() => { e.target.value = ''; });
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('drag'); };
    drop.ondragleave = () => drop.classList.remove('drag');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('drag'); safe(() => flowUpload(e.dataTransfer.files)); };
    $('#fl-watch').onclick = () => safe(async () => {
      const on = S.project.flowWatch?.active;
      S.project = await api.post(`/api/projects/${p.id}/flow/watch`, on ? { stop: true } : { folder: $('#fl-folder').value });
      if ($('#fl-folder') && S.project.flowWatch?.folder) $('#fl-folder').value = S.project.flowWatch.folder;
      S.genUpdate?.(S.project);
    });
    const copyScene = async n => {
      const s = S.project.scenes.find(x => x.n === n);
      await copyText(s.prompt || ''); S.flowCopied = n;
      toast(`Prompt de la escena ${n} copiado. Pégalo en Google Flow.`);
      drawFlow(S.project);
    };
    $('#fl-next').onclick = () => { const s = nextFlowScene(S.project); if (s) copyScene(s.n); };
    $('#fl-prompts').onclick = e => { const b = e.target.closest('[data-cp]'); if (b) copyScene(Number(b.dataset.cp)); };
    // Un prompt por línea, en orden: el formato que piden las extensiones de Flow para generar en lote.
    $('#fl-copy-all').onclick = async () => { await copyText(S.project.scenes.map(s => (s.prompt || '').replace(/\s+/g, ' ').trim()).join('\n')); toast(`${total} prompts copiados, uno por línea`); };
    if (!$('#fl-folder').value) api.get('/api/flow/default-folder').then(r => { if ($('#fl-folder') && !$('#fl-folder').value) $('#fl-folder').value = r.folder; }).catch(() => {});
  }
  // Partes que cambian
  const done = scenes.filter(sceneHasImage).length;
  $('#fl-count').textContent = `${done} de ${total} imágenes`;
  $('#fl-count').className = `pill ${done === total ? 'green' : ''}`;
  const w = p.flowWatch;
  $('#fl-watch').innerHTML = w?.active ? `${icon('x')} Detener` : `${icon('folder')} Vigilar esta carpeta`;
  $('#fl-watch').className = `btn btn-sm ${w?.active ? '' : 'btn-primary'}`;
  $('#fl-folder').disabled = !!w?.active;
  $('#fl-watch-st').innerHTML = w?.active
    ? `<span class="pill green"><span class="spin" style="width:10px;height:10px;border-width:2px"></span> Vigilando</span> <span class="muted">Las imágenes que descargues desde ahora se importarán solas${w.imported ? ` · ${w.imported} importadas` : ''}.</span>${w.error ? `<div style="color:var(--red)">${esc(w.error)}</div>` : ''}`
    : done === total ? '<span class="muted">Todas las escenas tienen imagen.</span>' : '<span class="muted">Pulsa «Vigilar esta carpeta» antes de empezar a descargar.</span>';
  const next = nextFlowScene(p);
  $('#fl-next').innerHTML = next ? `${icon('copy')} Copiar prompt · escena ${next.n}` : `${icon('check')} Todas tienen imagen`;
  $('#fl-next').disabled = !next;
  scenes.forEach(s => { const el = $(`[data-fp="${s.n}"]`); if (el) { el.classList.toggle('ok', !!sceneHasImage(s)); el.classList.toggle('cur', s.n === S.flowCopied); } });
  const log = (p.flow?.log || []).slice(0, 6);
  $('#fl-log').innerHTML = log.length ? `<div class="muted" style="margin:12px 0 6px">Últimos movimientos</div>${log.map(e => { const [c, l] = RESULT_LABEL[e.result] || ['', e.result];
    return `<div class="row" style="gap:8px;margin:3px 0"><span class="pill ${c}">${l}</span><span class="grow">${esc(e.name || '')}${e.name && e.note ? ' → ' : ''}<span class="muted">${esc(e.note || '')}</span></span><span class="dim">${new Date(e.at).toLocaleTimeString()}</span></div>`; }).join('')}` : '';
}

function openFlowScene(n) {
  const p = S.project, s = p.scenes.find(x => x.n === n), total = p.scenes.length;
  openModal(`<h2>Escena ${s.n} <span class="small muted">${fmtClock(s.start)}–${fmtClock(s.end)} · ${s.duration.toFixed(1)} s</span></h2>
    <div class="grid-2" style="margin-top:14px;align-items:start">
      <div>${sceneHasImage(s) ? `<img src="${s.image}" alt="" style="border-radius:12px;width:100%">
          <div class="small muted" style="margin-top:6px">${esc(s.originalName || '')}${s.importedAt ? ` · importada ${new Date(s.importedAt).toLocaleString()}` : ''}${s.imgW ? ` · ${s.imgW}×${s.imgH}` : ''}</div>
          ${s.aspectWarn ? `<div class="small" style="color:var(--amber, #f59e0b);margin-top:4px">${esc(s.aspectWarn)}</div>` : ''}`
        : `<div class="notice">Esta escena aún no tiene imagen. Copia su prompt, créala en Google Flow y descárgala (o súbela aquí).</div>`}</div>
      <div><label class="label">Texto narrado</label><div class="notice" style="color:var(--text)">«${esc(s.text)}»</div>
        <div class="spacer"></div><label class="label">Prompt para Google Flow</label>
        <div class="copy-field"><textarea class="field" rows="8" readonly>${esc(s.prompt || '')}</textarea><button class="btn btn-sm" id="fs-copy">${icon('copy')} Copiar</button></div></div>
    </div>
    <div class="row wrap" style="gap:8px;margin-top:14px">
      <label class="btn">${icon('upload')} ${sceneHasImage(s) ? 'Reemplazar imagen' : 'Subir imagen'}<input type="file" id="fs-file" accept="image/png,image/jpeg,image/webp" hidden></label>
      ${sceneHasImage(s) ? `<button class="btn btn-ghost" id="fs-clear">${icon('x')} Quitar imagen</button>` : ''}
      <span class="row" style="gap:6px"><span class="small muted">Intercambiar con la escena</span><input class="field" id="fs-swap-n" type="number" min="1" max="${total}" style="width:84px" value="${n < total ? n + 1 : n - 1}"><button class="btn btn-sm" id="fs-swap">${icon('refresh')} Intercambiar</button></span>
    </div>
    <div class="actions"><button class="btn btn-ghost" id="fs-prev" ${n <= 1 ? 'disabled' : ''}>${icon('chevL')} Anterior</button><button class="btn btn-ghost" id="fs-next" ${n >= total ? 'disabled' : ''}>Siguiente ${icon('chevR')}</button><button class="btn btn-primary" id="fs-close">Cerrar</button></div>`, m => {
    const after = proj => { S.project = proj; S.genUpdate?.(S.project); openFlowScene(n); };
    $('#fs-close', m).onclick = closeModal;
    $('#fs-prev', m).onclick = () => openFlowScene(n - 1);
    $('#fs-next', m).onclick = () => openFlowScene(n + 1);
    $('#fs-copy', m).onclick = async () => { await copyText(s.prompt || ''); S.flowCopied = n; toast(`Prompt de la escena ${n} copiado`); };
    $('#fs-file', m).onchange = e => safe(async () => { await flowUpload(e.target.files, n); openFlowScene(n); });
    $('#fs-clear', m) && ($('#fs-clear', m).onclick = () => safe(async () => after(await api.post(`/api/projects/${p.id}/flow/clear`, { n }))));
    $('#fs-swap', m).onclick = () => safe(async () => after(await api.post(`/api/projects/${p.id}/flow/swap`, { a: n, b: Number($('#fs-swap-n', m).value) })));
  }, 'wide');
}

// ══════════════════════════════════════════════════════
// PANTALLA FINAL
// ══════════════════════════════════════════════════════
function viewDone() {
  const p = S.project;
  if (p.job?.status !== 'done' || !p.output) return go(`#/p/${p.id}/${p.job ? 'gen' : '3'}`);
  renderTopbar(4);
  const vertical = p.format === '9:16';
  app.innerHTML = `<div class="wrap-wide">
    <div class="ready">${icon('check')} ${t('Tu vídeo está listo')}</div>
    <div class="final">
      <div>
        <div class="player"><video id="video" controls preload="metadata" playsinline src="${p.output.url}" poster="${p.scenes[0]?.image || ''}" ${vertical ? 'style="max-height:72vh;margin:0 auto"' : ''}></video></div>
        <div class="card facts" style="margin-top:18px"><h3>${esc(p.title)}</h3>
          ${projectFacts(p, { scenes: p.scenes.length, duration: p.output.duration }).map(([k, v]) => `<div class="fact"><span class="k">${t(k)}</span><span class="v">${esc(v)}</span></div>`).join('')}
          <div class="fact"><span class="k">Tamaño</span><span class="v">${(p.output.size / 1048576).toFixed(1)} MB</span></div>
        </div>
        <div class="actions"><button class="btn btn-lg" id="another">${icon('plus')} ${t('Hacer otro vídeo')}</button><a class="btn btn-primary btn-lg" href="/api/projects/${p.id}/download" download>${icon('download')} ${t('Descargar MP4')}</a></div>
        <details class="panel" style="margin-top:22px"><summary>${t('Guion')} <span class="small muted">${words(p.script).toLocaleString('es')} ${t('palabras')}</span></summary><div class="script-view">${esc(p.script)}</div></details>
        <div class="panel" id="publish"></div>
      </div>
      <div class="card scenes-panel"><div class="panel-title">${t('Escenas')} — ${p.scenes.length}</div>
        <div class="list">${p.scenes.map(s => `<button class="tile done ${vertical ? '' : ''}" data-seek="${s.n}" title="${esc(s.text)}" style="${vertical ? 'aspect-ratio:9/16' : ''}"><img loading="lazy" src="${s.thumb}" alt=""><span class="num">${s.n}</span></button>`).join('')}</div></div>
    </div></div>`;
  const video = $('#video');
  $$('[data-seek]').forEach(b => b.onclick = () => { const s = p.scenes.find(x => x.n === Number(b.dataset.seek)); video.currentTime = s.start + 0.05; video.play().catch(() => {}); });
  let active = 0;
  video.ontimeupdate = () => {
    const s = p.scenes.find(x => video.currentTime >= x.start && video.currentTime < x.end);
    if (s && s.n !== active) {
      active = s.n;
      $$('[data-seek]').forEach(b => b.classList.toggle('active', Number(b.dataset.seek) === s.n));
      $(`[data-seek="${s.n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  };
  $('#another').onclick = () => go('#/nuevo');
  drawPublish();
}

function drawPublish() {
  const p = S.project, m = p.publish;
  const copyField = (label, val, rows) => `<label class="label">${label}</label><div class="copy-field">${rows ? `<textarea class="field" rows="${rows}" readonly>${esc(val)}</textarea>` : `<input class="field" readonly value="${esc(val)}" style="padding-right:90px">`}<button class="btn btn-sm" data-copy>${icon('copy')} Copiar</button></div><div class="spacer"></div>`;
  $('#publish').innerHTML = `<div class="panel-title">${t('Publicar tu vídeo')}</div>
    ${m ? copyField('Título', m.title) + copyField('Descripción', m.description, 7) + copyField('Etiquetas', (m.tags || []).join(', '))
      : `<p class="muted small" style="margin-top:0">Genera con IA el título, la descripción y las etiquetas para publicar el vídeo.</p><button class="btn" id="meta">${icon('sparkle')} Generar título, descripción y etiquetas</button><div class="spacer"></div>`}
    <div class="notice">La subida directa a YouTube no está conectada en esta instalación. Descarga el MP4 y súbelo desde <a class="link" href="https://studio.youtube.com" target="_blank" rel="noopener">YouTube Studio</a> con los textos de arriba.</div>`;
  $('#meta') && ($('#meta').onclick = () => safe(async () => {
    $('#meta').disabled = true; $('#meta').innerHTML = '<span class="spin"></span> Generando…';
    try { S.project.publish = await api.post(`/api/projects/${p.id}/publish-metadata`); drawPublish(); }
    catch { drawPublish(); }
  }));
  $$('[data-copy]').forEach(b => b.onclick = () => { const f = b.parentElement.querySelector('.field'); navigator.clipboard.writeText(f.value).then(() => toast('Copiado')); });
}

// ── Arranque ───────────────────────────────────────────
(async function init() {
  try {
    [S.config, S.catalog, S.styles] = await Promise.all([api.get('/api/config'), api.get('/api/catalog'), api.get('/api/styles')]);
    document.title = S.config.appName;
  } catch (e) { app.innerHTML = `<div class="wrap"><div class="status err">No se pudo conectar con el servidor: ${esc(e.message)}</div></div>`; return; }
  window.addEventListener('hashchange', render);
  render();
})();
