// Editor de la miniatura elegida: lienzo 1280×720 con texto arrastrable, tipografía, contorno, caja, ajustes de imagen,
// encuadre y vista previa al tamaño real de YouTube. «Descargar» guarda la versión final verificada en el servidor.
import { useEffect, useRef, useState } from 'react';
import { api, fileUrl } from '../lib/api.js';
import { Action } from './ui.jsx';

const W = 1280, H = 720;
const FONTS = [['Impact, "Anton", "Arial Black", sans-serif', 'Impact'], ['"Arial Black", "Helvetica Neue", Arial, sans-serif', 'Arial Black'], ['"Bebas Neue", "Oswald", "Arial Narrow", sans-serif', 'Condensada'], ['Georgia, "Times New Roman", serif', 'Serif'], ['"Comic Sans MS", "Chalkboard SE", cursive', 'Informal']];
const SPOTS = { 'arriba-izq': [0.27, 0.17, 'left'], arriba: [0.5, 0.15, 'center'], 'arriba-der': [0.73, 0.17, 'right'], centro: [0.5, 0.5, 'center'], 'abajo-izq': [0.27, 0.83, 'left'], abajo: [0.5, 0.85, 'center'], 'abajo-der': [0.73, 0.83, 'right'] };
const PRESETS = {
  impacto: { color: '#ffffff', stroke: '#000000', strokeW: 14, box: false, shadow: true },
  amarillo: { color: '#ffe11a', stroke: '#000000', strokeW: 14, box: false, shadow: true },
  rojo: { color: '#ffffff', stroke: '#000000', strokeW: 0, box: true, boxColor: '#e11d2a', shadow: false },
  oscuro: { color: '#ffffff', stroke: '#000000', strokeW: 0, box: true, boxColor: '#000000cc', shadow: false },
};

export const defaultEdit = (text) => ({
  base: null, text: text || '', font: FONTS[0][0], size: 120, upper: true, color: '#ffffff', stroke: '#000000', strokeW: 14, box: false, boxColor: '#e11d2a', shadow: true,
  x: SPOTS['arriba-izq'][0], y: SPOTS['arriba-izq'][1], align: 'left', brightness: 105, contrast: 115, saturate: 120, zoom: 1, panX: 0.5, panY: 0.5, vignette: 30,
});

function loadImage(src) {
  return new Promise((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = () => reject(new Error('No se pudo cargar la imagen')); im.src = src; });
}

export function draw(ctx, img, e) {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  if (img) {
    // Encuadre «cubrir» + acercamiento y desplazamiento
    const s = Math.max(W / img.width, H / img.height) * e.zoom;
    const dw = img.width * s, dh = img.height * s;
    const dx = (W - dw) * e.panX, dy = (H - dh) * e.panY;
    ctx.filter = `brightness(${e.brightness}%) contrast(${e.contrast}%) saturate(${e.saturate}%)`;
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.filter = 'none';
  }
  if (e.vignette > 0) {
    const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, W * 0.7);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${e.vignette / 100})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  const text = (e.upper ? e.text.toUpperCase() : e.text).trim();
  if (!text) return null;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  ctx.font = `900 ${e.size}px ${e.font}`;
  ctx.textAlign = e.align; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const lh = e.size * 1.05;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const maxW = Math.max(...widths);
  const x = e.x * W, y0 = e.y * H - ((lines.length - 1) * lh) / 2;
  const left = e.align === 'left' ? x : e.align === 'right' ? x - maxW : x - maxW / 2;
  lines.forEach((l, i) => {
    const y = y0 + i * lh;
    if (e.box) {
      const w = widths[i], lx = e.align === 'left' ? x : e.align === 'right' ? x - w : x - w / 2;
      ctx.fillStyle = e.boxColor; ctx.fillRect(lx - e.size * 0.18, y - lh / 2, w + e.size * 0.36, lh);
    }
    if (e.shadow) { ctx.shadowColor = 'rgba(0,0,0,.65)'; ctx.shadowBlur = e.size * 0.18; ctx.shadowOffsetY = e.size * 0.05; }
    if (e.strokeW > 0) { ctx.strokeStyle = e.stroke; ctx.lineWidth = e.strokeW; ctx.strokeText(l, x, y); }
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = e.color; ctx.fillText(l, x, y);
  });
  return { left, top: y0 - lh / 2, width: maxW, height: lines.length * lh };
}

export default function ThumbEditor({ lab, proposal, onSaved }) {
  const canvas = useRef(), mini = useRef(), dragging = useRef(false);
  const initial = { ...defaultEdit(proposal.text ?? lab.analysis?.texto_recomendado?.frase ?? ''), base: proposal.image.key };
  const [e, setE] = useState(initial);
  const [img, setImg] = useState(null);
  const [err, setErr] = useState(null);
  const set = (k, num) => (ev) => setE((x) => ({ ...x, [k]: num ? Number(ev.target.value) : ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value }));

  useEffect(() => { setE({ ...defaultEdit(proposal.text ?? lab.analysis?.texto_recomendado?.frase ?? ''), base: proposal.image.key }); }, [proposal.n, proposal.image.key]);
  useEffect(() => { let alive = true; setErr(null); loadImage(fileUrl(e.base)).then((im) => alive && setImg(im)).catch((x) => alive && setErr(x.message)); return () => { alive = false; }; }, [e.base]);
  useEffect(() => {
    if (!canvas.current) return;
    draw(canvas.current.getContext('2d'), img, e);
    const m = mini.current?.getContext('2d');
    if (m) { m.imageSmoothingQuality = 'high'; m.clearRect(0, 0, 320, 180); m.drawImage(canvas.current, 0, 0, 320, 180); }
  }, [img, e]);

  const point = (ev) => { const r = canvas.current.getBoundingClientRect(); return [Math.max(0.02, Math.min(0.98, (ev.clientX - r.left) / r.width)), Math.max(0.05, Math.min(0.95, (ev.clientY - r.top) / r.height))]; };
  const down = (ev) => { if (!e.text.trim()) return; dragging.current = true; canvas.current.setPointerCapture(ev.pointerId); const [x, y] = point(ev); setE((s) => ({ ...s, x, y })); };
  const move = (ev) => { if (!dragging.current) return; const [x, y] = point(ev); setE((s) => ({ ...s, x, y })); };
  const up = () => { dragging.current = false; };

  const bases = [
    ...lab.proposals.map((p) => ({ key: p.image.key, label: `Propuesta ${p.n} · ${p.label}` })),
    ...lab.frames.map((f) => ({ key: f.key, label: `Fotograma ${f.i} de mi vídeo (${Math.floor(f.t / 60)}:${String(Math.floor(f.t % 60)).padStart(2, '0')})` })),
  ];

  const save = async () => {
    const blob = await new Promise((r) => canvas.current.toBlob(r, 'image/png'));
    const form = new FormData();
    form.append('edit', JSON.stringify(e)); // los campos van antes que el archivo
    form.append('file', blob, 'miniatura.png');
    const f = await api(`/api/miniaturas/${lab.id}/final`, { method: 'POST', form });
    const a = document.createElement('a');
    const name = `miniatura-${(lab.title || 'video').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-').slice(0, 40)}-1280x720.jpg`;
    a.href = `${fileUrl(f.key, true)}&nombre=${encodeURIComponent(name)}`; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    onSaved?.(f);
    return `Miniatura 1280×720 descargada (${(f.bytes / 1024).toFixed(0)} KB, dentro del límite de 2 MB de YouTube).`;
  };

  return (
    <div className="tl-editor">
      <div className="col" style={{ gap: 10, minWidth: 0 }}>
        <canvas ref={canvas} width={W} height={H} className="tl-canvas" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Lienzo de la miniatura (arrastra el texto para moverlo)" />
        {err && <div className="alert bad">{err}</div>}
        <span className="dim">Arrastra sobre la imagen para colocar el texto. Tamaño final: 1280 × 720 px.</span>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div className="tl-yt"><canvas ref={mini} width={320} height={180} /><span className="dur">{lab.video?.duration ? `${Math.floor(lab.video.duration / 60)}:${String(Math.floor(lab.video.duration % 60)).padStart(2, '0')}` : ''}</span></div>
          <div className="col" style={{ gap: 2, flex: '1 1 160px' }}><b style={{ lineHeight: 1.3 }}>{lab.title}</b><span className="dim">Así se verá en la lista de YouTube (tamaño reducido). Si el texto no se lee aquí, hazlo más grande o más corto.</span></div>
        </div>
      </div>
      <div className="col tl-controls">
        <label className="f">Imagen base<select value={e.base} onChange={set('base')}>{bases.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}</select></label>
        <label className="f">Texto (Intro = nueva línea; déjalo vacío si no necesita texto)<textarea rows={2} style={{ minHeight: 60 }} value={e.text} onChange={set('text')} /></label>
        <div className="chips">{Object.keys(PRESETS).map((k) => <button key={k} type="button" className="chip" onClick={() => setE((x) => ({ ...x, ...PRESETS[k] }))}>{k}</button>)}</div>
        <div className="grid-2">
          <label className="f">Tipografía<select value={e.font} onChange={set('font')}>{FONTS.map(([v, l]) => <option key={l} value={v}>{l}</option>)}</select></label>
          <label className="f">Posición<select value="" onChange={(ev) => { const s = SPOTS[ev.target.value]; if (s) setE((x) => ({ ...x, x: s[0], y: s[1], align: s[2] })); }}><option value="">Elegir…</option>{Object.keys(SPOTS).map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
          <label className="f">Tamaño {e.size}px<input type="range" min="40" max="260" value={e.size} onChange={set('size', true)} /></label>
          <label className="f">Contorno {e.strokeW}px<input type="range" min="0" max="30" value={e.strokeW} onChange={set('strokeW', true)} /></label>
          <label className="f">Color del texto<input type="color" value={e.color} onChange={set('color')} /></label>
          <label className="f">Color del contorno<input type="color" value={e.stroke} onChange={set('stroke')} /></label>
          <label className="f">Alineación<select value={e.align} onChange={set('align')}><option value="left">Izquierda</option><option value="center">Centro</option><option value="right">Derecha</option></select></label>
          <label className="f">Color de la caja<input type="color" value={e.boxColor.slice(0, 7)} onChange={set('boxColor')} /></label>
        </div>
        <div className="row"><label className="row dim"><input type="checkbox" checked={e.upper} onChange={set('upper')} />Mayúsculas</label><label className="row dim"><input type="checkbox" checked={e.box} onChange={set('box')} />Caja detrás</label><label className="row dim"><input type="checkbox" checked={e.shadow} onChange={set('shadow')} />Sombra</label></div>
        <h3 style={{ margin: '6px 0 0' }}>Imagen</h3>
        <div className="grid-2">
          <label className="f">Brillo {e.brightness}%<input type="range" min="50" max="160" value={e.brightness} onChange={set('brightness', true)} /></label>
          <label className="f">Contraste {e.contrast}%<input type="range" min="50" max="180" value={e.contrast} onChange={set('contrast', true)} /></label>
          <label className="f">Saturación {e.saturate}%<input type="range" min="0" max="200" value={e.saturate} onChange={set('saturate', true)} /></label>
          <label className="f">Viñeta {e.vignette}%<input type="range" min="0" max="80" value={e.vignette} onChange={set('vignette', true)} /></label>
          <label className="f">Acercar {e.zoom.toFixed(2)}×<input type="range" min="1" max="2.5" step="0.01" value={e.zoom} onChange={set('zoom', true)} /></label>
          <label className="f">Encuadre horizontal<input type="range" min="0" max="1" step="0.01" value={e.panX} onChange={set('panX', true)} /></label>
          <label className="f">Encuadre vertical<input type="range" min="0" max="1" step="0.01" value={e.panY} onChange={set('panY', true)} /></label>
        </div>
        <div className="row" style={{ marginTop: 6 }}>
          <Action className="btn primary lg" disabled={!img} busyText="Preparando 1280×720…" run={save}>⬇ Descargar miniatura 1280 × 720</Action>
          <button type="button" className="btn ghost" onClick={() => setE(initial)}>Restablecer</button>
        </div>
      </div>
    </div>
  );
}
