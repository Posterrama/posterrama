// Posterrama PWA Service Worker
// Version 3.0.0 - Only cache display pages

const CACHE_NAME = 'posterrama-pwa-v3.0.0';
const MEDIA_CACHE_NAME = 'posterrama-media-v1.1.1';

// Cache limits to avoid QuotaExceededError
const MEDIA_CACHE_MAX_ITEMS = 800; // cap media entries
const APP_CACHE_MAX_ITEMS = 200; // cap app/static entries

const STATIC_ASSETS = [
    '/',
    '/index.html',
    // Mode pages: ensure offline fallback never shows landing promo
    '/cinema',
    '/cinema.html',
    '/wallart',
    '/wallart.html',
    '/screensaver',
    '/screensaver.html',
    // Note: CSS/JS are versioned via query params; we'll cache them at runtime (SWR)
    '/manifest.json',
    '/favicon.ico',
    '/icons/icon-192x192.png',
    '/icons/icon-512x512.png',
    // Admin assets are versioned and cached at runtime
];

// Install event - cache static assets
self.addEventListener('install', event => {
    event.waitUntil(
        caches
            .open(CACHE_NAME)
            .then(cache => {
                return cache.addAll(STATIC_ASSETS);
            })
            .then(() => {
                return self.skipWaiting();
            })
            .catch(error => {
                console.error('[SW] Installation failed:', error);
            })
    );
});

// Activate event - cleanup old caches
self.addEventListener('activate', event => {
    event.waitUntil(
        caches
            .keys()
            .then(cacheNames => {
                return Promise.all(
                    cacheNames.map(cacheName => {
                        // Delete all old caches including any Next.js caches
                        if (cacheName !== CACHE_NAME && cacheName !== MEDIA_CACHE_NAME) {
                            console.log('[SW] Deleting old cache:', cacheName);
                            return caches.delete(cacheName);
                        }
                    })
                );
            })
            .then(() => {
                // Force reload all clients to clear any stale HTML
                return self.clients.matchAll().then(clients => {
                    clients.forEach(client => {
                        client.postMessage({ type: 'CACHE_CLEARED' });
                    });
                    return self.clients.claim();
                });
            })
    );
});

// Allow page to request immediate activation of a new SW
self.addEventListener('message', event => {
    try {
        const data = event?.data || {};
        if (data && data.type === 'SKIP_WAITING') {
            event.waitUntil(self.skipWaiting());
        }
    } catch (_) {
        // ignore
    }
});

// Fetch event - enhanced caching strategy
self.addEventListener('fetch', event => {
    const { request } = event;

    // CRITICAL: Skip WebSocket upgrade requests FIRST (before parsing URL)
    // Safari iOS is very strict about WebSocket handling
    if (request.headers.get('upgrade') === 'websocket') {
        return;
    }

    const url = new URL(request.url);

    // Skip WebSocket paths (e.g., /ws/devices) - critical for device management
    if (url.pathname.startsWith('/ws/')) {
        return;
    }

    // Only handle GET requests
    if (request.method !== 'GET') {
        return;
    }

    // Skip non-same-origin requests (external APIs, CDNs)
    if (url.origin !== location.origin) {
        return;
    }

    // Skip API requests (let them go to network)
    if (url.pathname.startsWith('/api/')) {
        return;
    }

    // Skip /get-media, /get-config and the TMDB lookups - always fetch fresh from network (no SW interference)
    // These endpoints return dynamic JSON that should never be cached by SW
    if (
        url.pathname === '/get-media' ||
        url.pathname === '/get-config' ||
        url.pathname === '/get-trailer' ||
        url.pathname === '/get-watch-providers' ||
        url.pathname.startsWith('/get-media-by-key/')
    ) {
        return;
    }

    // The admin and the pages around it always come fresh from the server, so that their parts fit
    // together after an update. From the cache only when offline.
    if (
        url.pathname.startsWith('/admin-ui/') ||
        /^\/(app|entry)\.css$|^\/(entry|theme|welcome|no-media)\.js$/.test(url.pathname)
    ) {
        event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => caches.match(request)));
        return;
    }

    // Always fetch latest critical boot modules from network (no SW cache). Fallback to cache only if offline.
    // These scripts are loaded on many pages and can cause broad breakage if a buggy cached version persists.
    if (url.pathname === '/error-handler.js' || url.pathname === '/ui/auto-loader.js') {
        event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => caches.match(request)));
        return;
    }

    // Handle poster/fanart/clearlogo images with cache-first strategy and intelligent preloading
    if (
        url.pathname.includes('/image_cache/') ||
        url.pathname.includes('/posters/') ||
        url.pathname.includes('/fanart/') ||
        (url.pathname === '/image' && url.searchParams.has('path'))
    ) {
        event.respondWith(
            caches.open(MEDIA_CACHE_NAME).then(cache => {
                return cache.match(request).then(cachedResponse => {
                    if (cachedResponse) {
                        // Serve from cache immediately
                        return cachedResponse;
                    }

                    return fetch(request)
                        .then(networkResponse => {
                            // Only cache successful responses
                            if (networkResponse.ok) {
                                const responseClone = networkResponse.clone();
                                return safeCachePut(
                                    cache,
                                    request,
                                    responseClone,
                                    MEDIA_CACHE_MAX_ITEMS
                                )
                                    .catch(() => undefined)
                                    .then(() => networkResponse);
                            }
                            return networkResponse;
                        })
                        .catch(() => {
                            // Return a placeholder or offline indicator for images
                            console.warn(
                                '[SW] Media unavailable offline:',
                                url.pathname + (url.search ? '?...' : '')
                            );
                            return new Response('', { status: 404, statusText: 'Offline' });
                        });
                });
            })
        );
        return;
    }

    // HTML/navigation requests: network-first with cache fallback
    const acceptsHTML = request.headers.get('accept')?.includes('text/html');
    if (request.mode === 'navigate' || acceptsHTML || url.pathname.endsWith('.html')) {
        event.respondWith(
            fetch(request)
                .then(networkResponse => {
                    // Keep error pages, login redirects and admin pages out of the cache
                    if (
                        networkResponse.ok &&
                        !networkResponse.redirected &&
                        isDisplayPage(url.pathname)
                    ) {
                        const copy = networkResponse.clone();
                        caches.open(CACHE_NAME).then(cache => {
                            safeCachePut(cache, request, copy, APP_CACHE_MAX_ITEMS).catch(
                                () => undefined
                            );
                        });
                    }
                    return networkResponse;
                })
                .catch(() => {
                    // Fallback to correct cached shell based on path
                    return caches.match(request).then(resp => {
                        if (resp) return resp;
                        // Path-based fallback to avoid showing landing promo on mode pages
                        const p = url.pathname;
                        if (p.startsWith('/cinema')) {
                            return caches
                                .match('/cinema.html')
                                .then(r => r || caches.match('/cinema'));
                        }
                        if (p.startsWith('/wallart')) {
                            return caches
                                .match('/wallart.html')
                                .then(r => r || caches.match('/wallart'));
                        }
                        if (p.startsWith('/screensaver')) {
                            return caches
                                .match('/screensaver.html')
                                .then(r => r || caches.match('/screensaver'));
                        }
                        return caches.match('/index.html');
                    });
                })
        );
        return;
    }

    // Static asset requests (.css, .js, images): stale-while-revalidate
    if (isStaticAsset(url.pathname)) {
        event.respondWith(
            caches.match(request).then(cached => {
                const fetchPromise = fetch(request)
                    .then(networkResponse => {
                        if (networkResponse && networkResponse.ok) {
                            const copy = networkResponse.clone();
                            caches.open(CACHE_NAME).then(cache => {
                                safeCachePut(cache, request, copy, APP_CACHE_MAX_ITEMS).catch(
                                    () => undefined
                                );
                            });
                        }
                        return networkResponse;
                    })
                    .catch(() => undefined);

                // Return cached immediately if present, else wait for network
                return (
                    cached ||
                    fetchPromise.then(
                        response => response || new Response('Offline', { status: 503 })
                    )
                );
            })
        );
        return;
    }

    // Default: try network, then cache
    event.respondWith(
        fetch(request)
            .then(networkResponse => networkResponse)
            .catch(() => caches.match(request))
    );
});

// Helper function to check if a path is one of the pages a display shows
function isDisplayPage(pathname) {
    return /^\/(?:(?:index|cinema|wallart|screensaver|no-media)(?:\.html)?)?$/.test(pathname);
}

// Helper function to check if a path is a static asset
function isStaticAsset(pathname) {
    const staticExtensions = [
        '.css',
        '.js',
        '.png',
        '.jpg',
        '.jpeg',
        '.gif',
        '.svg',
        '.ico',
        '.json',
    ];
    return staticExtensions.some(ext => pathname.endsWith(ext));
}

// Message event for cache management and preloading
self.addEventListener('message', event => {
    if (event.data && event.data.type === 'CLEAR_CACHE') {
        event.waitUntil(
            caches
                .keys()
                .then(cacheNames => {
                    return Promise.all(cacheNames.map(cacheName => caches.delete(cacheName)));
                })
                .then(() => {
                    event.ports[0].postMessage({ success: true });
                })
        );
    }

    // Handle preemptive poster caching
    if (event.data && event.data.type === 'PRELOAD_POSTERS') {
        event.waitUntil(
            preloadPosters(event.data.urls).then(results => {
                if (event.ports && event.ports[0]) {
                    event.ports[0].postMessage({
                        success: true,
                        preloadedCount: results.filter(r => r.success).length,
                        totalCount: results.length,
                    });
                }
            })
        );
    }
});

// Preemptive poster caching function
async function preloadPosters(urls) {
    if (!urls || !Array.isArray(urls)) return [];

    const results = [];
    const cache = await caches.open(MEDIA_CACHE_NAME);

    // Throttle concurrency to avoid bursts
    const BATCH_SIZE = 8;
    for (let i = 0; i < urls.length; i += BATCH_SIZE) {
        const batch = urls.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.all(
            batch.map(async url => {
                try {
                    const cached = await cache.match(url);
                    if (cached) return { url, success: true, cached: true };

                    const response = await fetch(url);
                    if (response.ok) {
                        await safeCachePut(cache, url, response.clone(), MEDIA_CACHE_MAX_ITEMS);
                        return { url, success: true, cached: false };
                    } else {
                        return { url, success: false, error: `HTTP ${response.status}` };
                    }
                } catch (error) {
                    console.warn('[SW] Failed to preload:', url, error);
                    return { url, success: false, error: error.message };
                }
            })
        );
        results.push(...batchResults);
    }

    return results;
}

// Background sync for offline actions (if supported)
if ('sync' in self.registration) {
    self.addEventListener('sync', event => {
        if (event.tag === 'posterrama-sync') {
            // Handle offline actions when coming back online
        }
    });
}

// ---- Helper: safe cache put with pruning and item limit ----
async function safeCachePut(cache, request, response, maxItems) {
    try {
        await cache.put(request, response);
        await enforceCacheLimit(cache, maxItems);
    } catch (err) {
        // On quota errors or any failure, prune and retry once
        try {
            await enforceCacheLimit(cache, maxItems);
            await cache.put(request, response);
        } catch (e) {
            // Give up silently; avoid crashing the fetch handler
            // Optional: console.warn('[SW] cache.put failed after prune:', e);
        }
    }
}

async function enforceCacheLimit(cache, maxItems) {
    try {
        const keys = await cache.keys();
        if (keys.length <= maxItems) return;
        const toDelete = keys.length - maxItems;
        // Delete oldest entries first (keys() is insertion order in practice)
        for (let i = 0; i < toDelete; i++) {
            await cache.delete(keys[i]);
        }
    } catch (err) {
        // Ignore pruning errors
    }
}
