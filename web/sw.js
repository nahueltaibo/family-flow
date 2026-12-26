// Keeps the app's shell so it opens without a network. Never caches /api:
// family data and ticks always come from the server, or fail visibly.
const CACHE = 'family-flow-shell-v18';
const SHELL = ['/', '/app.js', '/dom.js', '/place.js', '/tasks.js', '/ui.js', '/tokens.css', '/styles.css', '/manifest.webmanifest', '/icons/icon-192.png'];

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

// Every push lands on one notification that it replaces, so a backlog that
// arrives at once (a laptop waking up, a browser starting) reads as one line
// with a count instead of a queue of pop-ups. It only pops up again for news
// that is fresh and when the last pop-up was a while ago.
const TAG = 'family-flow';
const FRESH_MS = 10 * 60_000;
const QUIET_MS = 60_000;
const LINES = 4;

/** What to show for a push, given the notification already on screen (if any). */
function merge(previous, data, now) {
  const at = Number(data.at) || now;
  const fresh = now - at < FRESH_MS;
  const items = [{ title: data.title ?? 'Family Flow', body: data.body ?? null }, ...(previous?.items ?? [])];
  const count = (previous?.count ?? 0) + 1;
  const alert = fresh && (!previous || now - (previous.alertedAt ?? 0) >= QUIET_MS);
  const alertedAt = alert ? now : previous?.alertedAt ?? 0;
  const kept = { items: items.slice(0, LINES), count, alertedAt };
  if (count === 1) return { title: items[0].title, body: items[0].body ?? undefined, alert, data: kept };
  const more = count - LINES;
  const body = [...items.slice(0, LINES).map((i) => i.title), ...(more > 0 ? [`and ${more} more`] : [])].join('\n');
  return { title: `Family Flow: ${count} updates`, body, alert, data: kept };
}

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { data = {}; }
  event.waitUntil(self.registration.getNotifications({ tag: TAG }).then((shown) => {
    const previous = shown.find((n) => n.data?.items)?.data ?? null;
    const next = merge(previous, data, Date.now());
    return self.registration.showNotification(next.title, {
      body: next.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
      tag: TAG, renotify: next.alert, silent: !next.alert, data: next.data,
    });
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
