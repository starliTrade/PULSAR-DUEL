/*
 * PULSAR-DUEL service worker.
 *
 * Only the static app shell is cached, so the app opens offline. Requests to
 * any other origin or non-GET request are left to the browser. The cache name
 * is versioned (scripts/sync-sw-version.mjs keeps it in step with
 * package.json) and a new build never activates mid-game: the page asks for
 * the swap through the SKIP_WAITING message (see src/lib/swUpdate.ts).
 */
const VERSION = '0.9.0';
const CACHE = `pulsar-shell-${VERSION}`;
const SHELL = [
  '/',
  '/index.html',
  '/pulsar-logo.svg',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
    // NO skipWaiting: the old page keeps its own cache until the player updates.
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// The page asks for the swap only after telling the player.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Only GETs are cacheable at all.
  if (event.request.method !== 'GET') return;

  // Same-origin shell: network first, cache as the offline fallback.
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        // Only cache a real success.
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        // A navigation to a path that is not cached still gets the shell.
        if (event.request.mode === 'navigate') {
          const shell = await caches.match('/index.html');
          if (shell) return shell;
        }
        return Response.error();
      })
  );
});
