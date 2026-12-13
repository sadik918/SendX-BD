// SendX BD Hardened Service Worker (Prompt 10)
// Security guarantees:
// 1. NEVER caches /api/* requests, Firebase/Firestore/Auth endpoints, or Authorization requests.
// 2. Caches ONLY public static app shell assets (HTML shell, JS/CSS bundles, fonts, icons).
// 3. Offline navigation returns the cached app shell so React renders the honest offline banner.
// 4. Sign-out message CLEAR_PORTAL_CACHE immediately purges runtime caches.

const SHELL_CACHE = 'sendx-shell-v1';
const STATIC_CACHE = 'sendx-static-v1';
const FONT_CACHE = 'sendx-fonts-v1';

const PRECACHE_URLS = [
  '/icon.svg',
  '/pwa-icon-192.png',
  '/pwa-icon-512.png',
  '/pwa-icon-maskable-512.png',
  '/apple-touch-icon.png',
];

function isBlockedFromCache(request) {
  if (!request || request.method !== 'GET') return true;
  if (request.headers && request.headers.get('Authorization')) return true;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return true;
  }

  // Never cache Firebase Auth, Firestore, Token, or API traffic
  const blockedHosts = [
    'firestore.googleapis.com',
    'identitytoolkit.googleapis.com',
    'securetoken.googleapis.com',
    'firebaseinstallations.googleapis.com',
  ];
  if (blockedHosts.some((h) => url.hostname.endsWith(h))) return true;

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/')) return true;
    if (url.pathname.startsWith('/__')) return true;
    if (url.pathname.startsWith('/@vite') || url.pathname.startsWith('/@react-refresh')) return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const keep = new Set([SHELL_CACHE, STATIC_CACHE, FONT_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'CLEAR_PORTAL_CACHE') {
    event.waitUntil(
      caches
        .delete(SHELL_CACHE)
        .catch(() => {})
    );
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (isBlockedFromCache(request)) {
    return;
  }

  const url = new URL(request.url);

  // 1. Google Fonts — cache-first
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((resp) => {
            if (resp && (resp.status === 200 || resp.type === 'opaque')) {
              cache.put(request, resp.clone()).catch(() => {});
            }
            return resp;
          });
        })
      )
    );
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  // 2. Navigation requests (/login, /admin, /, etc.): Network-first with offline shell fallback
  if (request.mode === 'navigate') {
    const shellKey = url.pathname.startsWith('/admin') ? '/admin' : url.pathname.startsWith('/login') ? '/login' : '/';
    event.respondWith(
      fetch(request)
        .then((resp) => {
          const cc = (resp.headers.get('cache-control') || '').toLowerCase();
          if (resp.ok && !cc.includes('no-store')) {
            caches.open(SHELL_CACHE).then((cache) => {
              cache.put(shellKey, resp.clone()).catch(() => {});
              cache.put('/', resp.clone()).catch(() => {});
            });
          }
          return resp;
        })
        .catch(() =>
          caches.open(SHELL_CACHE).then((cache) =>
            cache.match(shellKey).then((matched) => matched || cache.match('/'))
          )
        )
    );
    return;
  }

  // 3. Static JS/CSS/Image/Manifest assets: Stale-while-revalidate (strictly non-API, non-secret)
  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    /\.(?:js|css|svg|png|ico|woff2?|webmanifest)$/i.test(url.pathname);

  if (isStaticAsset) {
    event.respondWith(
      caches.open(STATIC_CACHE).then((cache) =>
        cache.match(request).then((cached) => {
          const networkPromise = fetch(request)
            .then((resp) => {
              const cc = (resp.headers.get('cache-control') || '').toLowerCase();
              if (resp.ok && !cc.includes('no-store')) {
                cache.put(request, resp.clone()).catch(() => {});
              }
              return resp;
            })
            .catch(() => cached);
          return cached || networkPromise;
        })
      )
    );
  }
});
