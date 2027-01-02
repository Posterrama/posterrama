// Posterrama Core Utilities
(function () {
    const Core = {};

    Core.fetchConfig = async function fetchConfig(extra = {}) {
        const qs = `nocache=1&_t=${Date.now()}`;
        const url = `/get-config?${qs}`;

        // Build headers with device identity if available (for per-device settings override)
        const headers = {
            'Cache-Control': 'no-store',
            Pragma: 'no-cache',
            ...(extra.headers || {}),
        };

        // Add device identity headers if device management is active
        try {
            if (typeof window !== 'undefined' && window.PosterramaDevice) {
                const deviceState = window.PosterramaDevice.getState?.();
                if (deviceState) {
                    if (deviceState.deviceId) headers['X-Device-Id'] = deviceState.deviceId;
                    if (deviceState.installId) headers['X-Install-Id'] = deviceState.installId;
                    if (deviceState.hardwareId) headers['X-Hardware-Id'] = deviceState.hardwareId;
                }
            }
            // Fallback to localStorage for installId if not already set
            if (!headers['X-Install-Id']) {
                const stored = localStorage?.getItem?.('posterrama.installId');
                if (stored) headers['X-Install-Id'] = stored;
            }
            // Before device management has started: the answer is about this screen from the start
            if (!headers['X-Device-Id']) {
                const stored = localStorage?.getItem?.('posterrama.device.id');
                if (stored) headers['X-Device-Id'] = stored;
            }
            // Every question says the same about this screen (mode-redirect.js does it too). Else the
            // server knows it one time and not the next, and it goes from one mode to the other and back.
            if (!headers['X-Hardware-Id']) {
                const stored = localStorage?.getItem?.('posterrama.hardwareId');
                if (stored) headers['X-Hardware-Id'] = stored;
            }
        } catch (_) {
            // Ignore device header injection failures
        }

        const resp = await fetch(url, {
            cache: 'no-store',
            headers,
            ...extra,
        });
        if (!resp.ok) throw new Error('config fetch failed');
        const config = await resp.json();
        // Turned another way: the page starts again, so nothing may go on with this answer
        if (window.PosterramaTurn?.follow(config)) await new Promise(() => {});
        handOverTurn();
        if (followFilmNight(config)) await new Promise(() => {});
        if (followVersion(config)) await new Promise(() => {});
        followFrontRow(config);
        return config;
    };

    // Turned on the screen itself, maybe before it was connected: the server hears it when it can
    let isHandingOver = false;
    async function handOverTurn() {
        const turn = window.PosterramaTurn;
        const own = turn?.chosen?.();
        const { deviceId, deviceSecret } = window.PosterramaDevice?.getState?.() || {};
        if (!own || own.until || isHandingOver || !deviceId || !deviceSecret) return;
        isHandingOver = true;
        try {
            const res = await fetch('/api/devices/own-look', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    deviceId,
                    deviceSecret,
                    set: { displayRotation: own.turn },
                }),
            });
            // Or the owner chooses how the screens look (403)
            if (res.ok || res.status === 403) turn.handOver();
        } catch (_) {
            /* Another time */
        }
        isHandingOver = false;
    }
    Core.handOverTurn = handOverTurn;

    // An evening of film night begins or ends: the page starts again, so that nothing of the
    // evening stays in the settings of this screen, or the other way around. True when it does.
    let filmNight; // Its id, '' without one, undefined until the first answer
    function followFilmNight(config) {
        const now = config?.filmNight?.evening || '';
        const before = filmNight;
        filmNight = now;
        if (before === undefined || before === now || Core.isPreviewMode()) return false;
        if (!/\/(cinema|wallart|screensaver)\b/.test(window.location.pathname)) return false;
        window.location.replace(Core.buildUrlForMode(Core.getActiveMode(config)));
        return true;
    }

    // ----- A newer version -----
    // After an update the server answers with another version than this page was loaded with. The
    // page starts again when nobody notices, and not on all screens at the same moment. Once for
    // each version, so that an old copy in a cache cannot make it go on. True when it does.
    const RELOAD_SPREAD_MS = 4 * 60 * 1000;
    let loadedVersion = null;
    let reloadAt = 0;
    function followVersion(config) {
        const now = config?.version;
        if (!now || Core.isPreviewMode()) return false;
        if (!/\/(cinema|wallart|screensaver)\b/.test(window.location.pathname)) return false;
        if (!loadedVersion) loadedVersion = now;
        if (now === loadedVersion) {
            reloadAt = 0;
            return false;
        }
        if (!reloadAt) reloadAt = Date.now() + 15000 + Math.random() * RELOAD_SPREAD_MS;
        if (Date.now() < reloadAt || isOccupied(config)) return false;
        return startAgainFor(now);
    }

    function startAgainFor(version) {
        try {
            const key = `posterrama.reloaded.${version}`;
            if (sessionStorage.getItem(key)) return false;
            sessionStorage.setItem(key, 'yes');
        } catch (_) {
            return false; // Nowhere to keep that it was done
        }
        window.location.reload();
        return true;
    }

    /** Somebody opens the menu right after an update: its settings are those of the new version */
    Core.followVersionNow = version =>
        !!version && !!loadedVersion && version !== loadedVersion && startAgainFor(version);

    /** Something is on this screen that somebody chose or watches */
    function isOccupied(config) {
        return !!(
            window.__posterramaPaused ||
            window.__posterramaPinned ||
            window.__posterramaPoweredOff || // By hand, that can end with the page
            window.cinemaDisplay?.isOccupied?.() ||
            config.filmNight?.evening ||
            // Such as a vote. A programme can hang there for weeks
            (window.__posterramaInFront && window.__posterramaInFront !== 'the programme') ||
            document.querySelector('#front-row video') ||
            document.querySelector('#pr-welcome-overlay') ||
            Core.isOwnPosterShown()
        );
    }

    // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
    // ----- Posterrama Front Row -----
    // The extras draw in a layer of their own above the page, which goes on below it. Whatever goes
    // wrong in there: the layer goes away and the posters are there.
    let extras = null; // { version, layer, part }
    function dropExtras(error) {
        if (error) console.warn('[Front Row]', error);
        extras?.part?.stop?.();
        extras?.layer.remove();
        if (extras) extras = { version: extras.version, failed: true };
    }
    async function followFrontRow(config) {
        const version = config?.frontRow?.version;
        if (!version) {
            if (extras?.layer) dropExtras();
            extras = null;
            return;
        }
        if (!/\/(cinema|wallart|screensaver)\b/.test(location.pathname)) return;
        // In the preview of the admin only what belongs to the look itself, never a vote or a show
        const wanted = Core.isPreviewMode() ? 'preview' : 'start';
        if (extras?.version === version && !extras.tries) {
            try {
                extras.part?.update?.(config);
            } catch (error) {
                dropExtras(error);
            }
            return;
        }
        if (extras?.layer) dropExtras();
        const tries = extras?.version === version ? extras.tries : 0;
        const layer = document.createElement('div');
        layer.id = 'front-row';
        layer.style.cssText = 'position:fixed;inset:0;z-index:20000;pointer-events:none';
        const mine = (extras = { version, layer });
        let start;
        try {
            // Under another address, as a browser can remember that the first one did not work
            const again = tries ? `&try=${tries}` : '';
            ({ [wanted]: start } = await import(
                `/front-row/display.js?v=${encodeURIComponent(version)}${again}`
            ));
        } catch (error) {
            console.warn('[Front Row] Not loaded', error);
            // The network, or a server that starts: once more with the next look at the settings
            if (extras === mine) extras = { version, tries: tries + 1 };
            return;
        }
        if (extras !== mine || !start) return;
        try {
            document.body.appendChild(layer);
            extras.part = start({ layer, config, fail: dropExtras });
        } catch (error) {
            if (extras === mine) dropExtras(error);
        }
    }
    window.addEventListener?.('error', event => {
        if (/\/front-row\//.test(event.filename || '')) dropExtras(event.error || event.message);
    });
    window.addEventListener?.('unhandledrejection', event => {
        if (/\/front-row\//.test(event.reason?.stack || '')) dropExtras(event.reason);
    });
    // <<< Front Row

    // ----- Waiting for the server -----
    const WAITING_TEXT = 'Waiting for Posterrama';
    let waitingText = WAITING_TEXT;
    let waiting = 0;

    // One quiet line at the bottom of the screen, for as long as something is waiting
    function showWaiting() {
        document.body.classList.toggle('is-waiting', waiting > 0);
        let line = document.getElementById('posterrama-waiting');
        if (!waiting) return line && line.remove();
        if (!line) {
            line = document.createElement('div');
            line.id = 'posterrama-waiting';
            line.setAttribute('role', 'status');
            line.style.cssText =
                'position:fixed;left:0;right:0;bottom:6vh;z-index:9000;padding:0 5vw;' +
                'text-align:center;pointer-events:none;color:rgba(255,255,255,.5);' +
                'font:500 max(16px,2.2vmin)/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
            document.body.appendChild(line);
        }
        if (line.textContent !== waitingText) line.textContent = waitingText;
    }

    // Resolves when the time is over, or earlier when the network returns
    function pause(ms) {
        return new Promise(resolve => {
            const done = () => {
                clearTimeout(timer);
                window.removeEventListener('online', done);
                resolve(null);
            };
            const timer = setTimeout(done, ms);
            window.addEventListener('online', done);
        });
    }

    /**
     * Repeat `attempt` until the server gives an answer. A display has nobody to reload it, so
     * this never gives up. Says that it is waiting after ten seconds.
     * @param {() => Promise<any>} attempt - Resolves to null or fails when there is no answer yet
     */
    Core.waitForServer = async function waitForServer(attempt) {
        let shown = false;
        const show = () => {
            if (!shown) waiting++;
            shown = true;
            showWaiting();
        };
        const timer = setTimeout(show, 10000);
        try {
            for (let i = 0; ; i++) {
                waitingText = WAITING_TEXT;
                // A connection to a server that was switched off can hang for minutes
                const answer = await Promise.race([
                    Promise.resolve()
                        .then(attempt)
                        .catch(() => null),
                    pause(Math.min(30000 * Math.pow(2, i), 300000)),
                ]);
                if (answer !== null && answer !== undefined) return answer;
                if (shown) showWaiting();
                await pause(Math.min(1000 * Math.pow(2, i), 15000) * (0.8 + 0.4 * Math.random()));
            }
        } finally {
            clearTimeout(timer);
            if (shown) waiting--;
            showWaiting();
        }
    };

    /**
     * The media in an answer of the server: a list, which can be empty. Or null when the answer
     * says nothing about the library, as it is still being read or something else is wrong.
     * @param {Response} res
     */
    Core.readMedia = async function readMedia(res) {
        const data = await res.json().catch(() => null);
        if (res.status === 202) waitingText = 'Your library is being read. This takes a moment.';
        // The server itself is fine, but could not reach the library
        if (data && data.status === 'failed') return [];
        if ([202, 408, 429, 502, 503, 504].includes(res.status)) return null;
        if (!res.ok) return [];
        if (Array.isArray(data)) return data;
        return data && Array.isArray(data.results) ? data.results : null;
    };

    /**
     * Nothing to show any more: on to the page that says so and looks again, as when a display
     * starts. Not in the preview, where the next change can bring posters.
     */
    Core.leaveWithoutMedia = function leaveWithoutMedia() {
        if (!Core.isPreviewMode()) window.location.replace('/no-media.html');
    };

    // ----- Keep the screen on -----
    // Browsers only offer this on a secure address (https or localhost). They end it when the page
    // is hidden, and may refuse it, for instance to save the battery; then nothing changes.
    // While the picture is off, by the clock or by hand, the TV itself may go to sleep too.
    let wakeLock = null;
    const wantsAwake = () =>
        document.visibilityState === 'visible' &&
        !window.__posterramaPoweredOff &&
        !Core.isPreviewMode();
    function letSleep() {
        wakeLock?.release?.().catch(() => {});
        wakeLock = null;
    }
    async function keepScreenOn() {
        if (!wantsAwake()) return letSleep();
        if (wakeLock && !wakeLock.released) return;
        try {
            const lock = await navigator.wakeLock?.request('screen');
            if (wakeLock && wakeLock !== lock) letSleep();
            wakeLock = lock || null;
            // Turned off while the browser was still answering
            if (!wantsAwake()) letSleep();
        } catch (_) {
            /* the screen follows the settings of the device */
        }
    }
    if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('DOMContentLoaded', () => {
            if (!['cinema', 'screensaver', 'wallart'].includes(document.body.dataset.mode)) return;
            document.addEventListener('visibilitychange', keepScreenOn);
            // Whether it is off is in window.__posterramaPoweredOff by then
            window.addEventListener('posterrama:power', keepScreenOn);
            keepScreenOn();
        });
    }

    // ----- Images -----
    // A few widths only, so that the caches of the server and the browser stay small
    const IMAGE_WIDTHS = [240, 360, 480, 720, 1080, 1440, 1920, 2560, 3840];

    /**
     * The address of an image that is just large enough for the place where it is shown.
     * Only the own server can deliver other sizes; other addresses stay as they are.
     * @param {string} url
     * @param {number} width - Width on the page in CSS pixels
     * @param {number} [height] - Height it has to cover, for anything else than a 2:3 poster
     */
    Core.sizedImage = function sizedImage(url, width, height) {
        const isSized =
            /^\/image\?(.*&)?server=/.test(url || '') ||
            /^\/(local-posterpack\?|local-media\/)/.test(url || '');
        if (!isSized) return url;
        if (/[?&]width=/.test(url) || !(width > 0)) return url;
        // The TV app makes the page a few dots larger than the screen. Nobody sees that little too
        // few, and the next width costs a TV nearly twice the memory.
        const dots = Math.floor(width * (window.devicePixelRatio || 1) * 0.985);
        const step = IMAGE_WIDTHS.find(w => w >= dots);
        if (!step) return url;
        const asked = `${url}${url.includes('?') ? '&' : '?'}width=${step}`;
        if (!height) return asked;
        const high = Math.ceil((step * height) / width);
        return high > 4000 ? url : `${asked}&height=${high}`;
    };

    /**
     * Resolves to the image once it can be shown at once, and to false when it cannot be loaded.
     * @param {string} url
     * @param {AbortSignal} [signal] - To stop waiting
     */
    Core.loadImage = async function loadImage(url, signal) {
        try {
            // Without the image the server sends a replacement, which looks fine to an <img>
            if (/^\/image\?/.test(url)) {
                const res = await fetch(url, { signal });
                if (!res.ok || /fallback-poster/.test(res.url)) return false;
                await res.blob();
            }
            return await new Promise(resolve => {
                const img = new Image();
                if (signal) signal.addEventListener('abort', () => resolve(false));
                img.onload = () => resolve(img);
                img.onerror = () => resolve(false);
                img.src = url;
            });
        } catch (_) {
            return false;
        }
    };

    /**
     * A rating on a scale of 10 with one decimal, or '' without a usable one
     * @param {number|string} value - Out of 10, or out of 100 for games
     */
    Core.formatRating = function formatRating(value) {
        const rating = parseFloat(value);
        if (!(rating > 0)) return '';
        return (rating > 10 ? rating / 10 : rating).toFixed(1);
    };

    // Marks the body while somebody uses a mouse or touches the screen, so that buttons can stay
    // hidden on an unattended display
    Core.trackPointer = function trackPointer() {
        if (typeof document === 'undefined' || !document.addEventListener) return;
        let timer = null;
        let last = '';
        const onPointer = event => {
            // Browsers also send mousemove when the page changes under a mouse that lies still
            if (event.type === 'mousemove') {
                const position = `${event.screenX},${event.screenY}`;
                if (position === last) return;
                last = position;
            }
            if (!document.body) return;
            document.body.classList.add('pointer-active');
            clearTimeout(timer);
            timer = setTimeout(() => document.body.classList.remove('pointer-active'), 2500);
        };
        document.addEventListener('mousemove', onPointer, { passive: true });
        document.addEventListener('touchstart', onPointer, { passive: true });
    };
    Core.trackPointer();

    // The version of this script, for files that are loaded later. A new address for every load
    // would fill the offline storage of the browser with copies.
    Core.fileVersion = function fileVersion() {
        const own = document.querySelector('script[src*="core.js"]');
        return /\?.*$/.exec(own?.getAttribute('src') || '')?.[0] || '';
    };

    Core.loadPromoOverlay = function loadPromoOverlay(cfg) {
        // Only load promo overlay if config flag is set (typically on port 4001 promo site)
        if (!cfg || cfg.promoBoxEnabled !== true) return;
        if (window.__promoBoxInjected) return; // Already loaded

        console.debug('[Core] Loading promo box overlay');

        // Load CSS
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/promo/promo-box.css' + Core.fileVersion();
        document.head.appendChild(link);

        // Load JS
        const script = document.createElement('script');
        script.src = '/promo/promo-box-overlay.js' + Core.fileVersion();
        script.async = true;
        document.body.appendChild(script);
    };

    Core.getActiveMode = function getActiveMode(cfg) {
        // First check for explicit mode property (device overrides from MQTT/HA)
        if (cfg?.mode && typeof cfg.mode === 'string') {
            const normalized = String(cfg.mode).toLowerCase();
            if (
                normalized === 'cinema' ||
                normalized === 'wallart' ||
                normalized === 'screensaver'
            ) {
                return normalized;
            }
        }
        // Fall back to legacy boolean flags (admin display settings)
        if (cfg?.cinemaMode === true) return 'cinema';
        if (cfg?.wallartMode?.enabled === true) return 'wallart';
        return 'screensaver';
    };

    Core.buildBasePath = function buildBasePath() {
        // Normalize: collapse multiple slashes
        let p = (window.location.pathname || '/').replace(/\/+/g, '/');
        // Strip trailing slash (except root)
        if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);

        // If we're on an index.html path, step up two segments so mode URLs live next to the base
        // Example: /some/base/index.html -> /some/
        const parts = p.split('/').filter(Boolean); // removes empty segments
        if (parts.length > 0 && parts[parts.length - 1] === 'index.html') {
            parts.pop(); // remove index.html
            if (parts.length > 0) parts.pop(); // remove containing folder (e.g., "base")
            p = '/' + parts.join('/');
        } else {
            // Remove only the last segment (current file or page)
            // Examples: /wallart -> /, /app/wallart -> /app/, /cinema -> /
            const lastSlash = p.lastIndexOf('/');
            if (lastSlash >= 0) {
                p = p.substring(0, lastSlash + 1); // keep up to and including the slash
            }
        }

        // Ensure trailing slash
        if (!p.endsWith('/')) p += '/';
        // Collapse any resulting double slashes
        p = p.replace(/\/+/g, '/');
        return p;
    };

    Core.buildUrlForMode = function buildUrlForMode(mode) {
        const base = Core.buildBasePath();
        const origin = window.location.origin;

        // Determine the target mode segment
        let pathSegment = 'screensaver';
        if (mode === 'cinema') pathSegment = 'cinema';
        else if (mode === 'wallart') pathSegment = 'wallart';

        // Normalize base: ensure it starts and ends with a single slash
        let b = (base || '/').replace(/\/+/g, '/'); // collapse multiple slashes
        if (!b.startsWith('/')) b = '/' + b;
        if (!b.endsWith('/')) b += '/';

        // Remove any leading slashes from segment
        const seg = pathSegment.replace(/^\/+/, '');

        // Build full path: base + segment
        // Example: / + cinema = /cinema, /app/ + cinema = /app/cinema
        let fullPath = b + seg;

        // Ensure fullPath starts with a slash to prevent origin+path concatenation issues
        if (!fullPath.startsWith('/')) fullPath = '/' + fullPath;

        // Build full URL: origin + fullPath
        // Ensure origin has no trailing slash
        const cleanOrigin = origin.replace(/\/$/, '');

        return cleanOrigin + fullPath;
    };

    let lastNavTs = 0;
    Core.navigateToMode = function navigateToMode(mode, opts = {}) {
        const now = Date.now();
        if (now - lastNavTs < 1200) return; // debounce multi-triggers
        lastNavTs = now;
        const url = Core.buildUrlForMode(mode);

        // Debug logging for navigation issues
        console.log(
            '%c[Core.navigateToMode]',
            'background: #9900ff; color: white; padding: 2px 6px;',
            {
                mode,
                builtUrl: url,
                currentOrigin: window.location.origin,
                currentPathname: window.location.pathname,
                currentHref: window.location.href,
            }
        );

        // Validate URL before navigating
        try {
            const parsed = new URL(url);
            if (
                !parsed.hostname ||
                parsed.hostname === 'cinema' ||
                parsed.hostname === 'wallart' ||
                parsed.hostname === 'screensaver'
            ) {
                console.error('[Core.navigateToMode] Invalid URL detected, using fallback', {
                    url,
                    parsed,
                });
                // Fallback: use current origin + mode path
                const fallbackUrl = window.location.origin + '/' + mode;
                console.log('[Core.navigateToMode] Using fallback URL:', fallbackUrl);
                if (opts.replace !== false) return void window.location.replace(fallbackUrl);
                window.location.href = fallbackUrl;
                return;
            }
        } catch (e) {
            console.error('[Core.navigateToMode] URL parse error', { url, error: e.message });
            // Fallback
            const fallbackUrl = window.location.origin + '/' + mode;
            if (opts.replace !== false) return void window.location.replace(fallbackUrl);
            window.location.href = fallbackUrl;
            return;
        }

        if (opts.replace !== false) return void window.location.replace(url);
        window.location.href = url;
    };

    let lastReloadTs = 0;
    Core.throttleReload = function throttleReload(nextUrl) {
        const now = Date.now();
        window.debugLog &&
            window.debugLog('CORE_THROTTLE_RELOAD_CALLED', {
                nextUrl,
                timeSinceLastReload: now - lastReloadTs,
                willReload: now - lastReloadTs >= 8000,
            });
        if (now - lastReloadTs < 8000) return; // prevent rapid reload loops
        lastReloadTs = now;
        window.debugLog && window.debugLog('CORE_THROTTLE_RELOAD_EXECUTING', { nextUrl });
        if (nextUrl) return void window.location.replace(nextUrl);
        window.location.reload();
    };

    Core.bootstrapLogger = function bootstrapLogger() {
        try {
            if (window.logger && typeof window.logger.isDebug === 'function') {
                return true;
            }
        } catch (_) {
            // ignore
        }
        return false;
    };

    // "Coming soon · 15 January" for a title that is on its way, or "New season · 15 January",
    // otherwise an empty text
    Core.comingSoonText = function comingSoonText(item) {
        if (!item?.comingSoon || !item.releaseDate) return '';
        // Films have a day, which is the same everywhere; episodes have a moment
        const isDay = item.releaseDate.length === 10;
        const date = new Date(item.releaseDate);
        const now = new Date();
        const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
        if (Number.isNaN(date.getTime()) || date < (isDay ? today : now)) return '';
        const year = isDay ? date.getUTCFullYear() : date.getFullYear();
        const words = date.toLocaleDateString(undefined, {
            day: 'numeric',
            month: 'long',
            ...(year !== now.getFullYear() && { year: 'numeric' }),
            ...(isDay && { timeZone: 'UTC' }),
        });
        const isNewSeason = item.releaseSeason > 1 && item.releaseEpisode === 1;
        return `${isNewSeason ? 'New season' : 'Coming soon'} · ${words}`;
    };

    // Detect if running in preview mode (iframe embed in admin)
    Core.isPreviewMode = function isPreviewMode() {
        try {
            // Check for ?preview=1 in URL (most reliable)
            const params = new URLSearchParams(window.location.search);
            if (params.get('preview') === '1') {
                return true;
            }

            // Also check if running in iframe (secondary check)
            try {
                if (window.self !== window.top && !window.PosterramaTurn?.inside) {
                    return true;
                }
            } catch (e) {
                // If we get a security error, we're definitely in a cross-origin iframe
                return true;
            }
        } catch (_) {
            /* ignore outer try errors */
        }
        return false;
    };

    // Key-order independent JSON, used to compare config values
    function stableStringify(value) {
        if (value === undefined) return 'undefined';
        return JSON.stringify(value, (_key, v) => {
            if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
            const sorted = {};
            Object.keys(v)
                .sort()
                .forEach(k => {
                    sorted[k] = v[k];
                });
            return sorted;
        });
    }

    // True when any key in `next` differs from the same key in `current`
    Core.hasConfigChanged = function hasConfigChanged(current, next) {
        if (!next || typeof next !== 'object') return false;
        if (!current || typeof current !== 'object') return true;
        return Object.keys(next).some(
            key => stableStringify(current[key]) !== stableStringify(next[key])
        );
    };

    // Until device management has loaded this display's identity, /get-config may answer with the
    // global settings instead of the device's own. Displays without an identity (setup skipped,
    // device management bypassed) must not wait forever, hence the grace period.
    const IDENTITY_GRACE_MS = 30000;
    function isIdentityPending(sinceMs) {
        try {
            const dev = window.PosterramaDevice;
            const state = dev && dev.getState && dev.getState();
            if (!state || state.deviceId) return false;
            let storedId = null;
            let skipped = false;
            try {
                storedId = localStorage.getItem('posterrama.device.id');
                skipped = localStorage.getItem('posterrama-skip-device-setup') === 'true';
            } catch (_) {
                // localStorage not available
            }
            if (storedId) return true;
            return !skipped && Date.now() - sinceMs < IDENTITY_GRACE_MS;
        } catch (_) {
            return false;
        }
    }

    // Stable identity for a media item
    function mediaKey(item) {
        if (!item) return '';
        return String(item.key || item.id || `${item.title}|${item.year}|${item.posterUrl}`);
    }

    /**
     * Merge a freshly fetched media list into the list a display is currently rotating through.
     * Known items keep their place (so nothing jumps or repeats early), removed items disappear
     * and new items are spread at random over the part that still has to be shown.
     * @param {Array} current - Items in display order
     * @param {number} index - Index of the item on screen
     * @param {Array} fresh - New list from the server
     * @returns {{items: Array, index: number}} New display order and the index of the current item
     */
    Core.mergeMediaQueue = function mergeMediaQueue(current, index, fresh) {
        const incoming = new Map();
        (Array.isArray(fresh) ? fresh : []).forEach(item => {
            if (item) incoming.set(mediaKey(item), item);
        });
        const items = [];
        let newIndex = -1;
        (Array.isArray(current) ? current : []).forEach((item, i) => {
            const key = mediaKey(item);
            if (incoming.has(key)) {
                items.push(incoming.get(key));
                incoming.delete(key);
            }
            // If the current item was removed this points at the last surviving one before it
            if (i <= index) newIndex = items.length - 1;
        });
        incoming.forEach(item => {
            const from = newIndex + 1;
            const at = from + Math.floor(Math.random() * (items.length - from + 1));
            items.splice(at, 0, item);
        });
        return { items, index: newIndex };
    };

    const MEDIA_REFRESH_MIN_MINUTES = 5;
    const MEDIA_REFRESH_MAX_MINUTES = 7 * 24 * 60;
    const MEDIA_REFRESH_RETRY_MS = 2 * 60 * 1000;

    // Delay until the next media refresh, or 0 when refreshing is disabled. Up to 20% is added at
    // random so many displays that booted together do not all hit the server at the same moment.
    Core.getMediaRefreshDelay = function getMediaRefreshDelay(cfg, random = Math.random) {
        const raw = cfg ? cfg.backgroundRefreshMinutes : undefined;
        const configured = raw === undefined || raw === null || raw === '' ? 60 : Number(raw);
        if (configured === 0) return 0;
        const minutes = Math.min(
            MEDIA_REFRESH_MAX_MINUTES,
            Math.max(MEDIA_REFRESH_MIN_MINUTES, Number.isFinite(configured) ? configured : 60)
        );
        return Math.round(minutes * 60 * 1000 * (1 + random() * 0.2));
    };

    /**
     * Periodically call `refresh` following backgroundRefreshMinutes.
     * @param {() => Promise<boolean>} refresh - Resolves to false when it should be retried soon
     */
    let mediaRefreshTimer = null;
    let refreshMediaIn = null;
    Core.startMediaRefresh = function startMediaRefresh(refresh) {
        if (Core.isPreviewMode()) return;
        if (mediaRefreshTimer) clearTimeout(mediaRefreshTimer);
        const schedule = (retry, soon = 0) => {
            const delay = Core.getMediaRefreshDelay(window.appConfig);
            // Disabled: look again later, the setting can change while the display is running
            const wait =
                soon ||
                (retry
                    ? MEDIA_REFRESH_RETRY_MS * (1 + Math.random())
                    : delay || MEDIA_REFRESH_MIN_MINUTES * 60 * 1000);
            clearTimeout(mediaRefreshTimer);
            const timer = setTimeout(async () => {
                let ok = true;
                // Dark: the present posters do until the screen is on again
                if ((soon || retry || delay) && !window.__posterramaPoweredOff) {
                    try {
                        ok = (await refresh()) !== false;
                    } catch (_) {
                        ok = false;
                    }
                }
                // Unless other titles were announced in the meantime
                if (mediaRefreshTimer === timer) schedule(!ok);
            }, wait);
            mediaRefreshTimer = timer;
        };
        schedule(false);
        refreshMediaIn = ms => schedule(false, ms);
    };

    /** The server has other titles: get them now, spread over a few seconds for many displays. */
    Core.refreshMediaSoon = function refreshMediaSoon() {
        if (refreshMediaIn) refreshMediaIn(500 + Math.random() * 4500);
    };

    // ===== Always another poster on every screen (syncEnabled: 'different') =====
    // Every screen chooses for itself. All of them divide the titles in the same way, by the clock,
    // so each has titles of its own and goes on without the server. With its heartbeat a screen
    // tells what it shows and hears what the others show. That is for few titles, for a poster that
    // stays (pinned, paused), and for screens that come and go.
    const TITLE_MOVES_MS = 2 * 60 * 60 * 1000; // After this long a title goes to another screen
    const JUST_LEFT_MS = 5000; // A poster can still be fading out, or waiting for the next
    const IN_TOUCH_MS = 45000; // Two heartbeats
    const SAME_MOMENT_MS = 500;
    let otherScreens = null; // The last answer of the server
    let showing = null; // Mark of what this screen shows, or is about to show
    let shownBefore = null; // And what was there before that
    let notBack = null; // Not that one again, when another screen had the next one first
    let page = null; // How the page of this screen works, see apart.join()
    let choices = []; // Marks of the titles this screen can show
    let beatSoon = null;
    let whenHeard = null;

    const isApart = () => window.appConfig?.syncEnabled === 'different' && !Core.isPreviewMode();

    // FNV-1a with a final mix, so that similar texts end up far apart
    function hashOf(text) {
        let h = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) {
            h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
        }
        h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
        return (h ^ (h >>> 13)) >>> 0;
    }

    Core.hashOf = hashOf;

    /** The same film from two libraries is the same poster */
    const markOf = item =>
        hashOf(
            item.title && !item.ownPoster
                ? `${item.title}|${item.year || ''}`.toLowerCase()
                : mediaKey(item)
        ).toString(36);

    /** Which titles this screen can show, in a word for the others */
    function takes() {
        const { wallartMode = {}, cinema } = window.appConfig || {};
        const mode = document.body.dataset.mode;
        if (wallartMode.gamesOnly === true) return 'games';
        if (mode === 'wallart' && wallartMode.musicMode?.enabled) return 'music';
        return mode === 'cinema' ? `cinema:${cinema?.titles || ''}` : mode;
    }

    function canShow(other, item) {
        const [kind, titles] = String(other.takes || '').split(':');
        const type = String(item.type || '').toLowerCase();
        const isGame = type === 'game' || (item.source || item.serverType) === 'romm';
        if ((kind === 'games') !== isGame) return false;
        // An album that is on its way also comes where one title has the screen
        const isForAll = item.comingSoon && ['cinema', 'screensaver'].includes(kind);
        if ((kind === 'music') !== (type === 'music') && !(type === 'music' && isForAll))
            return false;
        if (kind !== 'cinema' && item.isMotionPoster) return false;
        return !titles || !!item.comingSoon === (titles === 'coming');
    }

    /** Whether a title belongs to this screen at a moment (time of the server) */
    function isMine(item, mark, at) {
        // Not all titles move at the same time
        const turn = Math.floor((at + (hashOf(mark) % TITLE_MOVES_MS)) / TITLE_MOVES_MS);
        const rank = id => hashOf(`${turn}:${id}:${mark}`);
        const mine = rank(otherScreens.me);
        return !otherScreens.screens.some(other => {
            const theirs = rank(other.id);
            const isAhead = theirs > mine || (theirs === mine && other.id > otherScreens.me);
            return isAhead && canShow(other, item);
        });
    }

    function tellOthers() {
        clearTimeout(beatSoon);
        beatSoon = setTimeout(() => window.PosterramaDevice?.beat?.(), 30);
    }

    // Chosen while the screen is on: not only at the next heartbeat
    window.addEventListener?.('settingsUpdated', () => {
        if (!isApart()) otherScreens = null;
        else if (!otherScreens && page) tellOthers();
    });

    Core.apart = {
        /**
         * A page that shows one title at a time, or one large one, takes part
         * @param {Object|null} how - null when it does not any more
         * @param {() => boolean} how.stays - Whether its poster has to stay: pinned, paused, playing
         * @param {() => number} how.every - Milliseconds until the next one
         * @param {() => void} how.next - Show another one now
         */
        join(how) {
            page = how;
            if (!how) showing = null;
        },

        /** Whether this screen knows what the others show, and keeps away from that */
        isOn: () => isApart() && !!otherScreens,

        /**
         * Where in a list the next title is. Without this setting simply at `start`.
         * @param {Array} items - In the order in which they are shown
         * @param {number} start - The one whose turn it is
         * @param {number} step - 1 forward, -1 back
         * @param {(item: any) => boolean} [usable] - Which of them can be shown
         */
        pick(items, start, step = 1, usable = () => true) {
            if (!Core.apart.isOn()) return start;
            const marks = items.map(item => (item && usable(item) ? markOf(item) : null));
            choices = marks.filter(Boolean);
            const now = Date.now() + otherScreens.ahead;
            // It has to be of this screen until the next one comes
            const until = now + Math.min(Math.max(0, page?.every() || 0), TITLE_MOVES_MS);
            const { taken, left, gone } = shownElsewhere(now);
            // With only a few of its own, titles that no other screen shows now do as well
            const enough = Date.now() - otherScreens.at < IN_TOUCH_MS ? 5 : 1;
            let count = 0;
            const first = {};
            for (let i = 0; i < items.length; i++) {
                const at = (((start + i * step) % items.length) + items.length) % items.length;
                const mark = marks[at];
                if (!mark || mark === showing) continue;
                const kind = taken.has(mark)
                    ? 'taken'
                    : left.has(mark) || mark === notBack
                      ? 'left'
                      : gone.has(mark)
                        ? 'gone'
                        : 'free';
                if (first[kind] === undefined) first[kind] = at;
                if (kind !== 'free') continue;
                if (!isMine(items[at], mark, now) || !isMine(items[at], mark, until)) continue;
                if (!count++) first.mine = at;
                if (count === enough) return first.mine;
            }
            // Fewer titles than screens: better the same poster than none
            return first.free ?? first.gone ?? first.left ?? first.taken ?? start;
        },

        /** This title comes now. The others hear it before it is on the screen. */
        claim(item) {
            const mark = item ? markOf(item) : null;
            if (mark === showing) return;
            shownBefore = showing;
            showing = mark;
            if (isApart()) tellOthers();
        },

        /** Whether another screen shows this one now */
        isTaken: item =>
            Core.apart.isOn() &&
            shownElsewhere(Date.now() + otherScreens.ahead).taken.has(markOf(item)),

        /** What goes along with the heartbeat; null when this screen does not take part */
        status: () =>
            isApart() && (page || whenHeard)
                ? { shows: showing, takes: takes(), stays: page?.stays() === true }
                : null,

        /** The server tells what the other screens show */
        heard(answer) {
            if (!isApart() || !answer?.me || !Array.isArray(answer.screens)) return;
            otherScreens = { ...answer, ahead: answer.now - Date.now(), at: Date.now() };
            whenHeard?.();
            // Two screens chose the same one at the same moment: the last one takes another
            if (!showing || answer.shows !== showing) return;
            if (!page || page.stays() || window.__posterramaPoweredOff) return;
            // At about the same moment it is a draw that both screens make in the same way, so that
            // with few titles it is not the same one that waits every time
            const draw = (id, since) => `${hashOf(`${id}:${showing}:${since}`)}:${id}`;
            const isFirst = other =>
                other.stays ||
                (Math.abs(other.since - answer.since) < SAME_MOMENT_MS
                    ? draw(other.id, Math.min(other.since, answer.since)) <
                      draw(answer.me, Math.min(other.since, answer.since))
                    : other.since < answer.since);
            const present = answer.screens.filter(other => !other.gone);
            if (!present.some(other => other.shows === showing && isFirst(other))) return;
            // Unless there are too few titles for all screens
            const { taken } = shownElsewhere(answer.now);
            const all = new Set(choices);
            const isFree = mark => mark !== showing && !taken.has(mark);
            // Not known yet when this was chosen just now
            if (all.size && (all.size <= present.length + 1 || ![...all].some(isFree))) return;
            notBack = shownBefore;
            page.next();
            notBack = null;
        },

        /** The server does not answer: what the others show is old news, until it does */
        lost() {
            if (otherScreens) otherScreens.at = 0;
        },

        /** Before the first poster: wait for the others, but not for long */
        ready() {
            let isKnown = false; // A screen that is not connected goes its own way
            try {
                isKnown = !!localStorage.getItem('posterrama.device.id');
            } catch (_) {
                // localStorage not available
            }
            if (!isApart() || otherScreens || !isKnown) return Promise.resolve();
            return new Promise(resolve => {
                const ask = setInterval(() => {
                    if (window.PosterramaDevice?.bypass) return done();
                    if (!window.PosterramaDevice?.getState?.()?.deviceId) return;
                    clearInterval(ask);
                    window.PosterramaDevice.beat();
                }, 50);
                const done = () => {
                    clearInterval(ask);
                    clearTimeout(timer);
                    whenHeard = null;
                    resolve();
                };
                const timer = setTimeout(done, 1500);
                whenHeard = done;
            });
        },
    };

    /** Marks of the posters on other screens: now, until just before, and on screens out of reach */
    function shownElsewhere(now) {
        const taken = new Set();
        const left = new Set();
        const gone = new Set();
        for (const other of otherScreens.screens) {
            (other.gone ? gone : taken).add(other.shows);
            if (now - other.since < JUST_LEFT_MS) left.add(other.was);
        }
        return { taken, left, gone };
    }

    // ===== Own posters: a picture of the owner once every so many titles =====
    // They come with /get-config and are never in the media list, which every page shuffles in its
    // own way. The pages ask here, each time they are about to show another title.
    let titlesShown = 0; // Since the last own poster
    let nextInTurn = 0;
    let wallTitles = null;
    let ownPosterLayer = null;

    /** What to show, or null when there is nothing to show between the titles */
    function ownPosterSettings() {
        const { enabled, every, order, pictures } = window.appConfig?.ownPosters || {};
        if (enabled !== true || !(every > 1) || !pictures?.length) return null;
        return {
            every,
            random: order === 'random',
            items: pictures.map(({ title, url }) => ({
                id: `own:${url.split('?')[0]}`,
                title,
                type: 'own',
                posterUrl: url,
                ownPoster: true,
            })),
        };
    }

    /** The next one that is not in `shown` (addresses), if there is one */
    function pickOwnPoster({ random, items }, shown = []) {
        const free = items.filter(item => !shown.includes(item.posterUrl));
        if (!free.length) return null;
        if (random) return free[Math.floor(Math.random() * free.length)];
        while (shown.includes(items[nextInTurn % items.length].posterUrl)) nextInTurn++;
        return items[nextInTurn++ % items.length];
    }

    /** For a page with one title at a time: the own poster to show now, or null for a title */
    Core.nextOwnPoster = function nextOwnPoster() {
        const settings = ownPosterSettings();
        if (settings && titlesShown >= settings.every) {
            // Not the same one twice in a row, when there are more
            const last = settings.random && settings.items.length > 1 ? [ownPosterLayer?.last] : [];
            const taken = settings.items.filter(Core.apart.isTaken).map(item => item.posterUrl);
            const own = pickOwnPoster(settings, [...last, ...taken]);
            // On another screen now: first another title
            if (!own && taken.length) return null;
            titlesShown = 0;
            return own;
        }
        titlesShown = settings ? titlesShown + 1 : 0;
        return null;
    };

    /** The own poster that every synced screen shows in this time slot, or null for a title */
    Core.ownPosterAt = function ownPosterAt(slot) {
        const settings = ownPosterSettings();
        if (!settings || slot % (settings.every + 1) !== settings.every) return null;
        const { items, random } = settings;
        const turn = Math.floor(slot / (settings.every + 1));
        // The same order on every screen, without talking to each other
        const at = random ? Math.floor(Math.abs(Math.sin(turn * 12.9898) * 43758.5453)) : turn;
        return items[at % items.length];
    };

    /**
     * For a wall: the own poster for the next tile, or null for a title. At most one for every so
     * many tiles, and none that is on the wall already.
     * @param {Iterable<string|{posterUrl: string}>} onWall - What is on the wall now
     */
    Core.ownPosterForWall = function ownPosterForWall(onWall) {
        const settings = ownPosterSettings();
        if (!settings) {
            wallTitles = null;
            return null;
        }
        const { every, items } = settings;
        // Not always at the same place after a start
        if (wallTitles === null) wallTitles = Math.floor(Math.random() * every);
        if (wallTitles >= every) {
            const shown = [...onWall].map(one => one?.posterUrl || one);
            const own = shown.filter(url => items.some(item => item.posterUrl === url));
            const room = own.length < Math.max(1, Math.floor(shown.length / every));
            const item = room ? pickOwnPoster(settings, own) : null;
            if (item) {
                wallTitles = 0;
                return item;
            }
        }
        wallTitles++;
        return null;
    };

    /**
     * Show an own poster over everything of the page: the whole picture, whatever its shape
     * @param {{title: string, posterUrl: string}} item
     * @param {() => boolean} wanted - Whether it still has to be shown once it is loaded
     * @returns {Promise<boolean>} False when the picture cannot be loaded
     */
    Core.showOwnPoster = async function showOwnPoster(item, wanted = () => true) {
        const picture = new Image();
        const loaded = await new Promise(resolve => {
            const timer = setTimeout(() => resolve(false), 30000);
            const done = ok => {
                clearTimeout(timer);
                resolve(ok);
            };
            picture.onload = () => done(true);
            picture.onerror = () => done(false);
            picture.src = item.posterUrl;
        });
        if (!loaded || !wanted()) return loaded;

        const before = ownPosterLayer?.node;
        const layer = document.createElement('div');
        layer.className = 'own-poster';
        // Above the poster, the texts and the clock; below the buttons, messages and codes
        const level = document.body.dataset.mode === 'cinema' ? 300 : 15;
        layer.style.cssText = `position: fixed; inset: 0; z-index: ${level}; overflow: hidden;
            background: #000; opacity: 0; transition: opacity 1s ease;`;
        const behind = picture.cloneNode();
        behind.alt = '';
        behind.style.cssText = `position: absolute; inset: -5%; width: 110%; height: 110%;
            object-fit: cover; filter: blur(40px) brightness(0.45);`;
        picture.alt = item.title;
        picture.style.cssText = `position: absolute; inset: 0; width: 100%; height: 100%;
            object-fit: contain;`;
        layer.append(behind, picture);
        document.body.appendChild(layer);
        void layer.offsetWidth; // So that it fades in
        layer.style.opacity = '1';
        ownPosterLayer = { node: layer, last: item.posterUrl, shown: true };
        if (before) setTimeout(() => before.remove(), 1100);
        return true;
    };

    /** The next title is there: let it come through */
    Core.hideOwnPoster = function hideOwnPoster() {
        if (!ownPosterLayer?.shown) return;
        const { node } = ownPosterLayer;
        ownPosterLayer = { ...ownPosterLayer, node: null, shown: false };
        node.style.opacity = '0';
        setTimeout(() => node.remove(), 1100);
    };

    Core.isOwnPosterShown = () => ownPosterLayer?.shown === true;

    // Start a lightweight poll that keeps the page in the correct mode and picks up new settings
    // Options: { currentMode: 'cinema'|'wallart'|'screensaver', intervalMs?: number }
    Core.startAutoExitPoll = function startAutoExitPoll(opts = {}) {
        // Skip auto-exit in preview mode to avoid navigation loops
        const inPreview = Core.isPreviewMode();
        if (inPreview) {
            window.debugLog && window.debugLog('AUTO_EXIT_SKIP_PREVIEW', {});
            return;
        }

        try {
            const currentMode = String(opts.currentMode || '').toLowerCase();
            const baseInterval = Math.max(5000, Number(opts.intervalMs || 15000));
            const pollStartedAt = Date.now();
            if (window.__autoExitTimer) {
                window.debugLog && window.debugLog('AUTO_EXIT_CLEAR_EXISTING', {});
                clearInterval(window.__autoExitTimer);
            }

            window.debugLog &&
                window.debugLog('AUTO_EXIT_SETUP', { currentMode, intervalMs: baseInterval });

            const tick = async () => {
                try {
                    // Skip tick if tab is not visible (prevents multi-tab navigation loops)
                    if (document.hidden || document.visibilityState === 'hidden') {
                        window.debugLog &&
                            window.debugLog('AUTO_EXIT_SKIP_HIDDEN', { currentMode });
                        return;
                    }

                    // Skip tick if page recently navigated (prevent rapid redirect loops)
                    const timeSinceNav = Date.now() - (window.__lastAutoExitNav || 0);
                    if (timeSinceNav < 5000) {
                        window.debugLog &&
                            window.debugLog('AUTO_EXIT_SKIP_RECENT_NAV', {
                                currentMode,
                                timeSinceNav,
                            });
                        return;
                    }

                    if (isIdentityPending(pollStartedAt)) {
                        window.debugLog && window.debugLog('AUTO_EXIT_SKIP_UNREGISTERED', {});
                        return;
                    }

                    window.debugLog && window.debugLog('AUTO_EXIT_TICK', { currentMode });
                    const cfg = await Core.fetchConfig();

                    // Update window.appConfig with fresh config from server
                    // This ensures device-specific settings overrides are applied.
                    // An unchanged config is not dispatched: display modules may rebuild on it.
                    if (Core.hasConfigChanged(window.appConfig, cfg)) {
                        if (typeof window.appConfig === 'object' && window.appConfig !== null) {
                            // Merge fresh config into existing appConfig
                            Object.assign(window.appConfig, cfg);
                        } else {
                            window.appConfig = cfg;
                        }

                        // Dispatch settingsUpdated event so display modules can react
                        try {
                            const event = new CustomEvent('settingsUpdated', {
                                detail: { settings: cfg },
                            });
                            window.dispatchEvent(event);
                        } catch (_) {
                            // Ignore event dispatch errors
                        }
                    }

                    const target = Core.getActiveMode(cfg);

                    window.debugLog &&
                        window.debugLog('AUTO_EXIT_CHECK', {
                            currentMode,
                            targetMode: target,
                            willNavigate: target && currentMode && target !== currentMode,
                        });
                    if (target && currentMode && target !== currentMode) {
                        window.debugLog &&
                            window.debugLog('AUTO_EXIT_NAVIGATE', {
                                from: currentMode,
                                to: target,
                            });
                        window.__lastAutoExitNav = Date.now(); // Track navigation timestamp
                        Core.navigateToMode(target);
                    }
                } catch (e) {
                    window.debugLog &&
                        window.debugLog('AUTO_EXIT_TICK_ERROR', { error: e.message });
                }
            };

            // First check shortly after load, then at intervals with slight jitter
            // Delay first tick to allow page to stabilize after navigation
            window.debugLog && window.debugLog('AUTO_EXIT_FIRST_TICK', { delayMs: 3000 });
            setTimeout(tick, 3000);
            // The server says that something changed: not wait for the next time
            Core.checkSettings = tick;
            window.__autoExitTimer = setInterval(() => {
                const jitter = Math.floor(Math.random() * 1500);
                setTimeout(tick, jitter);
            }, baseInterval);
        } catch (e) {
            window.debugLog && window.debugLog('AUTO_EXIT_SETUP_ERROR', { error: e.message });
        }
    };

    // Global applySettings function for live configuration updates
    // Used by preview mode, WebSocket commands, and other runtime config changes
    // Deep merge helper for settings
    // Recursively merges source into target without losing nested properties
    function deepMerge(target, source) {
        const result = { ...target };
        for (const key in source) {
            if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
                // Recursively merge nested objects
                result[key] = deepMerge(result[key] || {}, source[key]);
            } else {
                // Direct assignment for primitives and arrays
                result[key] = source[key];
            }
        }
        return result;
    }

    // Define this BEFORE setupPreviewListener so it's available when postMessage arrives
    window.applySettings = function applySettings(newSettings) {
        try {
            window.debugLog &&
                window.debugLog('APPLY_SETTINGS_CALLED', {
                    keys: Object.keys(newSettings),
                    cinemaMode: newSettings.cinemaMode,
                    wallartEnabled: newSettings.wallartMode?.enabled,
                    caller: new Error().stack.split('\n')[2]?.trim(),
                });

            // Merge new settings into existing appConfig using deep merge
            if (typeof window.appConfig === 'object' && window.appConfig !== null) {
                window.appConfig = deepMerge(window.appConfig, newSettings);
            } else {
                window.appConfig = newSettings;
            }

            window.debugLog &&
                window.debugLog('APPLY_SETTINGS_DISPATCH_EVENT', {
                    hasWallartMode: !!newSettings.wallartMode,
                });

            // Trigger a custom event that modules can listen to for live updates
            window.dispatchEvent(
                new CustomEvent('settingsUpdated', {
                    detail: { settings: newSettings },
                })
            );
        } catch (e) {
            console.error('[applySettings] Failed to apply settings:', e);
            window.debugLog && window.debugLog('APPLY_SETTINGS_ERROR', { error: e.message });
        }
    };

    // ----- The menu on the screen itself (screen-menu.js), only loaded for who opens it -----
    const loadMenu = () => import('/screen-menu.js');
    const mayHaveMenu = () =>
        !Core.isPreviewMode() &&
        !!window.appConfig &&
        !window.appConfig.isPublicSite &&
        window.appConfig.screenMenu?.enabled !== false;
    let menu = null;
    // The TV app sends the remote control to an open menu. A page that just began has none, whatever
    // the one before it said last.
    window.posterramaApp?.postMessage('menu:closed');
    Core.screenMenu = {
        /** @returns {Promise<boolean>} Whether it is there */
        async open(place) {
            if (!mayHaveMenu()) return false;
            try {
                menu = await loadMenu();
                await menu.show(place);
                return menu.isOpen();
            } catch (e) {
                console.warn('The menu did not load:', e);
                return false;
            }
        },
        isOffered: mayHaveMenu,
        isOpen: () => !!menu?.isOpen(),
        /** One level up; false when it is closed after that, or was already */
        back: () => !!menu?.back(),
        close: () => menu?.hide(),
    };
    window.addEventListener?.('keydown', event => {
        if (!['m', 'M', 'ContextMenu'].includes(event.key) || event.repeat) return;
        if (event.ctrlKey || event.metaKey || event.altKey || Core.screenMenu.isOpen()) return;
        if (event.target?.closest?.('input, textarea, select, [contenteditable]')) return;
        if (!mayHaveMenu()) return;
        event.preventDefault();
        Core.screenMenu.open();
    });
    // Somebody chose another mode in the menu: there it is again
    (function returnToMenu(tries = 120) {
        let isTurn;
        try {
            const place = sessionStorage.getItem('posterrama.menu');
            if (!place) return;
            isTurn = JSON.parse(place).topic === 'turn';
        } catch (_) {
            return;
        }
        // A screen that is not connected has no number, and can turn its picture all the same
        const isKnown = window.PosterramaDevice?.getState?.()?.deviceId;
        const asks = window.PosterramaTurn?.chosen?.()?.until;
        const isReady = window.appConfig && (isKnown || asks || (isTurn && tries < 108));
        if (!isReady) {
            if (tries) setTimeout(() => returnToMenu(tries - 1), 250);
            return;
        }
        loadMenu()
            .then(one => {
                const place = one.placeToReturn();
                if (place) Core.screenMenu.open(place);
            })
            .catch(() => {
                /* It opens the usual way */
            });
    })();

    // Setup preview mode postMessage listener for live settings updates
    Core.setupPreviewListener = function setupPreviewListener() {
        if (!Core.isPreviewMode()) {
            return;
        }

        // Store preview config override
        window.__previewConfig = null;

        // Cache a "base" config snapshot so partial preview patches don't wipe nested objects.
        // This prevents flashes where cinema/wallart boot with missing nested fields (e.g. pinnedMediaKey).
        let previewBaseConfig = null;
        /** @type {Promise<any> | null} */
        let previewBasePromise = null;

        const getPreviewBaseConfig = async () => {
            if (previewBaseConfig) return previewBaseConfig;
            if (!previewBasePromise) {
                previewBasePromise = (async () => {
                    const cfg = await originalFetchConfig();
                    previewBaseConfig = cfg;
                    return cfg;
                })().finally(() => {
                    previewBasePromise = null;
                });
            }
            return previewBasePromise;
        };

        // Override fetchConfig to return preview config when available
        const originalFetchConfig = Core.fetchConfig;
        Core.fetchConfig = async function (extra = {}) {
            // If we have a preview config override, merge it with the real config
            const realConfig = await originalFetchConfig(extra);
            previewBaseConfig = realConfig;
            if (window.__previewConfig) {
                // Deep-merge preview config on top of real config (don't lose nested fields)
                return deepMerge(realConfig, window.__previewConfig);
            }
            return realConfig;
        };

        window.addEventListener('message', event => {
            try {
                // Security: verify origin matches current window
                if (event.origin !== window.location.origin) {
                    return;
                }

                const data = event.data || {};

                // Handle preview update messages from admin
                if (data.type === 'posterrama.preview.update' && data.payload) {
                    // Store the preview config
                    window.__previewConfig = data.payload;

                    // Apply settings using a deep merge so partial preview patches don't wipe
                    // nested objects. Dispatch the FULL merged config, not just the patch.
                    (async () => {
                        try {
                            const base =
                                typeof window.appConfig === 'object' && window.appConfig !== null
                                    ? window.appConfig
                                    : await getPreviewBaseConfig();

                            const merged = deepMerge(base || {}, data.payload);
                            window.appConfig = merged;

                            window.dispatchEvent(
                                new CustomEvent('settingsUpdated', {
                                    detail: { settings: merged },
                                })
                            );
                        } catch (e) {
                            console.error('[setupPreviewListener] Failed to apply settings:', e);
                            // Last-resort fallback: dispatch patch (better than silence)
                            try {
                                window.dispatchEvent(
                                    new CustomEvent('settingsUpdated', {
                                        detail: { settings: data.payload },
                                    })
                                );
                            } catch (_) {
                                /* ignore */
                            }
                        }
                    })();
                }
            } catch (_) {
                /* ignore malformed messages */
            }
        });
    };

    // Auto-setup preview listener if in preview mode
    if (Core.isPreviewMode()) {
        Core.setupPreviewListener();
    }

    /**
     * Initialize burn-in prevention for OLED/Plasma displays
     * Dynamically loads the burn-in prevention module only when enabled
     * @param {object} config - Application config object (or will fetch if not provided)
     */
    Core.initBurnInPrevention = async function initBurnInPrevention(config) {
        try {
            // Get config if not provided
            const cfg = config || window.appConfig || (await Core.fetchConfig());
            const burnInConfig = cfg?.burnInPrevention;

            // Skip if not enabled
            if (!burnInConfig?.enabled) {
                // It can have been switched off while the display is running
                if (window.PosterramaBurnInPrevention) window.PosterramaBurnInPrevention.destroy();
                return;
            }

            // Check if already loaded
            if (window.PosterramaBurnInPrevention) {
                window.PosterramaBurnInPrevention.init(burnInConfig);
                return;
            }

            // Dynamically load the burn-in prevention script
            const script = document.createElement('script');
            script.src = '/burn-in-prevention.js' + Core.fileVersion();
            script.async = true;

            script.onload = () => {
                try {
                    if (window.PosterramaBurnInPrevention) {
                        window.PosterramaBurnInPrevention.init(burnInConfig);
                        console.log('[Core] Burn-in prevention initialized');
                    }
                } catch (e) {
                    console.warn('[Core] Burn-in prevention init failed:', e);
                }
            };

            script.onerror = () => {
                console.warn('[Core] Failed to load burn-in prevention module');
            };

            document.head.appendChild(script);
        } catch (e) {
            console.warn('[Core] Burn-in prevention setup failed:', e);
        }
    };

    // Apply changed burn-in settings to a display that is already running
    try {
        window.addEventListener('settingsUpdated', () => {
            if (!Core.isPreviewMode()) Core.initBurnInPrevention(window.appConfig || {});
        });
    } catch (_) {
        // ignore missing event support
    }

    // Settings that arrive while running can be those for all screens: ask what holds for this one
    try {
        window.addEventListener('settingsUpdated', event => {
            const turn = event.detail?.settings?.displayRotation;
            if (turn === undefined || Core.isPreviewMode() || !window.PosterramaTurn) return;
            if (turn !== window.PosterramaTurn.now) Core.fetchConfig().catch(() => {});
        });
    } catch (_) {
        // ignore missing event support
    }

    // Expose
    window.PosterramaCore = Core;

    // Listen for config updates via BroadcastChannel (from admin Save Settings)
    // This allows all tabs (screensaver/wallart/cinema) to receive updates without WebSocket
    try {
        if (typeof BroadcastChannel !== 'undefined' && !Core.isPreviewMode()) {
            const configChannel = new BroadcastChannel('posterrama-config');
            configChannel.onmessage = event => {
                try {
                    if (event.data && event.data.type === 'config-updated') {
                        // IMPORTANT:
                        // Do NOT blindly merge the admin patch into appConfig here.
                        // If this browser is a managed device with a profile, the patch would
                        // overwrite profile-derived overrides. Instead, re-fetch /get-config
                        // (which applies per-device/profile merges server-side) and dispatch.
                        (async () => {
                            try {
                                const cfg = await Core.fetchConfig();
                                if (cfg && typeof cfg === 'object') {
                                    if (
                                        typeof window.appConfig === 'object' &&
                                        window.appConfig !== null
                                    ) {
                                        Object.assign(window.appConfig, cfg);
                                    } else {
                                        window.appConfig = cfg;
                                    }

                                    window.dispatchEvent(
                                        new CustomEvent('settingsUpdated', {
                                            detail: { settings: cfg },
                                        })
                                    );
                                    return;
                                }
                            } catch (_) {
                                // Fall back to patch application if fetch fails
                            }

                            // Fallback: best-effort patch merge (legacy behavior)
                            if (!window.appConfig) {
                                window.appConfig = {};
                            }
                            Object.assign(window.appConfig, event.data.settings || {});
                            window.dispatchEvent(
                                new CustomEvent('settingsUpdated', {
                                    detail: { settings: event.data.settings || {} },
                                })
                            );
                        })();
                    }
                } catch (e) {
                    console.error('[Core] BroadcastChannel message handling failed:', e);
                }
            };
        }
    } catch (e) {
        console.warn('[Core] BroadcastChannel setup failed:', e);
    }

    // Lightweight, centralized Service Worker registration
    // Pages that include core.js (cinema, wallart, screensaver) will auto-register.
    // Server stamps /sw.js?v=<version> so we always fetch the latest worker.
    // Skip SW registration in preview mode to avoid conflicts with parent page
    try {
        if (
            'serviceWorker' in navigator &&
            !window.__swRegisteredViaCore &&
            !Core.isPreviewMode()
        ) {
            // Listen for controllerchange so when a new SW takes control we refresh the shell once
            try {
                const sw = navigator.serviceWorker;
                if (
                    sw &&
                    typeof sw.addEventListener === 'function' &&
                    !window.__swCtlChangeHooked
                ) {
                    sw.addEventListener('controllerchange', () => {
                        try {
                            window.debugLog && window.debugLog('SW_CONTROLLERCHANGE_EVENT', {});
                            // Don't auto-reload display modes - they should run continuously
                            // Admin can manually reload if needed
                            const pathname = window.location.pathname;
                            const isDisplayMode =
                                pathname.includes('/wallart') ||
                                pathname.includes('/screensaver') ||
                                pathname.includes('/cinema');
                            if (isDisplayMode) {
                                window.debugLog &&
                                    window.debugLog('SW_CONTROLLERCHANGE_SKIPPED_DISPLAY', {
                                        pathname,
                                    });
                                return;
                            }
                            // Debounced reload to avoid loops
                            Core.throttleReload();
                        } catch (_) {
                            /* ignore */
                        }
                    });
                    window.__swCtlChangeHooked = true;
                }
            } catch (_) {
                /* ignore */
            }
            window.addEventListener('load', () => {
                try {
                    const swUrl = window.__swUrl || '/sw.js';
                    navigator.serviceWorker
                        .register(swUrl)
                        .then(() => {
                            window.__swRegisteredViaCore = true;
                        })
                        .catch(() => {
                            /* silent */
                        });
                } catch (_) {
                    /* ignore */
                }
            });
        }
    } catch (_) {
        /* ignore */
    }
})();
