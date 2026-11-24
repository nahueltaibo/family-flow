// Keeps the app's shell so it opens without a network. Never caches /api:
// family data and ticks always come from the server, or fail visibly.
const CACHE = 'family-flow-shell-v15';
const SHELL = ['/', '/app.js', '/dom.js', '/tasks.js', '/ui.js', '/tokens.css', '/styles.css', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Network first, so a deploy shows up at once; the cache is only the fallback.
  const key = event.request.mode === 'navigate' ? '/' : event.request;
  event.respondWith(fetch(event.request)
    .then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(key, copy));
      }
      return res;
    })
    .catch(() => caches.match(key).then((hit) => hit ?? Response.error())));
});

self.addEventListener('push', (event) => {
  const data = event.data?.json() ?? {};
  event.waitUntil(self.registration.showNotification(data.title ?? 'Family Flow', {
    body: data.body ?? undefined, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
  }));
});

// Opens the app, reusing a tab that's already open.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((tabs) => {
    const tab = tabs.find((c) => new URL(c.url).origin === self.location.origin);
    return tab ? tab.focus() : self.clients.openWindow('/');
  }));
});
