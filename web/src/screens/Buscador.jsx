import { useState } from 'react';
import { api, fmtNum, fmtDate, fmtDur } from '../api.js';
import { go } from '../App.jsx';

const LANGS = [['es', 'Español'], ['en', 'Inglés'], ['pt', 'Portugués'], ['fr', 'Francés'], ['de', 'Alemán'], ['it', 'Italiano']];
const REGIONS = [['', 'Cualquiera'], ['ES', 'España'], ['MX', 'México'], ['AR', 'Argentina'], ['CO', 'Colombia'], ['CL', 'Chile'], ['PE', 'Perú'], ['US', 'EE. UU.'], ['BR', 'Brasil']];
const RANGES = [['7d', '7 días'], ['30d', '30 días'], ['90d', '90 días'], ['365d', '1 año'], ['all', 'Todo']];

export default function Buscador({ catalog }) {
  const [tab, setTab] = useState('canales');
  const [f, setF] = useState({ q: '', niche: '', lang: 'es', region: '', range: '90d', minSubs: 0, maxSubs: 200000, maxAgeDays: 365, minViews: 10000, maxSubsV: '', duration: '' });
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const q = () => (f.q || catalog.niches.find(n => n.id === f.niche)?.keywords.join(' | ') || '').trim();

  async function search(e) {
    e?.preventDefault(); setErr(''); setRes(null);
    if (!q()) return setErr('Elige un nicho o escribe palabras clave');
    setBusy(true);
    try {
      const p = new URLSearchParams(tab === 'canales'
        ? { q: q(), lang: f.lang, region: f.region, range: f.range, minSubs: f.minSubs, maxSubs: f.maxSubs, maxAgeDays: f.maxAgeDays || '' }
        : { q: q(), lang: f.lang, region: f.region, range: f.range, minViews: f.minViews, maxSubs: f.maxSubsV, duration: f.duration });
      setRes(await api.get(`/api/youtube/${tab === 'canales' ? 'channels' : 'videos'}?${p}`));
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  const create = topic => { localStorage.setItem('vf.create', JSON.stringify({ ...JSON.parse(localStorage.getItem('vf.create') || '{}'), topic })); go('crear'); };
  const analyze = url => { sessionStorage.setItem('vf.analyze', url); go('analizador'); };

  return (
    <div>
      <header className="topbar"><h1>Buscador de oportunidades</h1></header>
      <div className="tabs">
        <button className={tab === 'canales' ? 'on' : ''} onClick={() => { setTab('canales'); setRes(null); }}>Canales ganadores</button>
        <button className={tab === 'videos' ? 'on' : ''} onClick={() => { setTab('videos'); setRes(null); }}>Vídeos virales</button>
      </div>
      <form className="panel filters" onSubmit={search}>
        <label>Nicho <select value={f.niche} onChange={e => set('niche', e.target.value)}><option value="">—</option>{catalog.niches.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}</select></label>
        <label className="wide">Palabras clave <input value={f.q} onChange={e => set('q', e.target.value)} placeholder="Ej.: historia de Roma, estoicismo…" /></label>
        <label>Idioma <select value={f.lang} onChange={e => set('lang', e.target.value)}>{LANGS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
        <label>País <select value={f.region} onChange={e => set('region', e.target.value)}>{REGIONS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
        <label>Publicados en <select value={f.range} onChange={e => set('range', e.target.value)}>{RANGES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
        {tab === 'canales' ? <>
          <label>Suscriptores mín. <input type="number" value={f.minSubs} onChange={e => set('minSubs', e.target.value)} /></label>
          <label>Suscriptores máx. <input type="number" value={f.maxSubs} onChange={e => set('maxSubs', e.target.value)} /></label>
          <label>Antigüedad máx. (días) <input type="number" value={f.maxAgeDays} onChange={e => set('maxAgeDays', e.target.value)} /></label>
        </> : <>
          <label>Visualizaciones mín. <input type="number" value={f.minViews} onChange={e => set('minViews', e.target.value)} /></label>
          <label>Canal con máx. suscriptores <input type="number" value={f.maxSubsV} placeholder="sin límite" onChange={e => set('maxSubsV', e.target.value)} /></label>
          <label>Duración <select value={f.duration} onChange={e => set('duration', e.target.value)}><option value="">Cualquiera</option><option value="short">&lt; 4 min</option><option value="medium">4–20 min</option><option value="long">&gt; 20 min</option></select></label>
        </>}
        <button className="btn primary" disabled={busy}>{busy ? 'Buscando…' : '⌕ Buscar'}</button>
      </form>
      {err && <div className="error">{err}</div>}
      <p className="muted small">Datos públicos de YouTube Data API v3. La monetización no es pública: se muestra solo como estimación.</p>

      {res?.channels && (res.channels.length ? <div className="results">{res.channels.map(c => (
        <div key={c.id} className="result channel">
          <div className="rc-head">
            {c.thumbnail && <img src={c.thumbnail} alt="" className="avatar" />}
            <div className="grow"><a href={c.url} target="_blank" rel="noreferrer"><b>{c.title}</b></a>
              <small className="muted">{c.country || 'País n/d'} · creado {c.createdAt ? `${fmtDate(c.createdAt)} (${c.ageDays} días)` : 'n/d'}</small></div>
            <div className="score" title="Puntuación de oportunidad">{c.score}</div>
          </div>
          <div className="kpis">
            <span><small>Suscriptores</small>{c.subscribersHidden ? 'ocultos' : fmtNum(c.subscribers)}</span>
            <span><small>Vistas totales</small>{fmtNum(c.totalViews)}</span>
            <span><small>Vídeos</small>{c.videoCount}</span>
            <span><small>Vistas/suscriptor</small>{c.viewsPerSub ?? '—'}</span>
            <span><small>Vistas/día</small>{fmtNum(c.viewsPerDay)}</span>
          </div>
          {c.insights.length > 0 && <ul className="insights">{c.insights.map(t => <li key={t}>{t}</li>)}</ul>}
          <div className="monet"><b>Monetización (estimación, no confirmada):</b> {c.monetization.estimate}</div>
          <div className="top-videos">{c.topVideos.map(v => (
            <div key={v.id} className="mini-video">
              <a href={v.url} target="_blank" rel="noreferrer"><img src={v.thumbnail} alt="" /></a>
              <div><a href={v.url} target="_blank" rel="noreferrer">{v.title}</a><small className="muted">{fmtNum(v.views)} vistas · {fmtDate(v.publishedAt)} · {v.viewsToSubs != null ? `${v.viewsToSubs}× subs` : ''}</small>
                <div className="row"><button className="link" onClick={() => analyze(v.url)}>Analizar</button><button className="link" onClick={() => create(v.title)}>Crear vídeo original sobre esto</button></div></div>
            </div>))}</div>
        </div>))}</div> : <p className="muted">Sin resultados con esos filtros.</p>)}

      {res?.videos && (res.videos.length ? <div className="results grid">{res.videos.map(v => (
        <div key={v.id} className="result video">
          <a href={v.url} target="_blank" rel="noreferrer" className="vthumb"><img src={v.thumbnail} alt="" /><span>{fmtDur(v.duration)}</span></a>
          <a href={v.url} target="_blank" rel="noreferrer"><b>{v.title}</b></a>
          <small><a href={v.channelUrl} target="_blank" rel="noreferrer">{v.channelTitle}</a> · {v.channelSubs != null ? `${fmtNum(v.channelSubs)} subs` : 'subs ocultos'}</small>
          <small className="muted">{fmtNum(v.views)} vistas · {fmtNum(v.viewsPerDay)}/día · {fmtDate(v.publishedAt)}</small>
          {v.smallChannelViral && <span className="badge gold">Canal pequeño creciendo ({v.viewsToSubs}× subs)</span>}
          <div className="row"><button className="btn sm" onClick={() => analyze(v.url)}>Analizar</button><button className="btn sm" onClick={() => create(v.title)}>Crear original</button></div>
        </div>))}</div> : <p className="muted">Sin resultados con esos filtros.</p>)}
    </div>
  );
}
