// SonicStream service worker — NEUTRALIZED (2026-12-04).
// The previous caching SW ("sonicstream-v2") served stale app shells after
// redeploys, trapping returning users on dead asset hashes (the app would not
// mount and users could not even log out). This version caches NOTHING: it
// deletes every old cache, unregisters itself, and reloads open tabs so every
// browser that still has the old worker returns to the live build.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      await self.clients.claim();
      await self.registration.unregister();
      const clients = await self.clients.matchAll({ type: 'window' });
      clients.forEach((c) => { try { c.navigate(c.url); } catch (e) { /* noop */ } });
    } catch (e) { /* best effort cleanup */ }
  })());
});
// No 'fetch' handler — every request goes straight to the network.
