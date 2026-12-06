import { useRef, useState } from 'react';

export default function VoicePicker({ voices, value, speed = 1, onChange, onSpeed, disabled }) {
  const audio = useRef(null);
  const [playing, setPlaying] = useState(null);
  const [loading, setLoading] = useState(null);
  const play = (v, e) => {
    e.stopPropagation();
    if (playing === v.id) { audio.current?.pause(); setPlaying(null); return; }
    audio.current?.pause();
    const a = new Audio(`/api/voices/${v.id}/sample?speed=${speed}`);
    audio.current = a; setLoading(v.id);
    a.oncanplay = () => setLoading(null);
    a.onended = () => setPlaying(null);
    a.onerror = () => { setLoading(null); setPlaying(null); };
    a.play().then(() => setPlaying(v.id)).catch(() => setLoading(null));
  };
  return (
    <div className="voices">
      {voices.map(v => (
        <div key={v.id} role="button" tabIndex={0} className={`voice ${value === v.id ? 'on' : ''} ${disabled ? 'dis' : ''}`} onClick={() => !disabled && onChange(v.id)}>
          <button className="play" onClick={e => play(v, e)} aria-label={`Escuchar ${v.name}`}>{loading === v.id ? '…' : playing === v.id ? '■' : '▶'}</button>
          <div><b>{v.name}</b> <small className="muted">{v.gender}</small><small>{v.desc}</small></div>
        </div>
      ))}
      {onSpeed && <label className="speed">Velocidad <input type="range" min="0.8" max="1.3" step="0.05" value={speed} disabled={disabled} onChange={e => onSpeed(Number(e.target.value))} /> <b>{speed}×</b></label>}
    </div>
  );
}
