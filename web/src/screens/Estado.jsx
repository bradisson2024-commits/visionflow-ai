import { useEffect, useState } from 'react';
import { api } from '../api.js';

export default function Estado() {
  const [s, setS] = useState(null);
  useEffect(() => { const f = () => api.get('/api/status').then(setS); f(); const t = setInterval(f, 3000); return () => clearInterval(t); }, []);
  if (!s) return <p className="muted">Cargando…</p>;
  const cost = s.usage.reduce((a, u) => a + u.cost, 0);
  return (
    <div>
      <header className="topbar"><h1>Estado y costes</h1></header>
      <div className="status-grid">
        <div className="panel"><h3>Voz</h3><b>{s.tts.engine}</b><p className={s.tts.status === 'ready' ? 'ok' : 'bad'}>{s.tts.status === 'ready' ? `✓ Listo · ${s.tts.info.voices.length} voces · ${s.tts.info.workers} procesos × ${s.tts.info.threads} hilos` : s.tts.error || s.tts.status}</p><small className="muted">Coste: 0 € (se ejecuta en tu servidor)</small></div>
        <div className="panel"><h3>Imágenes</h3><b>{s.image.name}</b><p className={s.image.fast ? 'ok' : 'warn-t'}>{s.image.fast ? `✓ Rápido · ${s.image.concurrency} en paralelo` : '⚠ Modo gratuito lento'}</p><small className="muted">{s.image.cost}</small>
          {!s.image.fast && <p className="small">Para alcanzar ~17 s por lote añade en <code>.env</code> una de: <code>FAL_KEY</code> (fal.ai, de pago) o <code>CLOUDFLARE_ACCOUNT_ID</code> + <code>CLOUDFLARE_API_TOKEN</code> (cuota gratuita diaria) o <code>POLLINATIONS_KEY</code>.</p>}</div>
        <div className="panel"><h3>Guiones (IA de texto)</h3><b>{s.llm.provider}</b><small className="muted">{s.llm.cost}</small></div>
        <div className="panel"><h3>YouTube</h3><p className={s.youtube.configured ? 'ok' : 'warn-t'}>{s.youtube.configured ? '✓ Clave configurada' : '⚠ Falta YOUTUBE_API_KEY en .env'}</p><small className="muted">Gratis: 10.000 unidades/día (una búsqueda ≈ 100-300).</small></div>
        <div className="panel"><h3>Colas ahora</h3><p>Imágenes: {s.queue.images.active} activas / {s.queue.images.pending} en cola (máx. {s.queue.images.max})</p><p>Voz: {s.queue.tts.active} / {s.queue.tts.pending}</p><p>Montaje: {s.queue.render.active} / {s.queue.render.pending}</p></div>
        <div className="panel"><h3>Consumo acumulado</h3>
          <table><thead><tr><th>Tipo</th><th>Proveedor</th><th>Uso</th><th>Coste USD</th></tr></thead>
            <tbody>{s.usage.map(u => <tr key={u.kind + u.provider}><td>{u.kind}</td><td>{u.provider}</td><td>{u.count}</td><td>{u.cost.toFixed(4)}</td></tr>)}</tbody></table>
          <b>Total estimado: {cost.toFixed(4)} USD</b></div>
      </div>
    </div>
  );
}
