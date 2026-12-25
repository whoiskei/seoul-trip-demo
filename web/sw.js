// Offline cache: app shell + Leaflet up front, map tiles and place photos as you view them.
// Sheet data is not cached here; app.js keeps the last copy in localStorage.
const VERSION = 'v2';
const SHELL = [
  './', 'index.html', 'style.css', 'app.js', 'snapshot.json', 'photos.json', 'stores.json', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-512.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(`shell-${VERSION}`).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('shell-') && k !== `shell-${VERSION}`).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname.endsWith('google.com') || url.hostname.endsWith('googleusercontent.com')) return;
  // Naver search goes straight to the network (the shell cache below ignores ?query)
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) return;

  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith(caches.open('tiles').then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request, res.clone()).catch(() => {});   // the tile still shows if it can't be saved
      return res;
    }));
    return;
  }

  // Place photos (Naver's resizer): keep each one once seen, so they show offline too.
  // Exact-URL match only; the shell rule below ignores ?query and would mix them up.
  if (url.hostname === 'search.pstatic.net') {
    e.respondWith(caches.open('photos').then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok || res.type === 'opaque') c.put(e.request, res.clone());
      return res;
    }));
    return;
  }

  // Shell: serve cached, refresh in the background so the next open gets updates.
  e.respondWith(caches.open(`shell-${VERSION}`).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(res => { if (res.ok) c.put(e.request, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
