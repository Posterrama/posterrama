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

/** Whether this screen shows games instead of films and series */
function isGamesOnly() {
    return (window.appConfig || window.__serverConfig)?.wallartMode?.gamesOnly === true;
}

/**
 * Other titles as soon as games are turned on or off, not at the next refresh
 */
function followGamesOnly() {
    let current = isGamesOnly();
    window.addEventListener('settingsUpdated', async () => {
        const wanted = isGamesOnly();
        if (wanted === current) return;
        current = wanted;
        const items = await window.PosterramaCore.waitForServer(fetchMediaItems);
        if (wanted !== current) return; // Changed again in the meantime
        if (!items.length) return window.PosterramaCore.leaveWithoutMedia();
        window.PosterramaScreensaver.updateMediaQueue(items);
        if (!window.__posterramaPaused && !window.__posterramaPoweredOff)
            window.PosterramaScreensaver.showNextBackground({ forceNext: true });
    });
}

/**
 * Fetch the media list. Resolves to null when the server has no answer (yet).
 */
async function fetchMediaItems() {
    try {
        const count = 300; // Enough for hours; every refresh brings others
        const type = (window.appConfig && window.appConfig.type) || 'movies';

        // Build absolute URL for better Safari/iOS compatibility
        const baseUrl = window.location.origin;
        let url = `${baseUrl}/get-media?count=${count}&sample=${count}&type=${encodeURIComponent(type)}`;

        // Avoid any server-side cache during boot to prevent stale media on first paint.
        url += `&nocache=1&cb=${Date.now()}`;

        // Add appropriate parameter based on games mode
        if (isGamesOnly()) {
            url += '&gamesOnly=true';
        } else {
            url += '&excludeGames=1&albums=1';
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
        // The square cover of an album does not fill a screen: then there has to be a wide picture
        return (
            items?.filter?.(({ type, backgroundUrl }) => type !== 'music' || backgroundUrl) ?? items
        );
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

        await window.PosterramaPower?.whenOn();
        const hasMedia = await ensureMediaQueue();
        if (!hasMedia) {
            await deviceReady;
            console.log('[Screensaver] No media available, redirecting to no-media page');
            window.location.replace('/no-media.html');
            return;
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

        await window.PosterramaCore.apart?.ready();

        // Start screensaver display
        if (
            window.PosterramaScreensaver &&
            typeof window.PosterramaScreensaver.start === 'function'
        ) {
            window.PosterramaScreensaver.start();
        }

        // Pick up library changes on displays that stay on for weeks
        if (window.PosterramaCore && window.PosterramaCore.startMediaRefresh) {
            followGamesOnly();
            window.PosterramaCore.startMediaRefresh(async () => {
                const games = isGamesOnly();
                const items = await fetchMediaItems();
                if (!items || !items.length || games !== isGamesOnly()) return false;
                window.PosterramaScreensaver.updateMediaQueue(items);
                return true;
            });
        }
    } catch (_) {
        // Silently fail - screensaver will show error state
    }
}

/**
 * Start as soon as the other scripts have run. They are deferred, so a quick answer of the server
 * can be here before them, while the document already says that it is no longer loading.
 */
export function initScreensaver() {
    if (window.PosterramaCore && window.PosterramaScreensaver) {
        startScreensaver();
    } else {
        document.addEventListener('DOMContentLoaded', startScreensaver, { once: true });
    }
}
