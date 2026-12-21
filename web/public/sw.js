// The app is served from the network first, always: a deploy must show on the next load, never a
// cached older bundle. The cache only keeps the shell for offline use.
const CACHE = 'corbot-v3';
const PRECACHE = ['/', '/manifest.webmanifest', '/favicon.svg', '/pwa-192.png', '/pwa-512.png', '/pwa-maskable-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE).catch(() => undefined)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/mcp')) return;

  // The page and its scripts/styles/JSON chunks: network first, so a new build is picked up at once.
  // Only when the network is down does the cached copy (or the shell) answer.
  const fresh = url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/') || /\.(json|webmanifest)$/.test(url.pathname);
  if (request.mode === 'navigate' || fresh) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && (request.mode === 'navigate' || url.pathname.startsWith('/assets/'))) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put(request.mode === 'navigate' ? '/' : request, copy));
          }
          return response;
        })
        .catch(() => (request.mode === 'navigate' ? caches.match('/') : caches.match(request)).then((c) => c ?? Response.error())),
    );
    return;
  }

  // Icons and fonts keep their names across builds: cache first, network fills the cache.
  event.respondWith(
    caches.match(request).then((cached) => cached ?? fetch(request).then((response) => {
      if (response.ok && /\.(png|svg|ico|woff2?)$/.test(url.pathname)) {
        const copy = response.clone();
        void caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    })),
  );
});
