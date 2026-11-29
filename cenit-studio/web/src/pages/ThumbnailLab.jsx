// Thumbnail Lab: subo MI vídeo → Cénit lo analiza (fotogramas + narración) → informe → referencias de YouTube
// basadas en su tema → patrones → 3 miniaturas que cruzan ambas fuentes → elijo, edito y descargo a 1280×720.
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { api, useData, useLive, fileUrl, fmt, mmss, date, ago } from '../lib/api.js';
import { Action, ErrorBox, Loading, Empty, useToast } from '../components/ui.jsx';
import ThumbEditor from '../components/ThumbEditor.jsx';
import { VIDEO_ACCEPT, checkFile, localDuration, uploadVideo, pendingFiles, mb } from '../lib/upload.js';

const RUNNING = ['analizando', 'investigando', 'creando'];
const STATUS = { subiendo: ['Subiendo', 'run'], subido: ['Vídeo cargado · sin analizar', 'info'], analizando: ['Analizando el vídeo', 'run'], analizado: ['Vídeo analizado', 'ok'], investigando: ['Investigando YouTube', 'run'], investigado: ['Referencias listas', 'ok'], creando: ['Creando miniaturas', 'run'], listo: ['Miniaturas listas', 'ok'], error: ['Error', 'bad'] };
const Pill = ({ s }) => <span className={`pill ${STATUS[s]?.[1] || ''}`}>{STATUS[s]?.[0] || s}</span>;
const EMO = { miedo: '😨', curiosidad: '🧐', sorpresa: '😮', tristeza: '😢', indignación: '😠', esperanza: '🌅', misterio: '🕯', alegría: '😄', tensión: '⚡', asombro: '🤯', nostalgia: '📼', humor: '😂', inspiración: '✨' };
const MOMENT = { impacto: ['Impacto', 'warn'], tension: ['Tensión', 'bad'], sorpresa: ['Sorpresa', 'info'] };

function UploadButton({ limits, onFile, children = 'SUBIR MI VÍDEO PARA ANALIZAR', className = 'btn primary lg' }) {
  const ref = useRef();
  const toast = useToast();
  return (
    <>
      <input ref={ref} type="file" accept={VIDEO_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const bad = checkFile(f, limits); if (bad) return toast(bad, true); onFile(f); }} data-testid="video-input" />
      <button type="button" className={className} onClick={() => ref.current.click()}>⬆ {children}</button>
    </>
  );
}

const Limits = ({ l }) => <span className="dim">Formatos: {l.formats.map((f) => f.toUpperCase()).join(', ')} · Hasta {mb(l.maxBytes)} y {l.maxMinutes} min · Se analizan hasta {l.maxFrames} fotogramas repartidos y {l.maxAudioMinutes} min de narración.</span>;

// ------------------------------------------------------------------ lista
export function ThumbnailLabHome() {
  const { data: limits, error } = useData('/api/miniaturas/limites');
  const { data: labs } = useData('/api/miniaturas', { liveFilter: (e) => e.type === 'thumb' });
  const nav = useNavigate();
  const toast = useToast();
  const [notes, setNotes] = useState('');
  if (error) return <ErrorBox error={error} />;
  if (!limits) return <Loading />;
  const start = async (file) => {
    try {
      const l = await api('/api/miniaturas', { method: 'POST', body: { filename: file.name, size: file.size, mime: file.type, notes } });
      pendingFiles.set(l.id, file);
      nav(`/miniaturas/${l.id}`);
    } catch (e) { toast(e.message, true); }
  };
  return (
    <>
      <div className="page-head"><div><h1>Thumbnail Lab</h1><p className="sub">Sube tu vídeo: Cénit lo analiza, investiga miniaturas de YouTube sobre el mismo tema y combina ambas fuentes para crear tu miniatura.</p></div></div>
      <div className="card tl-drop">
        <div className="tl-flow">{['Subes tu vídeo', 'Cénit lo analiza', 'Informe', 'Referencias de YouTube', 'Patrones', '3 miniaturas', 'Editar y descargar 1280×720'].map((s, i) => <span key={s}><b>{i + 1}</b>{s}</span>)}</div>
        <label className="f" style={{ maxWidth: 640, width: '100%' }}>Contexto opcional (título provisional, de qué va, a quién se dirige). La IA sólo lo usa si coincide con lo que ve y oye en el vídeo.<textarea rows={2} style={{ minHeight: 60 }} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ej.: documental sobre un faro abandonado en Galicia" /></label>
        <UploadButton limits={limits} onFile={start} />
        <Limits l={limits} />
      </div>
      <div className="card"><h2>Mis vídeos analizados</h2>
        {!labs ? <Loading /> : !labs.length ? <Empty>Aún no has subido ningún vídeo.</Empty> : (
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
            {labs.map((l) => (
              <Link key={l.id} to={`/miniaturas/${l.id}`} className="vcard" style={{ color: 'var(--text)' }}>
                <div className="thumb">{l.final_key || l.poster ? <img src={fileUrl(l.final_key || l.poster)} alt="" loading="lazy" /> : 'Sin vídeo'}</div>
                <div className="body"><span className="t">{l.title}</span><span className="dim">{l.filename || '—'} · {mmss(l.duration)}</span><div className="meta"><Pill s={l.status} />{l.proposals > 0 && <span className="pill">{l.proposals} propuestas</span>}{l.final_key && <span className="pill ok">Miniatura descargada</span>}</div><span className="dim">{ago(l.updated_at)}</span></div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ laboratorio
function Progress({ lab, live, onCancel }) {
  const p = live?.progress ?? lab.job?.progress ?? 0;
  const msg = live?.message || lab.job?.message || 'En cola…';
  return (
    <div className="card tl-progress" role="status">
      <div className="row between"><b>{STATUS[lab.status]?.[0]}…</b><span className="dim">{Math.round(p * 100)}%</span></div>
      <div className="bar" style={{ margin: '8px 0' }}><i style={{ width: `${Math.max(3, Math.round(p * 100))}%` }} /></div>
      <div className="row between"><span className="muted">{msg}</span><Action className="btn danger sm" busyText="Cancelando…" run={onCancel}>Cancelar</Action></div>
      <span className="dim">Puedes salir de esta página: el trabajo sigue en el servidor. Si cancelas, tu vídeo y lo ya hecho se conservan.</span>
    </div>
  );
}

function VideoCard({ lab, limits, upload, onFile, onCancelUpload, reload, localUrl }) {
  const v = lab.video || {};
  const [playErr, setPlayErr] = useState(false);
  const busy = RUNNING.includes(lab.status);
  const interrupted = lab.status === 'subiendo' && !upload && v.filename;
  const src = localUrl || (v.duration ? fileUrl(v.key) : null);
  return (
    <section className="card">
      <div className="row between"><h2 style={{ margin: 0 }}>1 · Mi vídeo</h2><Pill s={upload ? 'subiendo' : lab.status} /></div>
      {!v.filename ? (
        <div className="col" style={{ alignItems: 'flex-start', marginTop: 12 }}><UploadButton limits={limits} onFile={onFile} /><Limits l={limits} /></div>
      ) : (
        <div className="tl-video">
          <div className="thumb" style={{ aspectRatio: v.width && v.height ? `${v.width}/${v.height}` : '16/9', maxHeight: 420, background: '#000' }}>
            {src && !playErr ? <video src={src} poster={v.poster ? fileUrl(v.poster) : undefined} controls playsInline preload="metadata" onError={() => setPlayErr(true)} style={{ objectFit: 'contain' }} />
              : v.poster ? <img src={fileUrl(v.poster)} alt="Fotograma de tu vídeo" style={{ objectFit: 'contain' }} /> : <span>Vista previa no disponible</span>}
          </div>
          <div className="col">
            <div className="kv"><span>Archivo</span><b style={{ wordBreak: 'break-all' }}>{v.filename}</b></div>
            <div className="kv"><span>Tamaño</span><b>{mb(v.size)}</b></div>
            <div className="kv"><span>Duración</span><b>{v.duration ? mmss(v.duration) : upload?.duration ? `${mmss(upload.duration)} (se confirmará al terminar)` : '—'}</b></div>
            {v.width && <div className="kv"><span>Resolución</span><b>{v.width}×{v.height}{v.height > v.width ? ' (vertical)' : ''}</b></div>}
            {v.duration && <div className="kv"><span>Audio</span><b>{v.hasAudio ? 'Sí: se transcribirá la narración' : 'Sin pista de audio'}</b></div>}
            {playErr && <span className="dim">Tu navegador no puede reproducir este códec ({v.vcodec}); el análisis no se ve afectado.</span>}
            {upload && (
              <div className="col" style={{ gap: 6 }}>
                <div className="bar"><i style={{ width: `${Math.round((upload.sent / upload.total) * 100)}%` }} /></div>
                <span className="muted">{upload.validating ? 'Comprobando el vídeo en el servidor…' : `Subiendo ${mb(upload.sent)} de ${mb(upload.total)} (${Math.round((upload.sent / upload.total) * 100)}%)${upload.speed ? ` · ${mb(upload.speed)}/s` : ''}${upload.eta ? ` · quedan ~${mmss(upload.eta)}` : ''}`}</span>
                {!upload.validating && <button type="button" className="btn danger sm" onClick={onCancelUpload} style={{ alignSelf: 'flex-start' }}>Cancelar subida</button>}
                <span className="dim">No cierres esta pestaña hasta que termine la subida. Si se corta la conexión, se reintenta sola.</span>
              </div>
            )}
            {interrupted && <div className="alert warn" style={{ margin: 0 }}>La subida se interrumpió ({mb(v.received || 0)} de {mb(v.size)}). Vuelve a seleccionar <b>{v.filename}</b> para continuar donde se quedó, o elige otro vídeo.</div>}
            {lab.status === 'error' && lab.error && !v.duration && <div className="alert bad" style={{ margin: 0 }}>{lab.error}</div>}
            <div className="row" style={{ marginTop: 6 }}>
              {v.duration && !busy && <Action className="btn primary" busyText="Iniciando…" run={async () => { if (lab.analysis && !confirm('Volver a analizar borrará el informe, las referencias y las propuestas actuales. ¿Continuar?')) return; await api(`/api/miniaturas/${lab.id}/analizar`, { method: 'POST' }); await reload(); return 'Análisis iniciado.'; }}>{lab.analysis ? '↻ Volver a analizar' : '▶ Iniciar análisis'}</Action>}
              {interrupted && <UploadButton limits={limits} onFile={onFile} className="btn primary" >Continuar subida</UploadButton>}
              {!upload && !busy && <UploadButton limits={limits} onFile={(f) => { if (v.duration && !confirm('Cambiar el vídeo borrará el análisis y las miniaturas de este. ¿Continuar?')) return; onFile(f, true); }} className="btn">Cambiar vídeo</UploadButton>}
              {!upload && !busy && v.filename && <Action className="btn danger" run={async () => { if (!confirm('¿Eliminar el vídeo cargado y todo su análisis?')) return; await api(`/api/miniaturas/${lab.id}/video`, { method: 'DELETE' }); await reload(); return 'Vídeo eliminado.'; }}>Eliminar vídeo</Action>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function FrameThumb({ f, small }) {
  if (!f) return null;
  return <figure className={`tl-frame ${small ? 'sm' : ''}`}><img src={fileUrl(f.key)} alt={`Fotograma ${f.i}`} loading="lazy" /><figcaption>#{f.i} · {mmss(f.t)}</figcaption></figure>;
}

function Report({ lab }) {
  const a = lab.analysis, c = lab.coverage, fr = (k) => lab.frames.find((f) => f.i === k);
  return (
    <section className="card">
      <h2>2 · Informe de mi vídeo</h2>
      <div className={`alert ${c.audio?.present && !c.audio.full ? 'warn' : 'info'}`}>
        <b>Qué se analizó:</b> {c.framesNote} {c.audioNote}{c.transcriptCut ? ' La transcripción era muy larga y se recortó para el análisis.' : ''}
      </div>
      <div className="tl-strip">{lab.frames.map((f) => <FrameThumb key={f.i} f={f} small />)}</div>
      <div className="tl-report">
        <div className="tl-box"><span>Tema del vídeo</span><p>{a.tema}</p></div>
        <div className="tl-box"><span>Idea principal</span><p>{a.idea_principal}</p></div>
        <div className="tl-box"><span>Emoción principal</span><p className="tl-emo">{EMO[a.emocion_principal] || '🎭'} {a.emocion_principal}{a.emociones_secundarias?.length ? <span className="dim"> · también {a.emociones_secundarias.join(', ')}</span> : null}</p></div>
        {a.historia && <div className="tl-box"><span>Historia</span><p>{a.historia}</p></div>}
        {a.problema && <div className="tl-box"><span>Problema que plantea</span><p>{a.problema}</p></div>}
        {a.promesa && <div className="tl-box"><span>Promesa al espectador</span><p>{a.promesa}</p></div>}
      </div>
      <h3 style={{ marginTop: 16 }}>Momentos visuales importantes</h3>
      {!a.momentos.length ? <p className="muted">No se identificaron momentos destacados con evidencia en el vídeo.</p> : (
        <div className="tl-moments">{a.momentos.map((m, i) => (
          <div key={i} className="tl-moment">
            {m.fotograma ? <FrameThumb f={fr(m.fotograma)} /> : <div className="tl-frame narr">🎙 {mmss(m.tiempo)}</div>}
            <div className="col" style={{ gap: 4 }}>
              <div className="row"><span className={`pill ${MOMENT[m.tipo]?.[1]}`}>{MOMENT[m.tipo]?.[0]}</span><span className="dim">{mmss(m.tiempo)} · {m.evidencia === 'narracion' ? 'según la narración' : m.evidencia === 'ambos' ? 'imagen y narración' : 'visual'}</span><span className="dim">{'★'.repeat(m.potencial)}{'☆'.repeat(5 - m.potencial)} para miniatura</span></div>
              <span>{m.descripcion}</span>
              {m.cita && <q className="dim">{m.cita}</q>}
            </div>
          </div>
        ))}</div>
      )}
      {a.elementos?.length > 0 && <><h3 style={{ marginTop: 14 }}>Personajes, objetos y escenas</h3><div className="meta">{a.elementos.map((e) => <span key={e.nombre} className="pill">{e.nombre} <span className="dim">({e.tipo}{e.fotogramas.length ? ` · #${e.fotogramas.join(', #')}` : ''})</span></span>)}</div></>}
      <div className="tl-report" style={{ marginTop: 14 }}>
        <div className="tl-box hi"><span>Mejor concepto para miniatura</span><p>{a.mejor_concepto.descripcion}</p>{a.mejor_concepto.por_que && <p className="dim">{a.mejor_concepto.por_que}</p>}<div className="row">{a.mejor_concepto.fotogramas.map((k) => <FrameThumb key={k} f={fr(k)} small />)}</div></div>
        <div className="tl-box"><span>Qué despierta curiosidad (sin revelarlo todo)</span><ul>{a.curiosidad.map((x) => <li key={x}>{x}</li>)}</ul></div>
        <div className="tl-box bad"><span>Qué NO debería mostrar la miniatura</span><ul>{[...a.no_mostrar, ...a.revelaciones_a_evitar].map((x) => <li key={x}>{x}</li>)}</ul></div>
        <div className="tl-box"><span>Texto recomendado</span>{a.texto_recomendado.usar ? <p className="tl-headline">{a.texto_recomendado.frase}</p> : <p>Mejor sin texto.</p>}{a.texto_recomendado.alternativas?.length > 0 && <p className="dim">Alternativas: {a.texto_recomendado.alternativas.join(' · ')}</p>}{a.texto_recomendado.por_que && <p className="dim">{a.texto_recomendado.por_que}</p>}</div>
      </div>
      {(a.limitaciones?.length > 0 || a.descartados?.length > 0) && <details style={{ marginTop: 10 }}><summary className="dim">Limitaciones y elementos descartados por no tener evidencia en el vídeo</summary><ul className="dim">{a.limitaciones.map((x) => <li key={x}>{x}</li>)}{a.descartados.map((x) => <li key={x}>Descartado (no aparece en el vídeo): {x}</li>)}</ul></details>}
    </section>
  );
}

function Research({ lab, reload }) {
  const R = lab.research, a = lab.analysis;
  const [queries, setQueries] = useState(R?.queries || a.busquedas_youtube);
  useEffect(() => { setQueries(R?.queries || a.busquedas_youtube); }, [lab.id, R?.fetchedAt, a.tema]);
  const busy = RUNNING.includes(lab.status);
  const byK = new Map((R?.references || []).map((x) => [x.k, x]));
  return (
    <section className="card">
      <h2>3 · Investigación de YouTube</h2>
      <p className="muted" style={{ marginTop: 0 }}>Búsquedas construidas con el tema real de tu vídeo («{a.tema}»). Puedes ajustarlas antes de buscar.</p>
      <div className="col" style={{ gap: 6 }}>
        {queries.map((q, i) => <div key={i} className="row"><input className="grow" value={q} onChange={(e) => setQueries(queries.map((x, k) => (k === i ? e.target.value : x)))} aria-label={`Búsqueda ${i + 1}`} />{queries.length > 1 && <button type="button" className="btn ghost sm" onClick={() => setQueries(queries.filter((_, k) => k !== i))}>✕</button>}</div>)}
        {queries.length < 3 && <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setQueries([...queries, ''])}>+ Añadir búsqueda</button>}
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <Action className="btn primary lg" disabled={busy || !queries.some((q) => q.trim())} busyText="Iniciando…" run={async () => { await api(`/api/miniaturas/${lab.id}/investigar`, { method: 'POST', body: { queries: queries.filter((q) => q.trim()) } }); await reload(); return 'Buscando referencias en YouTube…'; }}>🔎 {R ? 'Volver a buscar referencias' : 'BUSCAR REFERENCIAS EN YOUTUBE'}</Action>
        <span className="dim">Cada búsqueda gasta ≈ 100 unidades de cuota de YouTube.</span>
      </div>
      {R && (
        <>
          <div className="alert info" style={{ marginTop: 14 }}>{R.note} Se encontraron {R.candidates} vídeos; se muestran los {R.references.length} relacionados con mejor rendimiento{R.discarded.length ? ` (${R.discarded.length} descartados por no tratar tu tema)` : ''}. Formato: {R.format === 'shorts' ? 'Shorts, como tu vídeo' : 'vídeos horizontales, como el tuyo'} · {date(R.fetchedAt)}.</div>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))' }}>
            {R.references.map((x) => (
              <article key={x.id} className="vcard">
                <a className="thumb" href={x.url} target="_blank" rel="noreferrer" title="Abrir el vídeo original en YouTube"><img src={x.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" /><span className="badge">{x.score}</span></a>
                <div className="body">
                  <a className="t" href={x.url} target="_blank" rel="noreferrer" style={{ color: 'var(--text)' }}>{x.title}</a>
                  <span className="dim">{x.channel_title} · {fmt(x.subscribers)} subs · {ago(x.published_at)}</span>
                  <div className="meta"><span className="pill">👁 {fmt(x.views)}</span><span className="pill">{fmt(x.viewsPerDay)}/día</span>{x.viewsPerSub != null && <span className="pill">{x.viewsPerSub}× subs</span>}</div>
                  {x.style && <span className="dim"><b>Estilo:</b> {x.style} · <b>Emoción:</b> {x.emotion}</span>}
                  {x.composition && <span className="dim"><b>Composición:</b> {x.composition}</span>}
                  {x.attention?.length > 0 && <span className="dim"><b>Atrae:</b> {x.attention.join(', ')}</span>}
                  {x.text && <span className="dim"><b>Texto:</b> «{x.text}»</span>}
                  <a className="btn sm" href={x.url} target="_blank" rel="noreferrer" style={{ marginTop: 'auto', alignSelf: 'flex-start' }}>▶ Abrir en YouTube</a>
                </div>
              </article>
            ))}
          </div>
          <h3 style={{ marginTop: 18 }}>Patrones encontrados</h3>
          {!R.patterns.length ? <p className="muted">No hay patrones que se repitan en al menos 2 miniaturas relacionadas.</p> : (
            <div className="col" style={{ gap: 10 }}>{R.patterns.map((p) => (
              <div key={p.id} className="tl-pattern">
                <div className="col" style={{ gap: 3, flex: '1 1 260px' }}><div className="row"><span className="pill info">{p.id}</span><b>{p.name}</b><span className="dim">en {p.frequency} miniaturas</span></div><span>{p.description}</span>{p.why && <span className="dim">Por qué funciona: {p.why}</span>}</div>
                <div className="row">{p.refs.slice(0, 4).map((k) => byK.get(k) && <a key={k} href={byK.get(k).url} target="_blank" rel="noreferrer" className="tl-mini"><img src={byK.get(k).thumbnail} alt="" referrerPolicy="no-referrer" /></a>)}</div>
              </div>
            ))}</div>
          )}
          <div className="tl-report" style={{ marginTop: 14 }}>
            {[['Estilos que se repiten', R.styles], ['Emociones', R.emotions], ['Composiciones', R.compositions], ['Elementos que atraen la atención', R.attention], ['Cómo cuentan otros creadores este tema', R.approaches], ['Qué evitar', R.avoid]].filter(([, v]) => v?.length).map(([t, v]) => <div key={t} className="tl-box"><span>{t}</span><ul>{v.map((x) => <li key={x}>{x}</li>)}</ul></div>)}
          </div>
          {R.summary && <p className="muted">{R.summary}</p>}
        </>
      )}
    </section>
  );
}

function Proposals({ lab, reload, selected, onSelect }) {
  const [feedback, setFeedback] = useState('');
  const busy = RUNNING.includes(lab.status);
  const fr = (k) => lab.frames.find((f) => f.i === k);
  const create = async () => {
    if (lab.proposals.length && !confirm('Se crearán tres propuestas nuevas y se sustituirán las actuales. ¿Continuar?')) return;
    await api(`/api/miniaturas/${lab.id}/crear`, { method: 'POST', body: { feedback } });
    await reload();
    return 'Creando tres miniaturas a partir de tu vídeo y de YouTube…';
  };
  return (
    <section className="card">
      <h2>4 · Miniaturas basadas en mi vídeo + YouTube</h2>
      <p className="muted" style={{ marginTop: 0 }}>Se cruzan las dos fuentes: <b>A · tu vídeo</b> (lo que cuenta, sus escenas y su emoción) y <b>B · YouTube</b> (patrones de vídeos destacados de tu tema). Nunca se copia una miniatura: se crean conceptos originales basados en escenas reales de tu vídeo.</p>
      {lab.proposals.length > 0 && <label className="f">¿Qué cambiarías? (opcional, para volver a generar)<input value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="Ej.: menos oscuro, que se vea más la protagonista" /></label>}
      <div className="row" style={{ marginTop: 10 }}>
        <Action className="btn primary lg" disabled={busy || !lab.research} busyText="Iniciando…" run={create}>✨ {lab.proposals.length ? 'VOLVER A GENERAR LAS 3 MINIATURAS' : 'CREAR MINIATURAS BASADAS EN MI VÍDEO + YOUTUBE'}</Action>
        {!lab.research && <span className="dim">Busca antes las referencias de YouTube.</span>}
      </div>
      {lab.proposals.length > 0 && (
        <div className="tl-proposals">
          {lab.proposals.map((p) => (
            <article key={p.n} className={`tl-prop ${selected === p.n ? 'on' : ''}`}>
              <div className="thumb"><img src={fileUrl(p.image.key)} alt={`Propuesta ${p.n}`} />{p.text && <span className="tl-textchip">{p.text}</span>}<span className="badge">{p.n}</span></div>
              <div className="body">
                <span className="pill info" style={{ alignSelf: 'flex-start' }}>PROPUESTA {p.n} — {p.label.toUpperCase()}</span>
                <b className="t">{p.title}</b>
                <span>{p.concept}</span>
                <div className="tl-src"><span>De mi vídeo</span><div className="row" style={{ alignItems: 'flex-start' }}>{p.frameRefs.map((f) => <FrameThumb key={f.i} f={f} small />)}<span className="dim" style={{ flex: '1 1 140px' }}>{p.represents.description}{p.represents.quote && <><br /><q>{p.represents.quote}</q></>}</span></div></div>
                <div className="tl-src"><span>Inspiración de YouTube</span>{p.patternRefs.length ? p.patternRefs.map((x) => <span key={x.id} className="dim">{x.id} · {x.name} (en {x.frequency} miniaturas)</span>) : <span className="dim">Sin patrón concreto: prioriza tu contenido.</span>}</div>
                <span className="dim"><b>Por qué llama la atención:</b> {p.why}</span>
                <span className="dim"><b>Texto sugerido:</b> {p.text ? `«${p.text}»` : 'sin texto'}</span>
                <span className="dim"><b>Composición:</b> {p.composition}</span>
                <span className="dim"><b>Diferencias:</b> {p.differences}</span>
                <span className={`dim ${p.image.source !== 'ia' ? 'warnt' : ''}`}>🖼 {p.image.note}</span>
                <div className="row" style={{ marginTop: 'auto' }}>
                  <button type="button" className={`btn ${selected === p.n ? 'primary' : ''}`} onClick={() => onSelect(p.n)}>{selected === p.n ? '✓ Seleccionada' : 'Seleccionar y editar'}</button>
                  <Action className="btn sm" disabled={busy} busyText="Generando…" run={async () => { await api(`/api/miniaturas/${lab.id}/propuestas/${p.n}/imagen`, { method: 'POST', body: { mode: 'ia' } }); await reload(); return `Nueva imagen para la propuesta ${p.n}.`; }}>↻ Otra imagen</Action>
                  <select className="btn sm" value="" disabled={busy} onChange={async (e) => { const k = Number(e.target.value); if (!k) return; await api(`/api/miniaturas/${lab.id}/propuestas/${p.n}/imagen`, { method: 'POST', body: { mode: 'fotograma', frame: k } }); await reload(); }} aria-label="Usar un fotograma de mi vídeo">
                    <option value="">Usar fotograma…</option>{lab.frames.map((f) => <option key={f.i} value={f.i}>#{f.i} · {mmss(f.t)}</option>)}
                  </select>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export default function ThumbnailLab({ onCredits }) {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { data: lab, error, reload } = useData(`/api/miniaturas/${id}`, { liveFilter: (e) => e.type === 'thumb' && e.labId === id && (e.progress == null || ['hecho', 'error', 'cancelado'].includes(e.status)) });
  const [live, setLive] = useState(null);
  const [upload, setUpload] = useState(null);
  const [localUrl, setLocalUrl] = useState(null);
  const [selected, setSelected] = useState(null);
  const ctl = useRef(null);
  const editorRef = useRef();

  useLive((e) => {
    if (e.type !== 'thumb' || e.labId !== id) return;
    if (e.progress != null) setLive({ progress: e.progress, message: e.message });
    if (['hecho', 'error', 'cancelado'].includes(e.status)) { setLive(null); if (e.message) toast(e.message, e.status === 'error'); onCredits?.(); }
  }, [id]);
  useEffect(() => { if (lab) setSelected(lab.selected); }, [lab?.id, lab?.selected]);
  useEffect(() => () => { ctl.current?.abort(); }, []);
  useEffect(() => () => { if (localUrl) URL.revokeObjectURL(localUrl); }, [localUrl]);

  const doUpload = async (file, replace = false) => {
    let l = lab;
    try {
      const resume = !replace && l.status === 'subiendo' && l.video?.filename === file.name && l.video?.size === file.size;
      if (!resume && (replace || l.video?.filename)) l = await api(`/api/miniaturas/${id}/video`, { method: 'POST', body: { filename: file.name, size: file.size, mime: file.type } });
      setLocalUrl(URL.createObjectURL(file));
      const duration = await localDuration(file);
      ctl.current = new AbortController();
      setUpload({ sent: l.video?.received || 0, total: file.size, duration });
      await reload();
      await uploadVideo(id, file, { from: resume ? l.video.received || 0 : 0, chunk: lab.limits.chunkBytes, signal: ctl.current.signal, onProgress: (p) => setUpload((u) => ({ ...u, ...p })) });
      toast('Vídeo subido y comprobado. Pulsa «Iniciar análisis».');
    } catch (e) {
      if (e.name === 'AbortError') toast('Subida cancelada. Puedes volver a seleccionar el archivo para continuar.');
      else toast(e.message, true);
    } finally { setUpload(null); ctl.current = null; await reload(); }
  };
  useEffect(() => {
    if (!lab || !pendingFiles.has(id)) return;
    const f = pendingFiles.get(id); pendingFiles.delete(id);
    doUpload(f);
  }, [lab?.id]);

  if (error) return <ErrorBox error={error} />;
  if (!lab) return <Loading />;
  const busy = RUNNING.includes(lab.status);
  const cancel = async () => { await api(`/api/miniaturas/${id}/cancelar`, { method: 'POST' }); await reload(); return 'Cancelando: se detendrá al terminar el paso actual.'; };
  const choose = async (n) => { setSelected(n); await api(`/api/miniaturas/${id}`, { method: 'PATCH', body: { selected: n } }); await reload(); setTimeout(() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100); };
  const prop = lab.proposals.find((p) => p.n === selected);
  const steps = [['Vídeo', !!lab.video?.duration], ['Análisis', !!lab.analysis], ['YouTube', !!lab.research], ['Miniaturas', lab.proposals.length > 0], ['Descarga', !!lab.final]];

  return (
    <>
      <div className="page-head">
        <div className="grow"><Link to="/miniaturas" className="dim">← Thumbnail Lab</Link>
          <input key={lab.title} defaultValue={lab.title} aria-label="Nombre del vídeo" onBlur={async (e) => { const t = e.target.value.trim(); if (t && t !== lab.title) { await api(`/api/miniaturas/${id}`, { method: 'PATCH', body: { title: t } }); reload(); } }} style={{ display: 'block', fontSize: 24, fontWeight: 800, background: 'transparent', border: 'none', padding: 0, width: '100%' }} />
        </div>
        <Action className="btn danger sm" run={async () => { if (!confirm('¿Eliminar este vídeo, su análisis y sus miniaturas?')) return; ctl.current?.abort(); await api(`/api/miniaturas/${id}`, { method: 'DELETE' }); nav('/miniaturas'); }}>Eliminar</Action>
      </div>
      <div className="tl-steps">{steps.map(([s, done], i) => <span key={s} className={done ? 'done' : ''}><b>{done ? '✓' : i + 1}</b>{s}</span>)}</div>
      {busy && <Progress lab={lab} live={live} onCancel={cancel} />}
      {lab.error && lab.video?.duration && !busy && <div className="alert bad"><b>No se pudo completar:</b> {lab.error} Tu vídeo sigue cargado; puedes reintentarlo.</div>}
      <VideoCard lab={lab} limits={lab.limits} upload={upload} onFile={doUpload} onCancelUpload={() => ctl.current?.abort()} reload={reload} localUrl={localUrl} />
      {lab.analysis ? <Report lab={lab} /> : lab.video?.duration && !busy && <div className="card"><h2>2 · Informe de mi vídeo</h2><p className="muted">Pulsa «Iniciar análisis». Cénit extraerá fotogramas de todo el vídeo en orden y transcribirá la narración para entender de qué trata. Las miniaturas no se crean sin este análisis.</p></div>}
      {lab.analysis && <Research lab={lab} reload={reload} />}
      {lab.analysis && <Proposals lab={lab} reload={reload} selected={selected} onSelect={choose} />}
      {prop && (
        <section className="card" ref={editorRef}>
          <h2>5 · Editar y descargar — Propuesta {prop.n}: {prop.title}</h2>
          <ThumbEditor lab={lab} proposal={prop} onSaved={() => reload()} />
          {lab.final && <p className="dim" style={{ marginTop: 10 }}>Última miniatura guardada: {lab.final.width}×{lab.final.height}, {(lab.final.bytes / 1024).toFixed(0)} KB · <a href={`${fileUrl(lab.final.key, true)}&nombre=miniatura-1280x720.jpg`}>descargar de nuevo</a></p>}
        </section>
      )}
    </>
  );
}
