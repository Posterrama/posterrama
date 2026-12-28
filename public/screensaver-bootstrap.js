/**
 * Screensaver Bootstrap Module
 *
 * Handles initialization logic for screensaver display mode
 */

/**
 * Apply orientation (fallback for bootstrap phase before screensaver.js loads)
 */
function applyOrientationBootstrap(orientation) {
    const body = document.body;

    // Remove existing orientation classes
    body.classList.remove(
        'orientation-auto',
        'orientation-portrait',
        'orientation-landscape',
        'orientation-portrait-flipped',
        'orientation-landscape-flipped'
    );

    // Handle auto orientation: use sensor if available, otherwise aspect ratio
    let resolvedOrientation = orientation;
    if (orientation === 'auto') {
        // Try screen orientation API first
        if (window.screen?.orientation?.type) {
            const type = window.screen.orientation.type;
            resolvedOrientation = type.includes('portrait') ? 'portrait' : 'landscape';
        } else {
            // Fallback: use aspect ratio (width > height = landscape)
            resolvedOrientation = window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
        }
    }

    // Add resolved orientation class
    body.classList.add(`orientation-${resolvedOrientation}`);
}

/**
 * Force service worker update if available
 */
async function forceServiceWorkerUpdate() {
    try {
        if ('serviceWorker' in navigator) {
            const registration = await navigator.serviceWorker.getRegistration();
            if (registration) {
                await registration.update();
                console.log('[Screensaver] SW update requested');
            }
        }
    } catch (e) {
        console.warn('[Screensaver] SW update error:', e.message);
    }
}

/**
 * Get device identification headers for config requests
 */
function getDeviceHeaders() {
    const headers = { 'Cache-Control': 'no-cache' };
    try {
        // Try PosterramaDevice first
        if (window.PosterramaDevice && typeof window.PosterramaDevice.getState === 'function') {
            // getState() is null when device management is bypassed
            const devState = window.PosterramaDevice.getState() || {};
            if (devState.deviceId) headers['X-Device-Id'] = devState.deviceId;
            if (devState.installId) headers['X-Install-Id'] = devState.installId;
            if (devState.hardwareId) headers['X-Hardware-Id'] = devState.hardwareId;
        }
        // Fallback to localStorage for installId
        if (!headers['X-Install-Id']) {
            const stored = localStorage.getItem('posterrama.installId');
            if (stored) headers['X-Install-Id'] = stored;
        }
    } catch (_) {
        // Ignore errors
    }
    return headers;
}

/**
 * Ensure config is loaded into window.appConfig
 */
async function ensureConfig() {
    try {
        if (window.appConfig) return true;

        const useCore = !!(window.PosterramaCore && window.PosterramaCore.fetchConfig);
        const cfg = useCore
            ? await window.PosterramaCore.fetchConfig()
            : await (
                  await fetch(`/get-config?nocache=1&_t=${Date.now()}`, {
                      cache: 'no-store',
                      headers: {
                          ...getDeviceHeaders(),
                          'Cache-Control': 'no-store',
                          Pragma: 'no-cache',
                      },
                  })
              ).json();

        try {
            if (!Object.getOwnPropertyDescriptor(window, 'appConfig')) {
                Object.defineProperty(window, 'appConfig', {
                    value: cfg,
                    writable: true,
                });
            } else {
                window.appConfig = cfg;
            }
        } catch (_) {
            window.appConfig = cfg;
        }

        // Also expose as __serverConfig
        try {
            window.__serverConfig = cfg;
        } catch (_) {
            // Ignore if readonly
        }

        return true;
    } catch (_) {
        return false;
    }
}

/**
 * Fetch the media list. Resolves to null when the server has no answer (yet).
 */
async function fetchMediaItems() {
    try {
        const count = 12; // fetch multiple items so screensaver can rotate
        const type = (window.appConfig && window.appConfig.type) || 'movies';

        // Check if games mode is active in config
        const wallartMode = window.__serverConfig?.wallartMode || {};
        const isGamesOnly = wallartMode.gamesOnly === true;

        // Build absolute URL for better Safari/iOS compatibility
        const baseUrl = window.location.origin;
        let url = `${baseUrl}/get-media?count=${count}&type=${encodeURIComponent(type)}`;

        // Avoid any server-side cache during boot to prevent stale media on first paint.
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

        return await window.PosterramaCore.readMedia(res);
    } catch (err) {
        console.error('[Screensaver] Fetch media failed:', err.message, err.name);
        return null;
    }
}

/**
 * Ensure media queue is loaded into window.mediaQueue, however long the server takes.
 * Resolves to false when there is really nothing to show.
 */
async function ensureMediaQueue() {
    try {
        if (Array.isArray(window.mediaQueue) && window.mediaQueue.length > 0) return true;

        const items = await window.PosterramaCore.waitForServer(fetchMediaItems);
        if (!items.length) return false;

        try {
            if (!Object.getOwnPropertyDescriptor(window, 'mediaQueue')) {
                Object.defineProperty(window, 'mediaQueue', {
                    value: items,
                    writable: true,
                });
            } else {
                window.mediaQueue = items;
            }
        } catch (_) {
            window.mediaQueue = items;
        }

        return true;
    } catch (_) {
        return false;
    }
}

/**
 * Start screensaver initialization sequence
 */
export async function startScreensaver() {
    try {
        // Reset pause state on page load (fresh start = not paused)
        // This ensures admin UI is updated correctly when display refreshes
        try {
            window.__posterramaPaused = false;
        } catch (_) {
            /* ignore */
        }

        // Not waited for: it cannot change this page any more, and hangs when the server does
        forceServiceWorkerUpdate();

        // Load config and media
        await window.PosterramaCore.waitForServer(async () => (await ensureConfig()) || null);

        // Apply screensaver orientation from config
        try {
            const orientation = window.appConfig?.screensaverMode?.orientation || 'auto';
            if (
                window.PosterramaScreensaver &&
                typeof window.PosterramaScreensaver.applyOrientation === 'function'
            ) {
                window.PosterramaScreensaver.applyOrientation(orientation);
            } else {
                // Fallback: apply orientation directly if screensaver module not loaded yet
                applyOrientationBootstrap(orientation);
            }
        } catch (_) {
            // Orientation application is optional
        }

        // Initialize device management (optional). It can show a card to connect this screen,
        // with the posters going on behind it.
        const deviceReady = Promise.resolve(
            window.PosterramaDevice && window.PosterramaDevice.init
                ? window.PosterramaDevice.init(window.appConfig || {})
                : null
        ).catch(() => {
            // Device init is optional
        });

        const hasMedia = await ensureMediaQueue();
        if (!hasMedia) {
            await deviceReady;
            console.log('[Screensaver] No media available, redirecting to no-media page');
            window.location.replace('/no-media.html');
            return;
        }

        // Preload first poster for better LCP (Largest Contentful Paint)
        try {
            if (Array.isArray(window.mediaQueue) && window.mediaQueue.length > 0) {
                const firstPoster = window.mediaQueue[0];
                const posterUrl = firstPoster?.posterUrl || firstPoster?.poster_path;

                if (posterUrl) {
                    // Create hidden image to trigger browser preload with high priority
                    const preloadImg = new Image();
                    preloadImg.fetchPriority = 'high';
                    preloadImg.src = posterUrl;
                    // No need to wait - browser will cache it
                }
            }
        } catch (_) {
            // Preload is optional performance optimization
        }

        // Initialize burn-in prevention (loads dynamically if enabled)
        try {
            const { initBurnInPrevention } = await import('./display-mode-init.js');
            await initBurnInPrevention(window.appConfig);
        } catch (_) {
            // Burn-in prevention is optional
        }

        // Debug log
        try {
            if (window.logger && window.logger.debug) {
                window.logger.debug('[Screensaver] bootstrap: config+media ready', {
                    count: (Array.isArray(window.mediaQueue) && window.mediaQueue.length) || 0,
                });
            }
        } catch (_) {
            // Debug logging is optional
        }

        // Start screensaver display
        if (
            window.PosterramaScreensaver &&
            typeof window.PosterramaScreensaver.start === 'function'
        ) {
            window.PosterramaScreensaver.start();
        }

        // Pick up library changes on displays that stay on for weeks
        if (window.PosterramaCore && window.PosterramaCore.startMediaRefresh) {
            window.PosterramaCore.startMediaRefresh(async () => {
                const items = await fetchMediaItems();
                if (!items || !items.length) return false;
                window.PosterramaScreensaver.updateMediaQueue(items);
                return true;
            });
        }
    } catch (_) {
        // Silently fail - screensaver will show error state
    }
}

/**
 * Initialize screensaver when DOM is ready
 */
export function initScreensaver() {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startScreensaver);
    } else {
        startScreensaver();
    }
}
