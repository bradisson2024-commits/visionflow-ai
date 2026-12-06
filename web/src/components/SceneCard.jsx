import { useEffect, useRef, useState } from 'react';
import { api, fmtTime } from '../api.js';

const PART = { gancho: 'Gancho', introduccion: 'Introducción', desarrollo: 'Desarrollo', cierre: 'Cierre' };

/** Tarjeta de escena del editor: guardado automático con espera de 900 ms tras dejar de escribir. */
export default function SceneCard({ s, i, n, format, onMove, act, projectId }) {
  const [text, setText] = useState(s.narration);
  const [prompt, setPrompt] = useState(s.prompt);
  const [showPrompt, setShowPrompt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newText, setNewText] = useState('');
  const timer = useRef(null);
  const file = useRef(null);

  useEffect(() => { if (!timer.current) setText(s.narration); }, [s.narration]);
  useEffect(() => { setPrompt(s.prompt); }, [s.prompt]);

  const autosave = (field, value) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      timer.current = null; setSaving(true);
      await act(() => api.patch(`/api/scenes/${s.id}`, { [field]: value }));
      setSaving(false);
    }, 900);
  };

  const imgState = s.image_status;
  return (
    <article className="scene">
      <div className={`scene-img f${format.replace(':', '')}`}>
        {s.image && <img src={s.image} alt={s.visual || `Escena ${i + 1}`} loading="lazy" />}
        {imgState !== 'done' && (
          <div className={`img-state ${imgState}`}>
            {imgState === 'error' ? <>⚠ {s.image_error}<button className="btn sm" onClick={() => act(() => api.post(`/api/scenes/${s.id}/retry`))}>Reintentar</button></>
              : imgState === 'waiting' ? <><span className="spin" />{s.image_error}</>
                : imgState === 'running' ? <><span className="spin" />Generando imagen…</> : 'En cola'}
          </div>
        )}
        <span className="num">{i + 1}</span>
        {s.image_ms > 0 && <span className="ms">{fmtTime(s.image_ms)}</span>}
      </div>
      <div className="scene-body">
        <div className="scene-head">
          <span className="badge">{PART[s.part] || s.part}</span>
          <span className="muted small">{s.seconds ? `${s.seconds.toFixed(1)} s` : ''} {saving ? '· guardando…' : ''}</span>
          <span className="grow" />
          <button className="icon" title="Subir" disabled={i === 0} onClick={() => onMove(-1)}>↑</button>
          <button className="icon" title="Bajar" disabled={i === n - 1} onClick={() => onMove(1)}>↓</button>
          <button className="icon danger" title="Eliminar escena" onClick={() => confirm('¿Eliminar esta escena?') && act(() => api.del(`/api/scenes/${s.id}`))}>🗑</button>
        </div>
        <textarea className="narration" rows={3} value={text} onChange={e => { setText(e.target.value); autosave('narration', e.target.value); }} aria-label={`Narración escena ${i + 1}`} />
        <div className="audio-row">
          {s.audio ? <audio src={s.audio} controls preload="none" /> : <span className="muted small">{s.audio_status === 'error' ? `⚠ ${s.audio_error}` : s.audio_status === 'running' ? 'Generando voz…' : 'Voz en cola'}</span>}
          <label className="small">Mín. <input type="number" min="0" max="60" step="0.5" defaultValue={s.min_seconds || ''} placeholder="auto" onBlur={e => act(() => api.patch(`/api/scenes/${s.id}`, { min_seconds: Number(e.target.value) || null }))} /> s</label>
        </div>
        <div className="scene-actions">
          <button className="btn sm" onClick={() => act(() => api.post(`/api/scenes/${s.id}/regenerate`))}>↻ Regenerar imagen</button>
          <button className="btn sm" onClick={() => act(() => api.post(`/api/scenes/${s.id}/reprompt`))} title="Crea un prompt nuevo a partir de la narración actual">⟲ Imagen según narración</button>
          <button className="btn sm" onClick={() => file.current.click()}>⬆ Cambiar imagen</button>
          <input ref={file} type="file" accept="image/*" hidden onChange={e => e.target.files[0] && act(() => api.upload(`/api/scenes/${s.id}/image`, e.target.files[0]))} />
          <button className="btn sm" onClick={() => setShowPrompt(!showPrompt)}>{showPrompt ? 'Ocultar prompt' : 'Ver prompt'}</button>
        </div>
        {showPrompt && <textarea className="prompt" rows={3} value={prompt} onChange={e => { setPrompt(e.target.value); autosave('prompt', e.target.value); }} />}
        {s.visual && <small className="muted">{s.visual}</small>}
        <div className="add-scene">
          {adding ? (
            <div className="row">
              <input className="grow" autoFocus value={newText} onChange={e => setNewText(e.target.value)} placeholder="Narración de la nueva escena…" />
              <button className="btn sm primary" onClick={async () => { if (!newText.trim()) return; await act(() => api.post(`/api/projects/${projectId}/scenes`, { after: i, narration: newText })); setAdding(false); setNewText(''); }}>Añadir</button>
              <button className="btn sm" onClick={() => setAdding(false)}>Cancelar</button>
            </div>
          ) : <button className="link" onClick={() => setAdding(true)}>+ Añadir escena después</button>}
        </div>
      </div>
    </article>
  );
}
