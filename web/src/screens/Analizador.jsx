import { useEffect, useState } from 'react';
import { api, fmtDate, fmtNum } from '../api.js';
import { go } from '../App.jsx';

export default function Analizador({ catalog }) {
  const [url, setUrl] = useState(sessionStorage.getItem('vf.analyze') || '');
  const [file, setFile] = useState(null);
  const [notes, setNotes] = useState('');
  const [current, setCurrent] = useState(null);
  const [list, setList] = useState([]);
  const [err, setErr] = useState('');
  const [opts, setOpts] = useState({ style_id: '', voice: 'ef_dora', duration: 60, format: '16:9' });
  const load = () => api.get('/api/analyses').then(r => setList(r.analyses));
  useEffect(() => { load(); sessionStorage.removeItem('vf.analyze'); }, []);
  useEffect(() => {
    if (!current || current.status !== 'running') return;
    const t = setInterval(async () => { const a = (await api.get(`/api/analyses/${current.id}`)).analysis; setCurrent(a); if (a.status !== 'running') { clearInterval(t); load(); } }, 1500);
    return () => clearInterval(t);
  }, [current?.id, current?.status]);
  useEffect(() => { const s = current?.result?.analysis?.suggested_style; if (s) setOpts(o => ({ ...o, style_id: o.style_id || s })); }, [current?.result]);

  const run = async fn => { setErr(''); try { const { id } = await fn(); setCurrent((await api.get(`/api/analyses/${id}`)).analysis); } catch (e) { setErr(e.message); } };
  const recreate = async () => { try { const r = await api.post(`/api/analyses/${current.id}/recreate`, opts); go(`proyecto/${r.project.id}`); } catch (e) { setErr(e.message); } };
  const a = current?.result?.analysis;

  return (
    <div>
      <header className="topbar"><h1>Analizador y recreador</h1></header>
      <div className="grid2">
        <div className="panel">
          <h3>Enlace de YouTube</h3>
          <div className="row"><input className="grow" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" />
            <button className="btn primary" onClick={() => run(() => api.post('/api/analyze/youtube', { url }))}>Analizar</button></div>
          <small className="muted">Usa metadatos públicos y, si existe, la transcripción pública. No se descarga ni se reutiliza el vídeo.</small>
        </div>
        <div className="panel">
          <h3>Subir un vídeo</h3>
          <input type="file" accept="video/*" onChange={e => setFile(e.target.files[0])} />
          <textarea rows={2} placeholder="Opcional: pega la transcripción o notas del vídeo" value={notes} onChange={e => setNotes(e.target.value)} />
          <button className="btn primary" disabled={!file} onClick={() => run(() => api.upload('/api/analyze/upload', file, { notes }))}>Analizar vídeo</button>
          <small className="muted">Mide de verdad con FFmpeg: duración, cortes de plano, ritmo, silencios y fotogramas clave.</small>
        </div>
      </div>
      {err && <div className="error">{err}</div>}

      {current && (
        <div className="panel analysis">
          {current.status === 'running' && <p><span className="spin" /> Analizando…</p>}
          {current.status === 'error' && <div className="error">{current.error}</div>}
          {current.status === 'done' && <>
            <p className="basis"><b>Base del análisis:</b> {current.result.basis}</p>
            {current.result.video && <p className="muted">{current.result.video.title} · {current.result.video.channelTitle} · {fmtNum(current.result.video.views)} vistas · {fmtDate(current.result.video.publishedAt)}</p>}
            {current.result.metrics && <div className="kpis">{Object.entries({ 'Duración (s)': current.result.metrics.duration, 'Cortes': current.result.metrics.cuts, 'Cortes/min': current.result.metrics.cutsPerMinute, 'Plano medio (s)': current.result.metrics.avgShotSeconds, 'Silencio': current.result.metrics.silenceRatio != null ? `${Math.round(current.result.metrics.silenceRatio * 100)}%` : '—' }).map(([k, v]) => <span key={k}><small>{k}</small>{v}</span>)}</div>}
            {current.result.frames && <div className="frames">{current.result.frames.map(f => <img key={f} src={f} alt="" />)}</div>}
            <dl>
              <dt>Tema</dt><dd>{a.topic}</dd>
              <dt>Gancho</dt><dd>{a.hook}</dd>
              <dt>Estructura</dt><dd><ol>{(a.structure || []).map((x, i) => <li key={i}>{x}</li>)}</ol></dd>
              <dt>Narración</dt><dd>{a.narration}</dd>
              <dt>Ritmo</dt><dd>{a.pacing}</dd>
              <dt>Estilo visual</dt><dd>{a.visual_style}</dd>
              <dt>Organización de escenas</dt><dd>{a.scene_organization}</dd>
              <dt>Por qué funciona</dt><dd><ul>{(a.success_factors || []).map((x, i) => <li key={i}>{x}</li>)}</ul></dd>
              <dt>Qué mejorar</dt><dd><ul>{(a.weaknesses || []).map((x, i) => <li key={i}>{x}</li>)}</ul></dd>
              <dt>Idea mejorada</dt><dd><b>{a.improved_idea}</b><br />{a.recreate_brief}</dd>
            </dl>
            <div className="recreate">
              <h3>Crear producción original</h3>
              <div className="row wrap">
                <select value={opts.style_id} onChange={e => setOpts({ ...opts, style_id: e.target.value })}>{catalog.styles.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                <select value={opts.voice} onChange={e => setOpts({ ...opts, voice: e.target.value })}>{catalog.voices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
                <select value={opts.duration} onChange={e => setOpts({ ...opts, duration: Number(e.target.value) })}>{catalog.durations.map(d => <option key={d} value={d}>{d < 60 ? `${d} s` : `${d / 60} min`}</option>)}</select>
                <select value={opts.format} onChange={e => setOpts({ ...opts, format: e.target.value })}>{catalog.formats.map(f => <option key={f}>{f}</option>)}</select>
                <button className="btn primary" onClick={recreate}>🎬 Crear vídeo nuevo</button>
              </div>
              <small className="muted">Guion, imágenes y voz nuevos y originales; no se reutiliza nada del vídeo de referencia.</small>
            </div>
          </>}
        </div>
      )}
      {list.length > 0 && <div className="panel"><h3>Análisis anteriores</h3>{list.map(x => (
        <button key={x.id} className="history" onClick={async () => setCurrent((await api.get(`/api/analyses/${x.id}`)).analysis)}>
          {x.kind === 'youtube' ? '▶' : '⬆'} {x.source} <small className="muted">{fmtDate(x.created_at)} · {x.status}</small></button>))}</div>}
    </div>
  );
}
