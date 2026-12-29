'use strict';
(function () {
    // Force service worker update if available
    async function forceServiceWorkerUpdate() {
        try {
            if ('serviceWorker' in navigator) {
                const registration = await navigator.serviceWorker.getRegistration();
                if (registration) {
                    await registration.update();
                    console.log('[Cinema Bootstrap] SW update requested');

                    // If there's a new SW waiting, activate it immediately
                    if (registration.waiting) {
                        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
                        console.log('[Cinema Bootstrap] SW skip waiting sent');
                    }
                }
            }
        } catch (e) {
            console.warn('[Cinema Bootstrap] SW update error:', e.message);
        }
    }

    async function ensureConfig() {
        try {
            if (window.appConfig) return window.appConfig;
            const useCore = !!(window.PosterramaCore && window.PosterramaCore.fetchConfig);
            const cfg = useCore
                ? await window.PosterramaCore.fetchConfig()
                : await (
                      await fetch(`/get-config?nocache=1&_t=${Date.now()}`, {
                          cache: 'no-store',
                          headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
                      })
                  ).json();
            try {
                Object.defineProperty(window, 'appConfig', { value: cfg, writable: true });
            } catch (_) {
                window.appConfig = cfg;
            }
            // Also expose as __serverConfig
            try {
                window.__serverConfig = cfg;
            } catch (_) {
                // Ignore if readonly
            }
            return cfg;
        } catch (e) {
            return null;
        }
    }

    // Resolves to a list, or to null when the server has no answer (yet)
    async function fetchFirstMedia() {
        try {
            const cfg = window.appConfig || (await ensureConfig()) || {};
            const type = (cfg && cfg.type) || 'movies';

            // Check if rotation is enabled - if so, fetch more media
            const rotationEnabled = cfg.cinema?.rotationIntervalMinutes > 0;
            const count = rotationEnabled ? 50 : 1;

            // Check if games mode is active
            const wallartMode = window.__serverConfig?.wallartMode || {};
            const isGamesOnly = wallartMode.gamesOnly === true;

            // Build absolute URL for better Safari/iOS compatibility
            const baseUrl = window.location.origin;
            // Only Cinema shows moving posters, so the server gives them only to this mode
            let url = `${baseUrl}/get-media?mode=cinema&count=${count}&type=${encodeURIComponent(type)}`;

            // Avoid any server-side cache during boot to prevent a brief flash of stale selections.
            url += `&nocache=1&cb=${Date.now()}`;

            // Add appropriate parameter based on games mode
            if (isGamesOnly) {
                url += '&gamesOnly=true';
            } else {
                url += '&excludeGames=1';
            }

            const res = await fetch(url, {
                method: 'GET',
                cache: 'no-store',
                headers: {
                    'Cache-Control': 'no-store',
                    Pragma: 'no-cache',
                    Accept: 'application/json',
                },
                credentials: 'same-origin',
                mode: 'cors',
            });
            const items = await window.PosterramaCore.readMedia(res);
            if (!items) return null;

            // Shuffle items for random order on each page load
            // Fisher-Yates shuffle algorithm
            for (let i = items.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [items[i], items[j]] = [items[j], items[i]];
            }

            // If rotation enabled, return all items; otherwise the first one (now randomized)
            return rotationEnabled ? items : items.slice(0, 1);
        } catch (err) {
            console.error('[Cinema Bootstrap] Fetch media failed:', err.message, err.name);
            return null;
        }
    }

    async function start() {
        try {
            // Not waited for: it cannot change this page any more, and hangs when the server does
            forceServiceWorkerUpdate();

            await window.PosterramaCore.waitForServer(ensureConfig);
            // Initialize device management (WebSocket, heartbeat, etc.). It can show a card to
            // connect this screen, with the poster behind it.
            const deviceReady = Promise.resolve(
                window.PosterramaDevice && window.PosterramaDevice.init
                    ? window.PosterramaDevice.init(window.appConfig || {})
                    : null
            ).catch(e => {
                console.warn('[Cinema Bootstrap] Failed to init device management:', e);
            });
            await window.PosterramaPower?.whenOn();
            const mediaArray = await window.PosterramaCore.waitForServer(fetchFirstMedia);
            // Now Playing also works without a library; cinema-display keeps retrying the queue
            if (!mediaArray.length && window.appConfig?.cinema?.nowPlaying?.enabled) return;
            if (!mediaArray.length) {
                await deviceReady;
                console.log('[Cinema] No media available, redirecting to no-media page');
                window.location.replace('/no-media.html');
                return;
            }

            try {
                if (!Object.getOwnPropertyDescriptor(window, 'mediaQueue')) {
                    Object.defineProperty(window, 'mediaQueue', {
                        value: mediaArray,
                        writable: true,
                    });
                } else {
                    window.mediaQueue = mediaArray;
                }
            } catch (_) {
                window.mediaQueue = mediaArray;
            }

            // Dispatch event with first media item
            window.dispatchEvent(
                new CustomEvent('mediaUpdated', { detail: { media: mediaArray[0] } })
            );
        } catch (_) {
            // ignore: loader hide attempt after start is non-critical
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
