import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api.js';
import { go } from '../App.jsx';
export const STATUS = { script: 'Escribiendo guion', writing: 'Guion en curso · produciendo', generating: 'Generando', rendering: 'Montando', ready: 'Listo', attention: 'Revisar errores', error: 'Error', error_script: 'Error en guion' };

export default function Proyectos() {
  const [list, setList] = useState(null);
  const load = () => api.get('/api/projects').then(r => setList(r.projects));
  useEffect(() => { load(); }, []);
  const del = async (p, e) => { e.stopPropagation(); if (confirm(`¿Eliminar «${p.title}» y todos sus archivos?`)) { await api.del(`/api/projects/${p.id}`); load(); } };
  return (
    <div>
      <header className="topbar"><h1>Proyectos</h1><button className="btn primary" onClick={() => go('crear')}>+ Nuevo vídeo</button></header>
      {!list ? <p className="muted">Cargando…</p> : !list.length ? <p className="muted">Aún no tienes proyectos.</p> : (
        <div className="projects">
          {list.map(p => (
            <div key={p.id} className="project-card" onClick={() => go(`proyecto/${p.id}`)}>
              <div className={`thumb f${p.format.replace(':', '')}`}>{p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : <span>🎬</span>}</div>
              <div className="pc-body">
                <b>{p.title}</b>
                <small className="muted">{p.scenes} escenas · {p.format} · {fmtDate(p.updated_at)}</small>
                <span className={`status s-${p.status}`}>{STATUS[p.status] || p.status}</span>
              </div>
              <div className="pc-actions">
                <button className="btn sm">Abrir</button>
                {p.hasVideo && <a className="btn sm" href={`/api/projects/${p.id}/download/mp4`} onClick={e => e.stopPropagation()}>⬇ MP4</a>}
                <button className="btn sm danger" onClick={e => del(p, e)}>🗑</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
