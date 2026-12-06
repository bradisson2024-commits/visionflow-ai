import { useEffect, useState } from 'react';
import { api } from '../api.js';

function Copy({ text, label = 'Copiar' }) {
  const [ok, setOk] = useState(false);
  return <button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); } setOk(true); setTimeout(() => setOk(false), 1500); }}>{ok ? '✓ Copiado' : label}</button>;
}

export default function Publicar({ project, scenes, act, id }) {
  const seo = project.seo;
  const [busy, setBusy] = useState('');
  const [text, setText] = useState(seo?.thumbnail_texts?.[0] || '');
  const [color, setColor] = useState('yellow');
  const [sceneId, setSceneId] = useState(scenes.find(s => s.image_status === 'done')?.id || '');
  const [ai, setAi] = useState(false);
  useEffect(() => { if (!text && seo?.thumbnail_texts?.[0]) setText(seo.thumbnail_texts[0]); }, [seo]);
  const voiceReady = scenes.length > 0 && scenes.every(s => s.audio_status === 'done');
  const run = async (k, fn) => { setBusy(k); await act(fn); setBusy(''); };

  return (
    <div className="publish">
      <div className="panel">
        <div className="row wrap">
          <h3 className="grow">Título, descripción y etiquetas</h3>
          <button className="btn primary" disabled={!voiceReady || busy === 'seo'} onClick={() => run('seo', () => api.post(`/api/projects/${id}/seo`))}>
            {busy === 'seo' ? 'Generando…' : seo ? '↻ Regenerar SEO' : '✦ Generar SEO'}</button>
        </div>
        {!voiceReady && <p className="muted small">Disponible cuando la narración esté lista: los capítulos usan los tiempos reales de cada escena.</p>}
        {seo && <>
          <h4>Títulos</h4>
          <div className="titles">{seo.titles.map(t => (
            <div key={t} className="title-opt"><span className="grow">{t} <small className="muted">{t.length}/100</small></span>
              <Copy text={t} /><button className="btn sm" onClick={() => act(() => api.patch(`/api/projects/${id}`, { title: t }))}>Usar</button></div>))}</div>
          <h4>Descripción {seo.chapters.length > 0 && <small className="muted">con {seo.chapters.length} capítulos</small>}</h4>
          {seo.chapters.length === 0 && <p className="muted small">Sin capítulos: YouTube exige al menos 3 capítulos de 10 s o más y un vídeo de 30 s o más; este vídeo no da para ello.</p>}
          <textarea rows={10} readOnly value={seo.description} />
          <Copy text={seo.description} label="Copiar descripción" />
          <h4>Etiquetas</h4>
          <div className="chips">{seo.tags.map(t => <span key={t} className="chip">{t}</span>)}</div>
          <Copy text={seo.tags.join(', ')} label="Copiar etiquetas" />
        </>}
      </div>

      <div className="panel">
        <h3>Miniatura 1280×720</h3>
        <div className="thumb-form">
          <label>Texto <input value={text} maxLength={60} onChange={e => setText(e.target.value)} placeholder="EL SECRETO DE ROMA" /></label>
          {seo?.thumbnail_texts?.length > 0 && <div className="chips">{seo.thumbnail_texts.map(t => <button key={t} className={`chip ${text === t ? 'on' : ''}`} onClick={() => setText(t)}>{t}</button>)}</div>}
          <label>Color del texto <select value={color} onChange={e => setColor(e.target.value)}><option value="yellow">Amarillo</option><option value="white">Blanco</option><option value="red">Rojo</option><option value="green">Verde</option></select></label>
          <label className="check"><input type="checkbox" checked={ai} onChange={e => setAi(e.target.checked)} /> Imagen NUEVA generada con IA para la miniatura (si no, se usa la escena elegida al instante)</label>
          {!ai && <div className="scene-pick">{scenes.filter(s => s.image).map((s, i) => (
            <button key={s.id} className={`pick ${sceneId === s.id ? 'on' : ''}`} onClick={() => setSceneId(s.id)} title={`Escena ${s.idx + 1}`}><img src={s.image} alt="" /></button>))}</div>}
          <button className="btn primary" disabled={busy === 'thumb'} onClick={() => run('thumb', () => api.post(`/api/projects/${id}/thumbnail`, { text, color, sceneId, ai }))}>
            {busy === 'thumb' ? (ai ? 'Generando imagen…' : 'Creando…') : '🖼 Crear miniatura'}</button>
        </div>
        {project.thumbs?.length > 0 && <div className="thumbs">{project.thumbs.map((t, i) => (
          <div key={t} className="thumb-item"><img src={t} alt={`Miniatura ${i + 1}`} /><a className="btn sm" href={`/api/projects/${id}/download/thumb?i=${i}`}>⬇ Descargar</a></div>))}</div>}
      </div>
    </div>
  );
}
