// sw.js
//
// Minimal service worker, registered only by the phone layout (see
// phone.js). It exists so Android Chrome treats the phone page as an
// installable app ("Install app" -> opens full screen from the home
// screen). It deliberately caches NOTHING: the panel already had a wall
// tablet stuck on week-old scripts once (see the Cache-Control note in
// server/index.js), and a caching service worker would bring that back.
// Page loads are passed straight through to the network.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request));
});
