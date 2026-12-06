import { useEffect, useState } from 'react';
import { api } from './api.js';
import Login from './screens/Login.jsx';
import Crear from './screens/Crear.jsx';
import Proyecto from './screens/Proyecto.jsx';
import Proyectos from './screens/Proyectos.jsx';
import Buscador from './screens/Buscador.jsx';
import Analizador from './screens/Analizador.jsx';
import Estado from './screens/Estado.jsx';

const NAV = [
  ['crear', '✦', 'Crear vídeo'], ['proyectos', '▤', 'Proyectos'], ['buscador', '⌕', 'Buscador'],
  ['analizador', '◎', 'Analizador'], ['estado', '⚙', 'Estado'],
];
const parse = () => { const [, a = 'crear', b] = location.hash.split('/'); return { page: a || 'crear', id: b }; };
export const go = h => { location.hash = '/' + h; };

export default function App() {
  const [user, setUser] = useState(undefined);
  const [route, setRoute] = useState(parse());
  const [catalog, setCatalog] = useState(null);
  useEffect(() => { api.get('/api/me').then(r => setUser(r.user)).catch(() => setUser(null)); api.get('/api/catalog').then(setCatalog); }, []);
  useEffect(() => { const f = () => { setRoute(parse()); window.scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  if (user === undefined || !catalog) return <div className="boot">Cargando…</div>;
  if (!user) return <Login onLogin={setUser} />;
  const P = { catalog, user };
  const active = route.page === 'proyecto' ? 'proyectos' : route.page;
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><img src="/favicon.svg" alt="" /> VisionFlow <b>AI</b></div>
        <nav>{NAV.map(([k, i, t]) => <a key={k} href={`#/${k}`} className={active === k ? 'on' : ''}><span>{i}</span>{t}</a>)}</nav>
        <div className="me">{user.name}<button className="link" onClick={() => api.post('/api/auth/logout').then(() => setUser(null))}>Salir</button></div>
      </aside>
      <main className="main">
        {route.page === 'crear' && <Crear {...P} />}
        {route.page === 'proyecto' && <Proyecto key={route.id} id={route.id} {...P} />}
        {route.page === 'proyectos' && <Proyectos {...P} />}
        {route.page === 'buscador' && <Buscador {...P} />}
        {route.page === 'analizador' && <Analizador {...P} />}
        {route.page === 'estado' && <Estado {...P} />}
      </main>
      <nav className="tabbar">{NAV.map(([k, i, t]) => <a key={k} href={`#/${k}`} className={active === k ? 'on' : ''}><span>{i}</span>{t.split(' ')[0]}</a>)}</nav>
    </div>
  );
}
