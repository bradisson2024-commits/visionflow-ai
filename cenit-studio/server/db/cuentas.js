// Recuperar el acceso con cuentas locales (sin Supabase Auth):
//   npm run cuentas                          → lista los correos registrados
//   npm run cuentas correo@x.com NuevaClave → cambia la contraseña de esa cuenta
import { sql, closeDb } from './index.js';
import { hash } from '../core/auth.js';

const [email, password] = process.argv.slice(2);
try {
  if (!email) {
    const rows = await sql`select email, is_admin, created_at from app_users order by created_at`;
    if (!rows.length) console.log('No hay cuentas: entra en la app y pulsa «Crear una».');
    else {
      console.log('\nCuentas registradas:');
      for (const r of rows) console.log(`  · ${r.email}${r.is_admin ? '  (administrador)' : ''}  — creada el ${new Date(r.created_at).toLocaleDateString('es')}`);
      console.log('\nPara poner una contraseña nueva:  npm run cuentas CORREO CONTRASEÑA_NUEVA\n');
    }
  } else {
    if (String(password || '').length < 8) throw new Error('La contraseña nueva debe tener al menos 8 caracteres.');
    const [u] = await sql`update app_users set password_hash = ${hash(password)} where email = ${email.trim().toLowerCase()} returning email`;
    if (!u) throw new Error(`No existe ninguna cuenta con el correo ${email}. Escribe «npm run cuentas» para ver la lista.`);
    console.log(`\nListo: la contraseña de ${u.email} se ha cambiado. Ya puedes iniciar sesión en la app.\n`);
  }
} catch (e) { console.error(`\n${e.message}\n`); process.exitCode = 1; }
await closeDb();
