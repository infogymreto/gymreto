// Service worker mínimo: permite "Añadir a pantalla de inicio". No guarda datos en caché.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
