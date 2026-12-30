// Keeps the app working without a connection.
const SHELL = 'shell-2', PARTS = 'parts-1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'lib.js', 'db.js', 'extract.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png',
  'vendor/literata-latin-wght-normal.woff2', 'vendor/literata-latin-ext-wght-normal.woff2', 'vendor/instrument-sans-latin-wght-normal.woff2',
  'vendor/instrument-sans-latin-ext-wght-normal.woff2', 'vendor/jszip.min.js', 'vendor/pdf.js', 'vendor/pdf.worker.js', 'vendor/Readability.js'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== PARTS).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.includes('/vendor/')) {          // libraries never change: saved copy first
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok) { const c = r.clone(); caches.open(PARTS).then((x) => x.put(e.request, c)); }
      return r;
    })));
    return;
  }
  e.respondWith((async () => {                    // the app itself: newest version, saved copy if offline or slow
    const saved = await caches.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then((x) => x.put(e.request, c)); } return r; });
    if (!saved) return net;
    net.catch(() => {});
    return Promise.race([net.catch(() => saved), new Promise((ok) => setTimeout(() => ok(saved), 2500))]);
  })());
});
