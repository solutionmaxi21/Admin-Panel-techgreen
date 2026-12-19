// MaxiStore admin service worker: shows notifications and opens the order on tap.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/orders';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const base = self.registration.scope;
    for (const c of all) {
      if (c.url.startsWith(base)) {
        try { await c.focus(); } catch { /* ignore */ }
        // The page changes its own #route (works even if this worker does not control it)
        c.postMessage({ type: 'ms-open', url });
        return;
      }
    }
    await self.clients.openWindow(base + '#' + url);
  })());
});

// Ready for backend Web Push: payload JSON { title, body, url }
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'MaxiStore', {
    body: data.body || '',
    data: { url: data.url || '/orders' },
    icon: './icon-192.png',
    badge: './icon-192.png',
    vibrate: [200, 100, 200],
    requireInteraction: true,
  }));
});
