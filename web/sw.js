// App-shell cache. Bump VERSION on every deploy.
const VERSION = 'binscan-v2.9.0';
const SHELL = ['./', 'index.html', 'app.css', 'manifest.webmanifest', 'js/app.js', 'js/store.js', 'js/db.js', 'js/camera.js', 'js/classify.js', 'js/locator.js', 'js/config.js',
  'js/detector/index.js', 'js/detector/zxing.js', 'js/detector/native.js', 'js/detector/zxing-worker.js',
  'js/providers/index.js', 'js/providers/common.js', 'js/providers/keepa.js', 'js/providers/ebay.js', 'js/providers/market.js', 'js/providers/openfacts.js', 'js/assistant.js', 'js/labelocr.js', 'js/providers/upcitemdb.js', 'js/providers/mock.js', 'js/providers/proxy.js',
  'vendor/zxing/zxing-reader.iife.js', 'vendor/zxing/zxing_reader.wasm', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(async c => {
    await c.addAll(SHELL);
    // Luna's recorded phrases, best effort (a missing one must not break the install)
    try {
      const list = await (await fetch('audio/luna/clips.json')).json();
      await c.put('audio/luna/clips.json', new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
      await Promise.all(list.map(k => c.add(`audio/luna/${k}.mp3`).catch(() => {})));
    } catch {}
  }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // API calls go straight to network
  // Network first (so updates arrive) with a short timeout on slow WiFi; cache fallback when offline.
  const net = fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
    return res;
  });
  const cached = () => caches.match(e.request, { ignoreSearch: true });
  e.respondWith(new Promise(resolve => {
    let done = false;
    const finish = r => { if (!done && r) { done = true; resolve(r); } };
    const timer = setTimeout(() => cached().then(finish), 2500);
    net.then(r => { clearTimeout(timer); finish(r); })
       .catch(() => cached().then(r => finish(r || caches.match('index.html'))));
  }));
});
