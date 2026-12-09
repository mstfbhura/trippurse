/* TripPurse service worker.
   Online: always loads the newest app files (so updates show up straight away).
   Offline or very slow network: falls back to the saved copy, so the app still opens. */
const VERSION = 'trippurse-v6';
const ASSETS = ['./', './index.html', './app.css', './app.js', './manifest.webmanifest',
  './vendor/jspdf.umd.min.js', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];
const TIMEOUT_MS = 3000;

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's HTTP cache, so we never save a stale copy.
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(ASSETS.map(u => new Request(u, {cache: 'reload'}))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const key = req.mode === 'navigate' ? './index.html' : req;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const net = fetch(req, {cache: 'no-cache'}).then(res => {
      if (res && res.ok && res.type === 'basic') cache.put(key, res.clone());
      return res;
    });
    const timeout = new Promise(r => setTimeout(r, TIMEOUT_MS, null));
    try {
      const res = await Promise.race([net, timeout]);
      if (res) return res;
    } catch (err) { /* offline */ }
    const hit = await cache.match(key, {ignoreSearch: true});
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    try { return await net; } catch (err) {
      return new Response('Offline', {status: 503, headers: {'Content-Type': 'text/plain'}});
    }
  })());
});
