import { useState } from 'react';
import { api } from '../api.js';
export default function Login({ onLogin }) {
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ email: '', password: '', name: '' });
  const [err, setErr] = useState('');
  const submit = async e => {
    e.preventDefault(); setErr('');
    try { onLogin((await api.post(`/api/auth/${mode === 'login' ? 'login' : 'register'}`, f)).user); } catch (x) { setErr(x.message); }
  };
  return (
    <div className="login">
      <form onSubmit={submit} className="card">
        <div className="brand big"><img src="/favicon.svg" alt="" /> VisionFlow <b>AI</b></div>
        <p className="muted">Crea vídeos narrados con IA en minutos y encuentra nichos virales.</p>
        {mode === 'register' && <input placeholder="Nombre" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />}
        <input type="email" placeholder="Correo" required value={f.email} onChange={e => setF({ ...f, email: e.target.value })} />
        <input type="password" placeholder="Contraseña (mín. 6)" required value={f.password} onChange={e => setF({ ...f, password: e.target.value })} />
        {err && <div className="error">{err}</div>}
        <button className="btn primary">{mode === 'login' ? 'Entrar' : 'Crear cuenta'}</button>
        <button type="button" className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? '¿No tienes cuenta? Regístrate' : 'Ya tengo cuenta'}
        </button>
      </form>
    </div>
  );
}
