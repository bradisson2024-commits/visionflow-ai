import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { go } from '../App.jsx';
import VoicePicker from '../components/VoicePicker.jsx';

const DUR_LABEL = s => (s < 60 ? `${s} s` : `${s / 60} min`);
const LS = 'vf.create';

export default function Crear({ catalog }) {
  const saved = JSON.parse(localStorage.getItem(LS) || '{}');
  const [niche, setNiche] = useState(saved.niche || catalog.niches[0].id);
  const [topic, setTopic] = useState(saved.topic || '');
  const [format, setFormat] = useState(saved.format || '16:9');
  const [duration, setDuration] = useState(saved.duration || 60);
  const [channels, setChannels] = useState([]);
  const [channelId, setChannelId] = useState(saved.channelId || null);
  const [ideas, setIdeas] = useState([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [showCfg, setShowCfg] = useState(false);
  const styleRef = useRef(null);

  useEffect(() => { api.get('/api/channels').then(r => setChannels(r.channels)); }, []);
  useEffect(() => { localStorage.setItem(LS, JSON.stringify({ niche, topic, format, duration, channelId })); }, [niche, topic, format, duration, channelId]);

  const channel = channels.find(c => c.id === channelId) || null;
  const style = catalog.styles.find(s => s.id === channel?.style_id) || null;
  const nicheObj = catalog.niches.find(n => n.id === niche);

  const upsertChannel = (c) => setChannels(cs => (cs.some(x => x.id === c.id) ? cs.map(x => (x.id === c.id ? c : x)) : [c, ...cs]));

  // Seleccionar estilo: resalta al instante, crea o actualiza el canal y lo guarda (sin recargar)
  async function pickStyle(s) {
    setErr('');
    if (channel) {
      upsertChannel({ ...channel, style_id: s.id, style: s.name });
      try { upsertChannel((await api.patch(`/api/channels/${channel.id}`, { style_id: s.id, niche })).channel); } catch (e) { setErr(e.message); }
    } else {
      const tmpId = 'tmp';
      setChannels(cs => [{ id: tmpId, name: `Canal ${s.name}`, style_id: s.id, style: s.name, voice: 'ef_dora', speed: 1, scene_seconds: 6, format }, ...cs]);
      setChannelId(tmpId);
      try {
        const c = (await api.post('/api/channels', { style_id: s.id, name: `Canal ${nicheObj?.name || s.name}`, niche, format })).channel;
        setChannels(cs => [c, ...cs.filter(x => x.id !== tmpId)]); setChannelId(c.id);
      } catch (e) { setErr(e.message); setChannels(cs => cs.filter(x => x.id !== tmpId)); setChannelId(null); }
    }
  }
  async function patchChannel(p) {
    if (!channel || channel.id === 'tmp') return;
    upsertChannel({ ...channel, ...p });
    try { upsertChannel((await api.patch(`/api/channels/${channel.id}`, p)).channel); } catch (e) { setErr(e.message); }
  }
  async function deleteChannel() {
    if (!channel || !confirm(`¿Eliminar el canal «${channel.name}»? Los proyectos ya creados se conservan.`)) return;
    await api.del(`/api/channels/${channel.id}`);
    setChannels(cs => cs.filter(c => c.id !== channel.id)); setChannelId(null);
  }
  async function suggest() {
    setBusy('ideas'); setErr('');
    try { setIdeas((await api.post('/api/topics', { niche: nicheObj?.name })).topics); } catch (e) { setErr(e.message); }
    setBusy('');
  }
  async function create() {
    setErr('');
    if (!topic.trim()) return setErr('Escribe el tema del vídeo');
    if (!channel || channel.id === 'tmp') { styleRef.current?.scrollIntoView({ behavior: 'smooth' }); return setErr('Elige un estilo visual'); }
    setBusy('create');
    try {
      const r = await api.post('/api/projects', {
        topic, niche: nicheObj?.name, style_id: channel.style_id, format, duration, scene_seconds: channel.scene_seconds,
        voice: channel.voice, speed: channel.speed, channel_id: channel.id,
      });
      go(`proyecto/${r.project.id}`);
    } catch (e) { setErr(e.message); setBusy(''); }
  }

  return (
    <div className="create">
      <header className="topbar">
        <h1>Crear vídeo</h1>
        <select className="style-select" value={channel?.id || ''} onChange={e => setChannelId(e.target.value || null)} aria-label="Canal y estilo">
          <option value="">{style ? style.name : 'Elige un estilo…'}</option>
          {channels.map(c => <option key={c.id} value={c.id}>{c.name} · {c.style}</option>)}
        </select>
      </header>

      <section>
        <h2><i>1</i> Nicho</h2>
        <div className="chips">{catalog.niches.map(n => <button key={n.id} className={`chip ${niche === n.id ? 'on' : ''}`} onClick={() => setNiche(n.id)}>{n.name}</button>)}</div>
      </section>

      <section>
        <h2><i>2</i> Tema del vídeo</h2>
        <div className="row">
          <input className="grow" value={topic} onChange={e => setTopic(e.target.value)} placeholder="Ej.: Cómo se construyeron las pirámides de Egipto" />
          <button className="btn" onClick={suggest} disabled={busy === 'ideas'}>{busy === 'ideas' ? 'Pensando…' : '💡 Ideas'}</button>
        </div>
        {ideas.length > 0 && <div className="chips ideas">{ideas.map(t => <button key={t} className="chip" onClick={() => setTopic(t)}>{t}</button>)}</div>}
      </section>

      <section ref={styleRef}>
        <h2><i>3</i> Estilo visual</h2>
        <div className="styles">
          {catalog.styles.map(s => (
            <button key={s.id} className={`style-card ${channel?.style_id === s.id ? 'on' : ''}`} onClick={() => pickStyle(s)} aria-pressed={channel?.style_id === s.id}>
              <div className="thumb"><img src={s.image} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden'; }} /></div>
              <span className={`badge ${s.character ? 'gold' : ''}`}>{s.character ? 'Con personaje' : 'Sin personaje'}</span>
              {channel?.style_id === s.id && <span className="check">✓</span>}
              <b>{s.name}</b>
              <small>{s.desc}</small>
            </button>
          ))}
        </div>
      </section>

      <section className="grid2">
        <div>
          <h2><i>4</i> Formato</h2>
          <div className="chips">{[['16:9', 'Horizontal 16:9'], ['9:16', 'Vertical 9:16 (Shorts)'], ['1:1', 'Cuadrado 1:1']].map(([f, t]) =>
            <button key={f} className={`chip ${format === f ? 'on' : ''}`} onClick={() => { setFormat(f); patchChannel({ format: f }); }}>{t}</button>)}</div>
        </div>
        <div>
          <h2><i>5</i> Duración</h2>
          <div className="chips">{catalog.durations.map(d => <button key={d} className={`chip ${duration === d ? 'on' : ''}`} onClick={() => setDuration(d)}>{DUR_LABEL(d)}</button>)}</div>
          {channel && <small className="muted">≈ {Math.max(3, Math.round(duration / channel.scene_seconds))} escenas de {channel.scene_seconds} s</small>}
        </div>
      </section>

      <section>
        <h2><i>6</i> Voz narradora <small className="muted">Kokoro · gratis, en tu servidor</small></h2>
        <VoicePicker voices={catalog.voices} value={channel?.voice || 'ef_dora'} speed={channel?.speed || 1}
          onChange={v => patchChannel({ voice: v })} onSpeed={s => patchChannel({ speed: s })} disabled={!channel || channel.id === 'tmp'} />
        {!channel && <small className="muted">Elige un estilo para crear tu canal y guardar la voz.</small>}
      </section>

      {err && <div className="error">{err}</div>}
      <div className="cta">
        <button className="btn primary xl" onClick={create} disabled={busy === 'create'}>{busy === 'create' ? 'Creando…' : '🎬 Crear vídeo automáticamente'}</button>
        <small className="muted">Guion → voz e imágenes en paralelo → montaje MP4. Sin pasos manuales.</small>
      </div>

      {channel && (
        <div className="channel-panel">
          <div className="cp-main">
            <input className="cp-name" value={channel.name} onChange={e => upsertChannel({ ...channel, name: e.target.value })} onBlur={e => patchChannel({ name: e.target.value })} aria-label="Nombre del canal" />
            <span className="cp-item"><small>Estilo</small>{style?.name}</span>
            <span className="cp-item"><small>Voz</small>{catalog.voices.find(v => v.id === channel.voice)?.name} · {channel.speed}×</span>
            <span className="cp-item"><small>Duración por escena</small>
              <select value={channel.scene_seconds} onChange={e => patchChannel({ scene_seconds: Number(e.target.value) })}>{catalog.sceneSeconds.map(s => <option key={s} value={s}>{s} s</option>)}</select>
            </span>
          </div>
          <div className="cp-actions">
            <button className="btn sm" onClick={() => setShowCfg(!showCfg)}>⚙ Configurar</button>
            <button className="btn sm danger" onClick={deleteChannel}>🗑 Eliminar</button>
          </div>
          {showCfg && (
            <div className="cp-cfg">
              <label>Formato por defecto <select value={channel.format} onChange={e => { setFormat(e.target.value); patchChannel({ format: e.target.value }); }}>{catalog.formats.map(f => <option key={f}>{f}</option>)}</select></label>
              <label>Velocidad de voz <input type="range" min="0.8" max="1.3" step="0.05" value={channel.speed} onChange={e => patchChannel({ speed: Number(e.target.value) })} /> {channel.speed}×</label>
              {style?.character && <p className="muted small">Personaje fijo de este estilo: {style.defaultCharacter}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
