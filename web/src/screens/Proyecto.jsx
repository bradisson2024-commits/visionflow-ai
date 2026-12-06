import { useEffect, useRef, useState } from 'react';
import { api, fmtTime, fmtDur } from '../api.js';
import { STATUS } from './Proyectos.jsx';
import VoicePicker from '../components/VoicePicker.jsx';
import SceneCard from '../components/SceneCard.jsx';
import Publicar from '../components/Publicar.jsx';

export default function Proyecto({ id, catalog }) {
  const [project, setProject] = useState(null);
  const [scenes, setScenes] = useState([]);
  const [logs, setLogs] = useState([]);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('escenas');
  const [clock, setClock] = useState(Date.now());
  const sceneMap = useRef(new Map());

  useEffect(() => {
    const es = new EventSource(`/api/projects/${id}/events`);
    es.onmessage = m => {
      const e = JSON.parse(m.data);
      if (e.type === 'full') { setProject(e.project); setScenes(e.scenes); }
      else if (e.type === 'project') setProject(e.project);
      else if (e.type === 'scenes') setScenes(e.scenes);
      else if (e.type === 'scene') setScenes(list => { const i = list.findIndex(s => s.id === e.scene.id); if (i < 0) return list; const c = list.slice(); c[i] = e.scene; return c; });
      else if (e.type === 'log') setLogs(l => [e.msg, ...l].slice(0, 6));
    };
    es.onerror = () => {};
    return () => es.close();
  }, [id]);
  const working = project && ['script', 'writing', 'generating', 'rendering'].includes(project.status);
  useEffect(() => { if (!working) return; const t = setInterval(() => setClock(Date.now()), 500); return () => clearInterval(t); }, [working]);

  if (!project) return <p className="muted">Cargando proyecto…</p>;
  const n = scenes.length;
  const imgs = scenes.filter(s => s.image_status === 'done').length;
  const auds = scenes.filter(s => s.audio_status === 'done').length;
  const segs = scenes.filter(s => s.segment).length;
  const T = project.timings || {};
  const elapsed = T.total_ms ?? (working ? clock - T.start : null);
  const totalSec = scenes.reduce((a, s) => a + (s.seconds || 0), 0);
  const style = catalog.styles.find(s => s.id === project.style_id);

  const act = async (fn) => { setErr(''); try { const r = await fn(); if (r?.scenes) { setScenes(r.scenes); setProject(r.project); } } catch (e) { setErr(e.message); } };
  const patch = body => act(() => api.patch(`/api/projects/${id}`, body));
  const move = (i, d) => { const ids = scenes.map(s => s.id); const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; act(() => api.post(`/api/projects/${id}/reorder`, { ids })); };
  const m = project.montage;

  return (
    <div className="project">
      <header className="topbar">
        <div>
          <input className="title-input" defaultValue={project.title} onBlur={e => e.target.value !== project.title && patch({ title: e.target.value })} aria-label="Título" />
          <small className="muted">{style?.name} · {project.format} · {catalog.voices.find(v => v.id === project.voice)?.name} · {n} escenas{totalSec ? ` · ${fmtDur(totalSec)}` : ''}</small>
        </div>
        <span className={`status s-${project.status}`}>{STATUS[project.status] || project.status}</span>
      </header>

      <div className="progress-panel">
        <Stage label="Guion" done={!!T.script_ms} active={project.status === 'script'} value={T.script_ms != null ? fmtTime(T.script_ms) : project.status === 'script' ? 'escribiendo…' : '—'} />
        <Stage label="Voz (Kokoro)" done={n > 0 && auds === n} active={n > 0 && auds < n} value={`${auds}/${n}`} sub={T.tts_ms != null ? fmtTime(T.tts_ms) : ''} pct={n ? auds / n : 0} />
        <Stage label="Imágenes" done={n > 0 && imgs === n} active={n > 0 && imgs < n} value={`${imgs}/${n}`} sub={T.images_ms != null ? fmtTime(T.images_ms) : ''} pct={n ? imgs / n : 0} />
        <Stage label="Montaje" done={n > 0 && segs === n && !!project.video} active={segs > 0 && !project.video} value={`${segs}/${n}`} sub={T.segments_ms != null ? fmtTime(T.segments_ms) : ''} pct={n ? segs / n : 0} />
        <Stage label="Total hasta MP4" done={!!T.total_ms} active={working} value={elapsed != null ? fmtTime(elapsed) : '—'} />
      </div>
      {project.error && <div className="error">{project.error} <button className="btn sm" onClick={() => act(() => api.post(`/api/projects/${id}/retry`))}>Reintentar</button></div>}
      {project.status === 'attention' && <div className="warn">Algunas escenas fallaron. <button className="btn sm" onClick={() => act(() => api.post(`/api/projects/${id}/retry`))}>Reintentar las fallidas</button></div>}
      {logs[0] && working && <div className="log">{logs[0]}</div>}
      {err && <div className="error">{err}</div>}

      {project.video && (
        <div className="player">
          <video key={project.video} src={project.video} controls playsInline preload="metadata" className={`f${project.format.replace(':', '')}`} />
          <div className="downloads">
            <a className="btn primary" href={`/api/projects/${id}/download/mp4`}>⬇ Descargar MP4</a>
            <a className="btn" href={`/api/projects/${id}/download/mp3`}>⬇ Voz MP3</a>
            <a className="btn" href={`/api/projects/${id}/download/wav`}>⬇ Voz WAV</a>
            <a className="btn" href={`/api/projects/${id}/download/srt`}>⬇ Subtítulos SRT</a>
            <a className="btn" href={`/api/projects/${id}/download/script`}>⬇ Guion</a>
          </div>
        </div>
      )}

      <div className="tabs">
        {[['escenas', 'Escenas'], ['voz', 'Voz'], ['montaje', 'Montaje'], ['estilo', 'Estilo y personaje'], ['publicar', 'Publicar']].map(([k, t]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>)}
      </div>

      {tab === 'voz' && (
        <div className="panel">
          <p className="muted small">Cambiar la voz o la velocidad regenera solo la narración; las imágenes se conservan.</p>
          <VoicePicker voices={catalog.voices} value={project.voice} speed={project.speed} onChange={v => patch({ voice: v })} onSpeed={s => patch({ speed: s })} />
        </div>
      )}
      {tab === 'montaje' && (
        <div className="panel form">
          <p className="muted small">Cambiar el montaje no regenera imágenes ni voz: solo se vuelven a montar las escenas afectadas.</p>
          <label>Subtítulos <select value={m.subtitles || 'none'} onChange={e => patch({ montage: { subtitles: e.target.value } })}><option value="bottom">Abajo</option><option value="center">Centrados (estilo Shorts)</option><option value="none">Sin subtítulos</option></select></label>
          <label>Transición <select value={m.transition} onChange={e => patch({ montage: { transition: e.target.value } })}><option value="crossfade">Fundido encadenado</option><option value="fade">Fundido a negro</option><option value="cut">Corte directo</option></select></label>
          <label>Movimiento de cámara <select value={m.motion} onChange={e => patch({ montage: { motion: e.target.value } })}><option value="auto">Automático (alterna)</option><option value="zoom-in">Acercar</option><option value="zoom-out">Alejar</option><option value="pan-right">Paneo a la derecha</option><option value="pan-left">Paneo a la izquierda</option><option value="none">Sin movimiento</option></select></label>
          <label>Música de fondo <select value={m.music} onChange={e => patch({ montage: { music: e.target.value } })}>{catalog.music.filter(x => x.id !== 'custom' || m.musicPath).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Subir mi música <input type="file" accept="audio/*" onChange={e => e.target.files[0] && act(() => api.upload(`/api/projects/${id}/music`, e.target.files[0]))} /></label>
          <label>Volumen de la música <input type="range" min="0" max="0.5" step="0.01" defaultValue={m.musicVolume} onMouseUp={e => patch({ montage: { musicVolume: Number(e.target.value) } })} onTouchEnd={e => patch({ montage: { musicVolume: Number(e.target.value) } })} /> {Math.round(m.musicVolume * 100)}%</label>
          <label>Calidad <select value={m.quality} onChange={e => patch({ montage: { quality: e.target.value } })}><option value="fast">Rápida (recomendada)</option><option value="high">Alta (más lenta)</option></select></label>
        </div>
      )}
      {tab === 'estilo' && (
        <div className="panel form">
          <label>Estilo visual <select value={project.style_id} onChange={e => confirm('Cambiar el estilo vuelve a generar todas las imágenes. ¿Continuar?') && patch({ style_id: e.target.value })}>{catalog.styles.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          {style?.character && <label>Ficha maestra del personaje (se aplica igual en todas las escenas)
            <textarea rows={4} defaultValue={project.character || ''} onBlur={e => e.target.value !== project.character && confirm('Cambiar el personaje regenera todas las imágenes. ¿Continuar?') && patch({ character: e.target.value })} /></label>}
          <p className="muted small">Semilla fija del proyecto: {project.seed}. Misma ficha + misma semilla = personaje coherente.</p>
          <button className="btn" onClick={() => confirm('Se reescribirá el guion completo y se regenerarán voz e imágenes. ¿Continuar?') && act(() => api.post(`/api/projects/${id}/script`))}>✎ Reescribir guion completo</button>
        </div>
      )}
      {tab === 'publicar' && <Publicar project={project} scenes={scenes} act={act} id={id} />}
      {tab === 'escenas' && (
        <div className="scenes">
          {project.status === 'script' && !n && <div className="writing">✍️ Escribiendo el guion… las imágenes y la voz empiezan en cuanto termine.</div>}
          {scenes.map((s, i) => (
            <SceneCard key={s.id} s={s} i={i} n={n} format={project.format} onMove={d => move(i, d)} act={act} projectId={id} />
          ))}
        </div>
      )}
    </div>
  );
}

function Stage({ label, value, sub, done, active, pct }) {
  return (
    <div className={`stage ${done ? 'done' : ''} ${active ? 'active' : ''}`}>
      <small>{label}</small><b>{value}</b>{sub && <small className="muted">{sub}</small>}
      {pct != null && <div className="bar"><i style={{ width: `${Math.round(pct * 100)}%` }} /></div>}
    </div>
  );
}
