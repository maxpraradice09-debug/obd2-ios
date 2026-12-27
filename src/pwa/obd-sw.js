/* Offline copy of the app. Newest version first; the saved copy only when there is no network. */
const CACHE = 'obd-app-@@VERSION@@';
const FILES = ['./', 'index.html', 'obd.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('obd-app-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Only this app's own files are touched, so it can sit on a site with other things.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const own = FILES.some(f => new URL(f, self.registration.scope).pathname === url.pathname);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !own) return;
  e.respondWith(fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
    .then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
