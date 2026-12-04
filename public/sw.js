// Service worker mínimo: permite instalar 3 Clics como app.
// No guarda datos en caché: todo se pide siempre al servidor del PC.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body style="background:#0b0b0d;color:#fff;font-family:system-ui;padding:32px;text-align:center">' +
    '<h2>3 Clics no responde</h2><p>Enciende el portátil, abre 3 Clics (npm start) y conéctate al mismo Wi-Fi.</p>' +
    '<button onclick="location.reload()" style="padding:12px 20px;border-radius:10px;border:0;background:#ff5a4e;color:#fff;font-size:16px">Reintentar</button></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
