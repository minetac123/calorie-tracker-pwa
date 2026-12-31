const CACHE_NAME = 'fitai-cache-v87';
const ASSETS = [
  '/index.html',
  '/styles.css',
  '/theme.css',
  '/exercise-media-index.js',
  '/motion-spring.js',
  '/app.js',
  '/manifest.json'
];
// icon.svg se v stránce jako obrázek nepoužívá, precache by jen brzdil instalaci/offline stažení.
const MEDIA_CACHE_NAME = 'fitai-media-cache-v1';
const MEDIA_CACHE_MAX = 200;

// Helper to strip redirect metadata for iOS Safari PWA compatibility
function cleanResponse(response) {
  if (!response || !response.redirected) {
    return response;
  }
  
  // Rebuild the response object to clear the .redirected flag
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

// Cache API keys() chodí v pořadí vložení, takže nad stropem mažeme od nejstarších.
async function trimMediaCache() {
  try {
    const cache = await caches.open(MEDIA_CACHE_NAME);
    const keys = await cache.keys();
    const excess = keys.length - MEDIA_CACHE_MAX;
    for (let i = 0; i < excess; i++) {
      await cache.delete(keys[i]);
    }
  } catch (_) {}
}

// Sítě s timeoutem: po 2,5 s abort, jinak visící fetch bez odpovědi drží stránku Loading… i offline s cachí po ruce.
const NETWORK_TIMEOUT_MS = 2500;
function fetchWithTimeout(request) {
  if (typeof AbortController === 'undefined') return fetch(request);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  return fetch(request, { signal: controller.signal })
    .then((response) => { clearTimeout(timer); return response; })
    .catch((err) => { clearTimeout(timer); throw err; });
}

// Install Service Worker and cache all assets
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      const cleanPromises = ASSETS.map((url) => {
        return fetch(url, {cache: 'no-cache'}).then((response) => {
          if (!response.ok) {
            throw new Error(`Failed to fetch ${url}`);
          }
          // Clean redirects before caching
          return cache.put(url, cleanResponse(response));
        });
      });
      // Jeden selhaný asset nesmí shodit celou instalaci — SW pak vůbec nenaběhne a offline je mrtvý.
      return Promise.allSettled(cleanPromises);
    }).then(() => self.skipWaiting())
  );
});

// Activate and clean up old caches
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== MEDIA_CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => trimMediaCache()).then(() => self.clients.claim())
  );
});

// The app shell — always try the network first so code fixes land
// immediately when online, and fall back to cache only when offline.
const SHELL_PATHS = ['/', '/index.html', '/app.js', '/exercise-media-index.js', '/motion-spring.js', '/styles.css', '/theme.css'];

// Fetch events
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // Ignore Vercel Serverless API calls and Gemini API calls
  if (url.pathname.startsWith('/api/') || e.request.url.includes('generativelanguage.googleapis.com')) {
    return;
  }

  // Only handle GET requests (Cache API doesn't support POST, etc.)
  if (e.request.method !== 'GET') {
    return;
  }

  // Normalize root "/" to "/index.html" for cache lookups
  const isShell = url.origin === location.origin &&
    (e.request.mode === 'navigate' || SHELL_PATHS.includes(url.pathname));

  // Cache shell assets under their PATH ONLY. The page requests them with a
  // cache-busting query (/app.js?v=58, /styles.css?v=51), so keying on the full
  // URL would never match what install() pre-cached — and the offline fallback
  // would come up empty, leaving the app with no CSS or JS.
  const isRoot = url.origin === location.origin && url.pathname === '/';
  const cacheKey = isRoot
    ? new Request('/index.html')
    : (isShell && url.search ? new Request(url.origin + url.pathname) : e.request);

  if (isShell) {
    // NETWORK-FIRST: fetch fresh, update cache, fall back to cache offline.
    e.respondWith(
      fetchWithTimeout(e.request).then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const toCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, cleanResponse(toCache)));
        }
        return cleanResponse(response);
      }).catch(() => {
        return caches.match(cacheKey).then((res) => {
          if (res) return cleanResponse(res);
          if (e.request.mode === 'navigate') {
            return caches.match('/index.html').then(r => r ? cleanResponse(r) : Response.error());
          }
          return Response.error();
        });
      })
    );
    return;
  }

  // Obrázky/GIFy cviků z GitHubu: stale-while-revalidate v samostatné cache,
  // aby se opakované rendery neťahaly přes síť a cache app shellu nerostla bez stropu.
  if (url.hostname === 'raw.githubusercontent.com') {
    e.respondWith((async () => {
      const cache = await caches.open(MEDIA_CACHE_NAME);
      const cached = await cache.match(e.request);
      const revalidate = fetch(e.request).then((response) => {
        if (response && (response.ok || response.type === 'opaque')) {
          const toCache = response.clone();
          // Opaque/cors odpovědi jdou do cache jen jednou — clone před vrácením, ať se tělo nevyčerpá.
          cache.put(e.request, cleanResponse(toCache)).then(() => trimMediaCache()).catch(() => {});
        }
        return response;
      }).catch(() => null);
      if (cached) {
        // Revalidace běží na pozadí; její selhání nesmí shodit už odpovězenou (stale) odpověď.
        revalidate.catch(() => {});
        return cleanResponse(cached);
      }
      const network = await revalidate;
      if (network) return cleanResponse(network);
      return Response.error();
    })());
    return;
  }

  // CACHE-FIRST for everything else (icons, manifest, etc.)
  e.respondWith(
    caches.match(cacheKey).then((cachedResponse) => {
      if (cachedResponse) {
        return cleanResponse(cachedResponse);
      }

      return fetch(e.request).then((response) => {
        if (!response || response.status !== 200 || response.type !== 'basic') {
          return response;
        }

        const responseToCache = response.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(e.request, cleanResponse(responseToCache));
        });

        return cleanResponse(response);
      }).catch(() => {
        if (e.request.mode === 'navigate') {
          return caches.match('/index.html').then(res => res ? cleanResponse(res) : Response.error());
        }
      });
    })
  );
});
