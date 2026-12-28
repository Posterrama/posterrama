/*
 * Posterrama – Client Device Management (MVP)
 * - Persists deviceId/secret (localStorage MVP)
 * - Registers when missing
 * - Sends heartbeat every 20s and on visibility change
 * - Executes queued core mgmt commands: reload, swUnregister, clearCache
 * - Always enabled (bypass handled via IP allow list + client-side skip flows)
 */

(function () {
    // --- Early preview mode detection -------------------------------------------
    // Skip device management entirely in preview mode (iframe embed in admin)
    try {
        const params = new URLSearchParams(window.location.search);
        const isPreview =
            params.get('preview') === '1' ||
            (window.self !== window.top && !window.PosterramaTurn?.inside);
        if (isPreview) {
            // console.info('[DeviceMgmt] Preview mode detected – skipping initialization.');
            return; // abort IIFE
        }
    } catch (_) {
        // ignore preview detection errors
    }

    // --- Early bypass detection -------------------------------------------------
    // If the server flagged this client as bypassed (IP allow list), skip loading the entire
    // device management subsystem (registration, heartbeats, websockets, overlays).
    // Detection strategies:
    // 1. window.__POSTERRAMA_CONFIG injected by main script with deviceMgmt.bypassActive
    // 2. Fallback fetch to /api/devices/bypass-check (fast, uncached)
    try {
        if (typeof window !== 'undefined') {
            const preCfg = window.__POSTERRAMA_CONFIG;
            if (preCfg && preCfg.deviceMgmt && preCfg.deviceMgmt.bypassActive) {
                console.info('[DeviceMgmt] Bypass active (config flag) – skipping initialization.');
                return; // abort IIFE
            }
        }
    } catch (_) {
        // ignore pre-config inspection errors
    }
    // Ask the server whether this screen is on the bypass list. Resolves to true or false, or to
    // null when the server gives no answer. init() waits for it before it does anything.
    async function askBypass() {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = setTimeout(() => ctrl && ctrl.abort(), 10000);
        try {
            const res = await fetch('/api/devices/bypass-check?_r=' + Date.now().toString(36), {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: ctrl ? ctrl.signal : undefined,
            });
            // Busy, or a proxy in front of a server that is down
            if (res.status >= 500 || res.status === 429) return null;
            if (!res.ok) return false;
            const answer = await res.json();
            return !!(answer && answer.bypass);
        } catch (_) {
            return null;
        } finally {
            clearTimeout(timer);
        }
    }
    let bypassProbe = askBypass(); // Early, so init() has the answer sooner

    const STORAGE_KEYS = {
        id: 'posterrama.device.id',
        secret: 'posterrama.device.secret',
    };

    const state = {
        enabled: false,
        appConfig: null,
        heartbeatTimer: null,
        deviceId: null,
        deviceSecret: null,
        installId: null,
        hardwareId: null,
        ws: null,
        wsTimer: null,
        // registration check dedupe/backoff
        checkCooldownUntil: 0,
        checkInFlight: false,
        // debounced reload for settings changes
        pendingReloadTimer: null,
    };

    // Debounced reload for settings changes
    // Allows multiple rapid settings changes to batch before reloading
    function debouncedReload(delayMs = 2000) {
        // Clear any existing pending reload
        if (state.pendingReloadTimer) {
            clearTimeout(state.pendingReloadTimer);
            state.pendingReloadTimer = null;
        }

        try {
            console.log('[DeviceMgmt] Scheduling debounced reload in', delayMs, 'ms');
        } catch (_) {
            // ignore logging
        }

        // Schedule new reload
        state.pendingReloadTimer = setTimeout(() => {
            state.pendingReloadTimer = null;
            try {
                console.log('[DeviceMgmt] Executing debounced reload');
            } catch (_) {
                // ignore logging
            }
            try {
                safeReload();
            } catch (_) {
                // Fallback to direct reload if safeReload not available
                window.location.reload();
            }
        }, delayMs);
    }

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

    function getStorage() {
        try {
            return window.localStorage;
        } catch (_) {
            /* noop: unable to access localStorage */
            return null;
        }
    }

    // --- IndexedDB-backed identity storage (with localStorage fallback & migration) ---
    async function openIDB() {
        if (!('indexedDB' in window)) throw new Error('no_idb');
        return await new Promise((resolve, reject) => {
            try {
                const req = indexedDB.open('posterrama', 1);
                req.onupgradeneeded = () => {
                    try {
                        const db = req.result;
                        if (!db.objectStoreNames.contains('device')) db.createObjectStore('device');
                    } catch (_) {
                        /* noop: ignore upgrade errors */
                    }
                };
                req.onerror = () => reject(req.error || new Error('idb_open_error'));
                req.onsuccess = () => resolve(req.result);
            } catch (e) {
                reject(e);
            }
        });
    }

    async function idbGetIdentity() {
        try {
            const db = await openIDB();
            return await new Promise(resolve => {
                try {
                    const tx = db.transaction('device', 'readonly');
                    const store = tx.objectStore('device');
                    const req = store.get('identity');
                    req.onsuccess = () => resolve(req.result || null);
                    req.onerror = () => resolve(null);
                } catch (_) {
                    /* noop: unable to retrieve identity */
                    resolve(null);
                }
            });
        } catch (_) {
            /* noop: unable to open IDB */
            return null;
        }
    }

    async function idbSaveIdentity(id, secret) {
        try {
            const db = await openIDB();
            await new Promise((resolve, reject) => {
                try {
                    const tx = db.transaction('device', 'readwrite');
                    const store = tx.objectStore('device');
                    store.put({ id, secret }, 'identity');
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => reject(tx.error || new Error('idb_tx_error'));
                } catch (e) {
                    reject(e);
                }
            });
        } catch (_) {
            /* noop: ignore idb write errors */
        }
    }

    async function idbClearIdentity() {
        try {
            const db = await openIDB();
            await new Promise((resolve, reject) => {
                try {
                    const tx = db.transaction('device', 'readwrite');
                    const store = tx.objectStore('device');
                    store.delete('identity');
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => reject(tx.error || new Error('idb_tx_error'));
                } catch (e) {
                    reject(e);
                }
            });
        } catch (_) {
            /* noop: ignore idb delete errors */
        }
    }
    async function loadIdentityAsync() {
        liveDbg('🔓 [DEBUG] loadIdentityAsync called');
        // Prefer IndexedDB; migrate from localStorage if present there only
        const fromIdb = await idbGetIdentity();
        if (fromIdb && fromIdb.id && fromIdb.secret) {
            liveDbg('  ✅ Loaded from IndexedDB', {
                id: fromIdb.id,
                secretLength: fromIdb.secret?.length,
            });
            return { id: fromIdb.id, secret: fromIdb.secret };
        }
        const store = getStorage();
        if (!store) {
            console.warn('  ⚠️  localStorage unavailable');
            return { id: null, secret: null };
        }
        const id = store.getItem(STORAGE_KEYS.id);
        const secret = store.getItem(STORAGE_KEYS.secret);
        console.log('  📦 localStorage values', { id, secretLength: secret?.length });
        if (id && secret) {
            // Migrate to IDB (best-effort)
            try {
                await idbSaveIdentity(id, secret);
                liveDbg('  ✅ Migrated to IndexedDB');
            } catch (_) {
                /* noop: ignore migration errors */
            }
        }
        return { id, secret };
    }
    async function saveIdentity(id, secret) {
        liveDbg('🔒 [DEBUG] saveIdentity called', { id, secretLength: secret?.length });
        const store = getStorage();
        if (store) {
            try {
                if (id) store.setItem(STORAGE_KEYS.id, id);
                if (secret) store.setItem(STORAGE_KEYS.secret, secret);
                liveDbg('  ✅ localStorage save success');
            } catch (e) {
                console.error('  ❌ localStorage save failed:', e);
            }
        } else {
            console.warn('  ⚠️  localStorage unavailable');
        }
        await idbSaveIdentity(id, secret);
        liveDbg('  ✅ IndexedDB save completed');
    }
    function clearIdentity() {
        const store = getStorage();
        if (store) {
            try {
                store.removeItem(STORAGE_KEYS.id);
                store.removeItem(STORAGE_KEYS.secret);
            } catch (_) {
                // ignore localStorage remove errors
            }
        }
        // Resolves when the stored copy is gone too; only a reload has to wait for it
        return idbClearIdentity();
    }

    function cacheBustUrl(url) {
        const u = new URL(url, window.location.origin);
        u.searchParams.set('_r', Date.now().toString(36));
        return u.toString();
    }

    function getInstallId() {
        const store = getStorage();
        if (!store) return null;
        let iid = store.getItem('posterrama.installId');
        if (!iid) {
            try {
                const rand =
                    typeof crypto !== 'undefined' && crypto.randomUUID
                        ? crypto.randomUUID()
                        : Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
                iid = 'inst-' + rand;
            } catch (_) {
                iid = 'inst-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
            }
            try {
                store.setItem('posterrama.installId', iid);
            } catch (_) {
                // ignore inability to persist installId
            }
        }
        return iid;
    }

    // Best-effort hardwareId across browsers on the same machine:
    // - Combine platform, screen metrics, timezone, language, cpu/mem hints, and touch
    // - Include timezone offset to differentiate DST/locale changes less
    function computeHardwareId() {
        try {
            const nav = navigator || {};
            const scr = window.screen || {};
            const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
            const langs = (nav.languages || []).join(',') || nav.language || '';
            const hints = [
                nav.platform || '',
                (scr.width || 0) + 'x' + (scr.height || 0) + '@' + (window.devicePixelRatio || 1),
                tz,
                langs,
                nav.deviceMemory != null ? nav.deviceMemory + 'gb' : '',
                scr.colorDepth != null ? scr.colorDepth + 'cd' : '',
                scr.pixelDepth != null ? scr.pixelDepth + 'pd' : '',
                nav.maxTouchPoints != null ? nav.maxTouchPoints + 'tp' : '',
                String(new Date().getTimezoneOffset()),
            ].join('|');
            // FNV-1a 32-bit hash
            let hash = 0x811c9dc5;
            for (let i = 0; i < hints.length; i++) {
                hash ^= hints.charCodeAt(i);
                hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
            }
            return 'hw-' + (hash >>> 0).toString(16);
        } catch (_) {
            return null;
        }
    }

    function getHardwareId() {
        const store = getStorage();
        try {
            let hw = store && store.getItem('posterrama.hardwareId');
            if (!hw) {
                hw = computeHardwareId();
                if (store && hw) store.setItem('posterrama.hardwareId', hw);
            }
            return hw;
        } catch (_) {
            return null;
        }
    }

    /** Tells the server which browser this is */
    const idHeaders = () => ({
        'X-Install-Id': state.installId || getInstallId() || '',
        'X-Hardware-Id': state.hardwareId || getHardwareId() || '',
    });

    async function registerIfNeeded() {
        if (state.deviceId && state.deviceSecret) return true;

        // Check if this hardware ID was previously deleted (permanent block)
        try {
            const hardwareId = getHardwareId();
            const wasDeleted =
                localStorage.getItem(`posterrama-device-deleted-${hardwareId}`) === 'true';
            if (wasDeleted) {
                console.log(
                    '[registerIfNeeded] Device was previously deleted, blocking registration'
                );
                state.enabled = false;
                return false;
            }
        } catch (_) {
            /* ignore localStorage errors */
        }

        try {
            state.installId = state.installId || getInstallId();
            state.hardwareId = state.hardwareId || getHardwareId();
            const res = await fetch('/api/devices/register', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Install-Id': state.installId || '',
                    'X-Hardware-Id': state.hardwareId || '',
                },
                body: JSON.stringify({ installId: state.installId, hardwareId: state.hardwareId }),
            });
            if (!res.ok) {
                // Feature disabled or server error — disable client mgmt quietly
                state.enabled = false;
                return false;
            }
            const data = await res.json();
            state.deviceId = data.deviceId;
            state.deviceSecret = data.secret;
            await saveIdentity(state.deviceId, state.deviceSecret);
            return true;
        } catch (e) {
            state.enabled = false;
            return false;
        }
    }

    // Centralized helper to call /api/devices/check politely with 429 backoff
    async function checkRegistrationStatus(deviceId, secret = null) {
        const now = Date.now();
        if (state.checkCooldownUntil && now < state.checkCooldownUntil) {
            return { skipped: true, cooldownMs: state.checkCooldownUntil - now };
        }
        if (state.checkInFlight) {
            return { skipped: true, inFlight: true };
        }
        state.checkInFlight = true;
        try {
            const payload = { deviceId };
            if (secret) payload.secret = secret;

            const res = await fetch('/api/devices/check', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Install-Id': state.installId || getInstallId() || '',
                    'X-Hardware-Id': state.hardwareId || getHardwareId() || '',
                },
                body: JSON.stringify(payload),
            });
            if (res.status === 429) {
                // Back off progressively between 10s-30s
                const base = 10000;
                const jitter = Math.floor(Math.random() * 20000);
                state.checkCooldownUntil = Date.now() + base + jitter;
                return { ok: false, rateLimited: true, retryAt: state.checkCooldownUntil };
            }
            if (!res.ok) {
                return { ok: false, status: res.status };
            }
            const data = await res.json();
            return { ok: true, data };
        } catch (e) {
            // Treat network errors as soft-fail; do not spam
            return { ok: false, error: e && e.message ? e.message : String(e) };
        } finally {
            state.checkInFlight = false;
        }
    }

    function collectClientInfo() {
        try {
            const size = [window.screen?.width || 0, window.screen?.height || 0];
            // As people see it, so that the admin draws this screen upright
            if (window.PosterramaTurn?.inside && window.PosterramaTurn.now !== 180) size.reverse();
            return {
                userAgent: navigator.userAgent,
                screen: {
                    w: size[0],
                    h: size[1],
                    dpr: window.devicePixelRatio || 1,
                },
            };
        } catch (_) {
            return { userAgent: 'unknown', screen: { w: 0, h: 0, dpr: 1 } };
        }
    }

    function currentMode() {
        try {
            // Check if running on standalone cinema/wallart/screensaver page
            const bodyMode = document.body.dataset.mode;
            if (bodyMode === 'cinema') return 'cinema';
            if (bodyMode === 'wallart') return 'wallart';
            if (bodyMode === 'screensaver') return 'screensaver';

            // Fallback to config-based detection
            const cfg = state.appConfig || {};
            if (cfg.cinemaMode) return 'cinema';
            if (cfg.wallartMode && cfg.wallartMode.enabled) return 'wallart';
            return 'screensaver';
        } catch (_) {
            return 'unknown';
        }
    }

    async function sendHeartbeat() {
        if (!state.enabled || !state.deviceId || !state.deviceSecret) return;
        // Try to collect mediaId, pin, and power state from the main app runtime (if available)
        let mediaId;
        let pinned;
        let pinMediaId;
        let poweredOff;
        try {
            if (typeof window !== 'undefined') {
                // Current media identifier (legacy script.js used to expose this)
                if (window.__posterramaCurrentMediaId != null)
                    mediaId = window.__posterramaCurrentMediaId;
                // Pin state and the media it pinned. A page that was just opened has no pin, which
                // also clears the pin the server still knows from before a reload or mode change.
                pinned = !!window.__posterramaPinned;
                if (window.__posterramaPinnedMediaId != null)
                    pinMediaId = window.__posterramaPinnedMediaId;
                if (window.__posterramaPoweredOff != null)
                    poweredOff = !!window.__posterramaPoweredOff;
            }
        } catch (_) {
            // ignore inability to read runtime media state
        }
        // Pull current media details from the main app if exposed
        let curr = null;
        try {
            if (typeof window !== 'undefined' && window.__posterramaCurrentMedia) {
                curr = window.__posterramaCurrentMedia;
            }
        } catch (_) {
            // noop: unable to read current media from main app
        }

        // Without media (still loading, or an empty library) the beat goes out as well: the server
        // has to know the mode, that the screen is alive and that it no longer shows the last item
        const payload = {
            deviceId: state.deviceId,
            secret: state.deviceSecret,
            hardwareId: state.hardwareId || getHardwareId(),
            userAgent: navigator.userAgent,
            // Wrap all state data in 'status' object for server
            status: {
                screen: collectClientInfo().screen,
                mode: currentMode(),
                // Include playback paused state if the main app exposes it
                paused:
                    typeof window !== 'undefined' && window.__posterramaPaused != null
                        ? !!window.__posterramaPaused
                        : undefined,
                mediaId,
                pinned,
                // When unpinned, force pinMediaId to '' so the server clears lingering values
                pinMediaId: pinned === false ? '' : pinMediaId,
                poweredOff,
                // Optional media context (used by admin device list for tiny preview)
                title: curr && curr.title,
                year: curr && curr.year,
                rating: curr && curr.rating,
                posterUrl: curr && curr.posterUrl,
                backgroundUrl: curr && curr.backgroundUrl,
                thumbnailUrl: curr && curr.thumbnailUrl,
                runtime: curr && (curr.runtime || curr.runtimeMs),
                genres: curr && curr.genres,
                overview: curr && curr.overview,
                tagline: curr && curr.tagline,
                contentRating: curr && curr.contentRating,
            },
        };
        try {
            // Lightweight debug to help diagnose admin-device sync issues
            try {
                liveDbg('[Live] heartbeat payload', {
                    mediaId,
                    title: curr && curr.title,
                    paused: payload.paused,
                    hasThumb: !!(payload.thumbnailUrl || payload.posterUrl),
                });
            } catch (_) {
                /* debug logging unavailable */
            }

            window.debugLog &&
                window.debugLog('DEVICE_MGMT_HEARTBEAT_SENDING', {
                    hasDeviceId: !!state.deviceId,
                    hasSecret: !!state.deviceSecret,
                    payloadKeys: Object.keys(payload),
                });

            const res = await fetch('/api/devices/heartbeat', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    // Always include the same stable install id header
                    'X-Install-Id': state.installId || getInstallId(),
                    'X-Hardware-Id': state.hardwareId || getHardwareId() || '',
                },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                // If the server says unauthorized or not found, our device was likely deleted.
                if (res.status === 401 || res.status === 404) {
                    // Mark this hardware ID as deleted to prevent auto-recovery
                    try {
                        const hwId = state.hardwareId || getHardwareId();
                        if (hwId) {
                            localStorage.setItem(`posterrama-device-deleted-${hwId}`, 'true');
                            console.log(
                                '[Heartbeat] Device deleted on server, marked hardware ID as deleted'
                            );
                        }
                    } catch (_) {
                        /* ignore localStorage errors */
                    }

                    // Drop local identity
                    clearIdentity();
                    state.deviceId = null;
                    state.deviceSecret = null;

                    // registerIfNeeded will now check the deleted flag and refuse to register
                    const registered = await registerIfNeeded();
                    if (registered) {
                        // Push a fresh heartbeat with the new identity.
                        await sendHeartbeat();
                    }
                }
                return;
            }
            const data = await res.json();

            // Track successful heartbeat time for smart cooldown in screensaver
            if (typeof window !== 'undefined') {
                window.__posterramaLastHeartbeatTime = Date.now();
            }

            window.debugLog &&
                window.debugLog('DEVICE_MGMT_HEARTBEAT_SUCCESS', {
                    status: res.status,
                    hasCommands:
                        Array.isArray(data.commandsQueued) && data.commandsQueued.length > 0,
                });

            if (Array.isArray(data.commandsQueued) && data.commandsQueued.length) {
                try {
                    liveDbg('[Live] heartbeat delivered commands', {
                        count: data.commandsQueued.length,
                        types: data.commandsQueued.map(c => c && c.type).filter(Boolean),
                    });
                    window.debugLog &&
                        window.debugLog('DEVICE_MGMT_HEARTBEAT_COMMANDS', {
                            count: data.commandsQueued.length,
                            types: data.commandsQueued.map(c => c && c.type).filter(Boolean),
                        });
                } catch (_) {
                    /* ignore debug errors */
                }
                for (const cmd of data.commandsQueued) {
                    await handleCommand(cmd);
                }
            }
        } catch (_) {
            // silent; will retry on next tick
        }
    }

    // Track if overlay is already shown to prevent duplicates
    let welcomeOverlayShown = false;

    // The look of the window that connects a screen. In here, because every display page has its own styles.
    const WELCOME_STYLE = `
@font-face{font-family:'League Gothic';src:url('/fonts/league-gothic.woff2') format('woff2')}
@font-face{font-family:Archivo;src:url('/fonts/archivo.woff2') format('woff2');font-weight:100 900}
#pr-welcome-overlay{position:fixed;inset:0;z-index:99999;display:grid;padding:20px;background:rgba(12,10,9,.92);color:#f5eee1;font:400 17px/1.5 Archivo,system-ui,sans-serif;overflow-y:auto;box-sizing:border-box;cursor:default}
#pr-welcome-overlay *{box-sizing:border-box;margin:0}
#pr-welcome-overlay [hidden]{display:none}
#pr-welcome-card{display:grid;grid-template-columns:1fr auto;gap:28px 56px;align-items:center;width:min(100%,820px);margin:auto;padding:44px;border:1px solid #352d27;border-radius:10px;background:#161210;text-align:left}
#pr-welcome-card.done{grid-template-columns:1fr;width:min(100%,520px)}
#pr-welcome-card h2{font:400 52px/1 'League Gothic',Impact,sans-serif;letter-spacing:0;color:inherit}
.pr-main{display:grid;gap:18px}
.pr-soft{color:#b8ad9d}
.pr-main label{font-weight:600}
.pr-pair{display:flex;gap:10px;margin-top:8px}
.pr-code-input{width:190px;min-height:50px;padding:0 0 0 .3em;border:1px solid #6d6156;border-radius:6px;background:#0c0a09;color:#f5eee1;font:400 26px/1 Archivo,sans-serif;letter-spacing:.3em;text-align:center}
.pr-code-input::placeholder{color:#6d6156}
.pr-btn{min-height:50px;padding:0 22px;border:1px solid #352d27;border-radius:6px;background:none;color:#f5eee1;font:600 17px/1 Archivo,sans-serif;cursor:pointer}
.pr-btn:hover{border-color:#6d6156}
.pr-btn.primary{border-color:#ff8a5c;background:#ff8a5c;color:#1d0d05}
.pr-btn.primary:hover{background:#ffa07a}
#pr-welcome-overlay :focus-visible{outline:2px solid #ff8a5c;outline-offset:2px}
.pr-msg:empty{display:none}
.pr-msg.bad{color:#ff6f7d}
.pr-qr-section{display:grid;gap:12px;justify-items:center;text-align:center}
.pr-qr-code{width:210px;height:210px;padding:12px;border-radius:6px;background:#fff}
.pr-foot{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;grid-column:1/-1;padding-top:26px;border-top:1px solid #352d27}
.pr-foot .pr-soft{margin-left:auto;font-size:15px;font-variant-numeric:tabular-nums}
@media (max-width:700px){
#pr-welcome-card{grid-template-columns:1fr;gap:24px;padding:24px}
#pr-welcome-card h2{font-size:42px}
.pr-pair{flex-wrap:wrap}
.pr-code-input,.pr-pair .pr-btn{flex:1 1 150px}
.pr-foot .pr-soft{margin-left:0;flex-basis:100%}
}`;

    // --- Welcome overlay: pairing or register when no identity ---
    function showWelcomeOverlay() {
        // Only one at a time
        if (welcomeOverlayShown || document.getElementById('pr-welcome-overlay'))
            return Promise.resolve(true);
        welcomeOverlayShown = true;

        return new Promise(resolve => {
            const overlay = document.createElement('div');
            overlay.id = 'pr-welcome-overlay';
            overlay.innerHTML = `
<style>${WELCOME_STYLE}</style>
<div id="pr-welcome-card" role="dialog" aria-modal="true" aria-labelledby="pr-welcome-title">
  <div class="pr-main">
    <h2 id="pr-welcome-title">Connect this screen</h2>
    <p class="pr-soft">Then you can operate it from your phone or computer. In Posterrama, go to Screens, choose “Add a screen” and type the code here.</p>
    <div>
      <label for="pr-pair-code">Code</label>
      <div class="pr-pair">
        <input id="pr-pair-code" class="pr-code-input" placeholder="000000" maxlength="6" inputmode="numeric" autocomplete="one-time-code" />
        <button class="pr-btn primary" id="pr-do-pair" type="button">Connect</button>
      </div>
    </div>
    <p class="pr-msg" id="pr-msg" role="status"></p>
  </div>
  <div class="pr-qr-section">
    <img id="pr-qr-img" class="pr-qr-code" alt="Code to scan with your phone" />
    <p class="pr-soft">Or scan this<br />with your phone</p>
  </div>
  <div class="pr-foot">
    <button class="pr-btn" id="pr-close" type="button">Not now</button>
    <button class="pr-btn" id="pr-skip-setup" type="button">Do not ask again</button>
    <span class="pr-soft">Closes in <span id="pr-countdown">2:00</span></span>
  </div>
</div>`;
            document.body.appendChild(overlay);

            const $ = id => overlay.querySelector(`#${id}`);
            const msg = $('pr-msg');
            const codeEl = $('pr-pair-code');
            const pairButton = $('pr-do-pair');
            let remaining = 120; // seconds
            let closed = false;
            let registrationPollTimer = null;

            const say = (text, bad) => {
                msg.textContent = text;
                msg.classList.toggle('bad', !!bad);
            };
            const countTimer = setInterval(() => {
                remaining--;
                const left = $('pr-countdown');
                if (left)
                    left.textContent = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
                if (remaining <= 0) doClose();
            }, 1000);

            function doClose() {
                if (closed) return;
                closed = true;
                clearInterval(countTimer);
                clearInterval(registrationPollTimer);
                overlay.remove();
                welcomeOverlayShown = false; // so that it can be opened again
                resolve(true);
            }

            async function tryPair() {
                const code = codeEl.value.trim();
                if (!code) return say('Type the code first.', true);
                say('Connecting');
                pairButton.disabled = true;
                try {
                    const res = await fetch('/api/devices/pair', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', ...idHeaders() },
                        body: JSON.stringify({ code }),
                    });
                    if (res.status === 429)
                        return say('Too many attempts. Try again in a few minutes.', true);
                    if (!res.ok)
                        return say('This code is not right, or it is no longer valid.', true);
                    const data = await res.json();
                    await saveIdentity(data.deviceId, data.secret);
                    state.deviceId = data.deviceId;
                    state.deviceSecret = data.secret;
                    say('Connected');
                    setTimeout(doClose, 600);
                } catch (err) {
                    console.error('[DeviceMgmt] Pairing failed:', err);
                    say('Posterrama does not answer. Try again.', true);
                } finally {
                    pairButton.disabled = false;
                }
            }

            pairButton.addEventListener('click', tryPair);
            // The keys of a display (next, pause) must not react to what is typed here
            overlay.addEventListener('keydown', event => {
                event.stopPropagation();
                if (event.key === 'Enter' && event.target === codeEl) tryPair();
                else if (event.key === 'Escape') doClose();
            });
            $('pr-close').addEventListener('click', doClose);
            $('pr-skip-setup').addEventListener('click', () => {
                try {
                    localStorage.setItem('posterrama-skip-device-setup', 'true');
                } catch (_) {
                    /* noop: localStorage failed */
                }
                doClose();
            });

            // The code to scan opens the admin, which adds a screen with the install id of this one.
            // Not the hardware id: that only counts from the address of this screen, not of the phone.
            const installId = state.installId || getInstallId() || '';
            const address = `${window.location.origin}/admin?auto-register=true&device-id=${encodeURIComponent(installId)}`;
            const qr = $('pr-qr-img');
            qr.addEventListener('error', () => (qr.parentElement.hidden = true));
            qr.parentElement.hidden = !installId;
            if (installId) qr.src = `/api/qr?format=svg&text=${encodeURIComponent(address)}`;

            // checkRegistrationStatus() skips calls by itself while the server asks to slow down
            const wasAdded = async () => {
                const res = await checkRegistrationStatus(installId);
                if (closed || !res.ok || !res.data?.isRegistered) return false;
                // Without the cookie, which holds another id and counts more than this one
                const answer = await fetch('/api/devices/register', {
                    method: 'POST',
                    credentials: 'omit',
                    headers: { 'Content-Type': 'application/json', 'X-Install-Id': installId },
                    body: JSON.stringify({ installId, hardwareId: getHardwareId() }),
                });
                if (!answer.ok) return false;
                const mine = await answer.json();
                await saveIdentity(mine.deviceId, mine.secret);
                return true;
            };
            registrationPollTimer = setInterval(async () => {
                if (!installId || !(await wasAdded().catch(() => false))) return;
                clearInterval(registrationPollTimer);
                const card = $('pr-welcome-card');
                card.classList.add('done');
                card.innerHTML = `
  <div class="pr-main">
    <h2 id="pr-welcome-title">This screen is connected</h2>
    <p class="pr-soft">From now on you operate it in Posterrama, under Screens.</p>
    <button class="pr-btn primary" id="pr-success-continue" type="button">Show the posters</button>
  </div>`;
                $('pr-success-continue').addEventListener('click', doClose);
                setTimeout(doClose, 8000);
            }, 5000);
        });
    }

    // Add a subtle setup button to the runtime interface for skipped devices
    function addSetupButton() {
        // Only add if not already present
        if (document.getElementById('pr-setup-btn')) return;

        const btn = document.createElement('button');
        btn.id = 'pr-setup-btn';
        btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" style="width: 18px; height: 18px;">
            <path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.47.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>
        </svg>`;
        btn.title = 'Connect this screen';
        btn.setAttribute('aria-label', btn.title);
        btn.style.cssText = `
            position: fixed !important;
            top: 10px !important;
            left: 10px !important;
            background-color: rgba(0, 0, 0, 0.3) !important;
            backdrop-filter: blur(5px) !important;
            border: none !important;
            color: rgba(255, 255, 255, 0.7) !important;
            cursor: pointer !important;
            padding: 8px !important;
            border-radius: 50% !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            transition: background-color 0.2s, color 0.2s !important;
            z-index: 9999999 !important;
            width: 40px !important;
            height: 40px !important;
            pointer-events: auto !important;
            visibility: visible !important;
            opacity: 1 !important;
        `;

        btn.addEventListener('mouseenter', () => {
            btn.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
            btn.style.color = '#fff';
        });

        btn.addEventListener('mouseleave', () => {
            btn.style.backgroundColor = 'rgba(0, 0, 0, 0.3)';
            btn.style.color = 'rgba(255, 255, 255, 0.7)';
        });

        btn.addEventListener('click', async () => {
            // Remove the skip flag and show setup
            try {
                localStorage.removeItem('posterrama-skip-device-setup');
            } catch (_) {
                /* ignore localStorage errors */
            }

            // Remove the button
            btn.remove();

            // Show setup overlay
            await showWelcomeOverlay();

            // Re-init device management if successful
            const next = await loadIdentityAsync();
            if (next.id && next.secret) {
                state.deviceId = next.id;
                state.deviceSecret = next.secret;
                state.enabled = true;
                startHeartbeat();
            } else {
                // If setup was skipped again, re-add the button
                addSetupButton();
            }
        });

        document.body.appendChild(btn);

        // Ensure button stays on top after wallart grid is created
        // Re-append after a delay to ensure it's above any dynamically created elements
        setTimeout(() => {
            if (btn.parentElement && document.getElementById('pr-setup-btn')) {
                document.body.appendChild(btn); // Re-append to move to end (top of z-order)
            }
        }, 1000);

        // Watch for the button being removed or hidden
        const observer = new MutationObserver(() => {
            if (!document.getElementById('pr-setup-btn') || !btn.parentElement) {
                // Button was removed, add it back
                if (document.body) {
                    document.body.appendChild(btn);
                }
            }
        });
        observer.observe(document.body, { childList: true, subtree: false });
    }

    // --- WebSocket live control with reliability (Q2 2026 optimization) ---
    // Reconnection state management
    const reconnection = {
        attempts: 0,
        baseDelay: 1000, // 1 second
        maxDelay: 30000, // 30 seconds
        backoffMultiplier: 1.5,
        reconnectTimer: null,
        messageBuffer: [], // Buffer messages during disconnect
        maxBufferSize: 50,
        pingInterval: null,
        lastPong: null,
        missedPongs: 0,
        maxMissedPongs: 3,
    };

    // --- Remote logging (device -> server -> admin) ---
    // Enabled on-demand by admin via core.mgmt.enableRemoteLogs.
    const remoteLogs = {
        installed: false,
        enabled: false,
        buffer: [],
        flushTimer: null,
        maxBatch: 30,
        maxBufferedEntries: 200,
        maxHistoryEntries: 500,
        hooksInstalled: false,
        orig: {
            log: null,
            info: null,
            warn: null,
            error: null,
            debug: null,
        },
    };

    const REMOTE_LOGS_TTL_KEY = 'posterrama_remote_logs_enabled_until';

    function setRemoteLogsEnabledUntil(ts) {
        try {
            if (typeof localStorage === 'undefined') return;
            if (!ts) localStorage.removeItem(REMOTE_LOGS_TTL_KEY);
            else localStorage.setItem(REMOTE_LOGS_TTL_KEY, String(ts));
        } catch (_) {
            /* ignore */
        }
    }

    function getRemoteLogsEnabledUntil() {
        try {
            if (typeof localStorage === 'undefined') return 0;
            const raw = localStorage.getItem(REMOTE_LOGS_TTL_KEY);
            const n = Number(raw || 0);
            return Number.isFinite(n) ? n : 0;
        } catch (_) {
            return 0;
        }
    }

    function safeStringifyForLog(value, maxLen = 1200) {
        try {
            if (value === null) return 'null';
            if (value === undefined) return 'undefined';
            if (typeof value === 'string')
                return value.length > maxLen ? value.slice(0, maxLen) + '…' : value;
            if (
                typeof value === 'number' ||
                typeof value === 'boolean' ||
                typeof value === 'bigint'
            )
                return String(value);
            if (value instanceof Error) {
                const msg = `${value.name || 'Error'}: ${value.message || ''}`.trim();
                return msg.length > maxLen ? msg.slice(0, maxLen) + '…' : msg;
            }
            const seen = new WeakSet();
            const s = JSON.stringify(
                value,
                (_k, v) => {
                    if (v && typeof v === 'object') {
                        if (seen.has(v)) return '[Circular]';
                        seen.add(v);
                    }
                    return v;
                },
                0
            );
            if (typeof s !== 'string') return '';
            return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
        } catch (_) {
            try {
                const s = String(value);
                return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
            } catch (_) {
                return '';
            }
        }
    }

    function safeJsonValueForLog(value, maxLen = 1800) {
        try {
            if (value === null || value === undefined) return value;
            const t = typeof value;
            if (t === 'string' || t === 'number' || t === 'boolean') return value;
            if (t === 'bigint') return String(value);
            if (value instanceof Error) {
                const stack =
                    typeof value.stack === 'string'
                        ? value.stack.split('\n').slice(0, 6).join('\n')
                        : undefined;
                return {
                    name: value.name || 'Error',
                    message: value.message || '',
                    stack,
                };
            }

            const seen = new WeakSet();
            const json = JSON.stringify(
                value,
                (_k, v) => {
                    if (v && typeof v === 'object') {
                        if (seen.has(v)) return '[Circular]';
                        seen.add(v);
                    }
                    return v;
                },
                0
            );
            if (typeof json !== 'string') return null;

            if (json.length > maxLen) {
                return { __truncated: true, preview: json.slice(0, maxLen) + '…' };
            }

            try {
                return JSON.parse(json);
            } catch (_) {
                return json;
            }
        } catch (_) {
            // Worst case fallback: return a compact string
            try {
                return safeStringifyForLog(value, maxLen);
            } catch (_) {
                return undefined;
            }
        }
    }

    function buildLogEntry(level, args, tOverride = null) {
        const t =
            typeof tOverride === 'number' && Number.isFinite(tOverride) ? tOverride : Date.now();
        const parts = [];
        const data = [];
        try {
            for (let i = 0; i < args.length; i++) {
                const a = args[i];
                if (typeof a === 'string') {
                    parts.push(a);
                } else if (
                    typeof a === 'number' ||
                    typeof a === 'boolean' ||
                    typeof a === 'bigint' ||
                    a === null ||
                    a === undefined
                ) {
                    parts.push(String(a));
                } else if (a instanceof Error) {
                    parts.push(`${a.name || 'Error'}: ${a.message || ''}`.trim());
                    data.push(a);
                } else {
                    // Keep objects out of the main message;
                    // render them as structured expandable data in the admin viewer.
                    data.push(a);
                }
            }
        } catch (_) {
            // ignore
        }
        let message = parts.join(' ').trim();
        if (!message) message = data.length ? 'Object' : '(no message)';
        if (message.length > 4000) message = message.slice(0, 4000);

        // Keep structured data small; admin mainly needs a hint, not full objects.
        let compactData = undefined;
        try {
            if (data.length) {
                compactData = data.slice(0, 4).map(v => safeJsonValueForLog(v, 1200));
            }
        } catch (_) {
            compactData = undefined;
        }

        return {
            t,
            level,
            message,
            data: compactData,
        };
    }

    function __appendHistoryEntry(entry) {
        try {
            if (typeof window === 'undefined') return;
            if (!Array.isArray(window.__posterramaRemoteLogHistory)) {
                window.__posterramaRemoteLogHistory = [];
            }
            const hist = window.__posterramaRemoteLogHistory;
            hist.push(entry);
            const MAX = remoteLogs.maxHistoryEntries || 500;
            if (hist.length > MAX) hist.splice(0, hist.length - MAX);
        } catch (_) {
            /* ignore */
        }
    }

    function sendWsOrBuffer(msg) {
        try {
            if (state.ws && state.ws.readyState === WebSocket.OPEN) {
                state.ws.send(JSON.stringify(msg));
                return true;
            }
        } catch (_) {
            // ignore and fall through to buffer
        }
        try {
            // Buffer during disconnect (best-effort, bounded)
            if (reconnection.messageBuffer.length >= reconnection.maxBufferSize) {
                reconnection.messageBuffer.shift();
            }
            reconnection.messageBuffer.push({ ts: Date.now(), msg });
            return false;
        } catch (_) {
            return false;
        }
    }

    function flushRemoteLogs() {
        try {
            if (!remoteLogs.enabled) return;
            if (!state.deviceId) return;
            if (!remoteLogs.buffer.length) return;

            const batch = remoteLogs.buffer.splice(0, remoteLogs.maxBatch);
            if (!batch.length) return;

            sendWsOrBuffer({
                kind: 'client-log',
                deviceId: state.deviceId,
                entries: batch,
            });
        } catch (_) {
            // ignore
        }
    }

    function scheduleRemoteFlush() {
        try {
            if (remoteLogs.flushTimer) return;
            remoteLogs.flushTimer = setTimeout(() => {
                remoteLogs.flushTimer = null;
                flushRemoteLogs();
                // If more logs queued, keep flushing periodically
                if (remoteLogs.enabled && remoteLogs.buffer.length) scheduleRemoteFlush();
            }, 250);
        } catch (_) {
            // ignore
        }
    }

    function queueRemoteLog(level, args) {
        try {
            const entry = buildLogEntry(level, args);
            __appendHistoryEntry(entry);
            if (!remoteLogs.enabled) return;

            remoteLogs.buffer.push(entry);
            // Keep memory bounded
            if (remoteLogs.buffer.length > remoteLogs.maxBufferedEntries) {
                remoteLogs.buffer.splice(
                    0,
                    remoteLogs.buffer.length - remoteLogs.maxBufferedEntries
                );
            }
            if (remoteLogs.buffer.length >= remoteLogs.maxBatch) {
                flushRemoteLogs();
            } else {
                scheduleRemoteFlush();
            }
        } catch (_) {
            // ignore
        }
    }

    function replayHistoryToRemote() {
        try {
            const hist = window.__posterramaClientLogHistory;
            if (!Array.isArray(hist) || !hist.length) return;

            // Convert raw logger history entries into the WS schema entries.
            for (const h of hist) {
                try {
                    const lvl = String(h?.level || 'log').toLowerCase();
                    const args = Array.isArray(h?.args) ? h.args : [];
                    const t = typeof h?.t === 'number' ? h.t : Date.now();
                    const entry = buildLogEntry(lvl, args, t);
                    // Store and enqueue for immediate send
                    __appendHistoryEntry(entry);
                    remoteLogs.buffer.push(entry);
                } catch (_) {
                    /* ignore */
                }
            }
        } catch (_) {
            /* ignore */
        }
    }

    function installRemoteConsoleHook() {
        if (remoteLogs.installed) return;
        try {
            remoteLogs.orig.log = console.log;
            remoteLogs.orig.info = console.info;
            remoteLogs.orig.warn = console.warn;
            remoteLogs.orig.error = console.error;
            remoteLogs.orig.debug = console.debug;

            console.log = function () {
                try {
                    queueRemoteLog('log', arguments);
                } catch (_) {
                    /* ignore */
                }
                return remoteLogs.orig.log && remoteLogs.orig.log.apply(console, arguments);
            };
            console.info = function () {
                try {
                    queueRemoteLog('info', arguments);
                } catch (_) {
                    /* ignore */
                }
                return remoteLogs.orig.info && remoteLogs.orig.info.apply(console, arguments);
            };
            console.warn = function () {
                try {
                    queueRemoteLog('warn', arguments);
                } catch (_) {
                    /* ignore */
                }
                return remoteLogs.orig.warn && remoteLogs.orig.warn.apply(console, arguments);
            };
            console.error = function () {
                try {
                    queueRemoteLog('error', arguments);
                } catch (_) {
                    /* ignore */
                }
                return remoteLogs.orig.error && remoteLogs.orig.error.apply(console, arguments);
            };
            console.debug = function () {
                try {
                    queueRemoteLog('debug', arguments);
                } catch (_) {
                    /* ignore */
                }
                return remoteLogs.orig.debug && remoteLogs.orig.debug.apply(console, arguments);
            };

            // Capture global errors (best-effort) so the admin can see crashes too.
            if (!remoteLogs.hooksInstalled && typeof window !== 'undefined') {
                try {
                    window.addEventListener(
                        'error',
                        ev => {
                            try {
                                if (!remoteLogs.enabled) return;
                                const msg = ev?.message || 'window.error';
                                const src = ev?.filename
                                    ? `${ev.filename}:${ev.lineno || 0}:${ev.colno || 0}`
                                    : '';
                                queueRemoteLog('error', [msg, src].filter(Boolean));
                            } catch (_) {
                                /* ignore */
                            }
                        },
                        true
                    );
                    window.addEventListener('unhandledrejection', ev => {
                        try {
                            if (!remoteLogs.enabled) return;
                            const reason = ev?.reason;
                            queueRemoteLog('error', ['unhandledrejection', reason]);
                        } catch (_) {
                            /* ignore */
                        }
                    });
                } catch (_) {
                    /* ignore */
                }
                remoteLogs.hooksInstalled = true;
            }

            remoteLogs.installed = true;
        } catch (_) {
            // If the environment prevents patching console, just disable
            remoteLogs.installed = false;
            remoteLogs.enabled = false;
        }
    }

    function setRemoteLogsEnabled(enabled) {
        const on = !!enabled;
        if (on) installRemoteConsoleHook();
        // Do not gate streaming on whether we can patch console.*.
        // Even if console patching is blocked, we can still emit explicit log lines and
        // capture window errors/unhandled rejections.
        remoteLogs.enabled = on;
        try {
            if (!remoteLogs.enabled) {
                setRemoteLogsEnabledUntil(0);
                remoteLogs.buffer = [];
                if (remoteLogs.flushTimer) {
                    clearTimeout(remoteLogs.flushTimer);
                    remoteLogs.flushTimer = null;
                }
            } else {
                // Persist a short TTL so a quick device reload still resumes log streaming.
                // Admin modal also re-enables periodically while open.
                setRemoteLogsEnabledUntil(Date.now() + 2 * 60 * 1000);
                // Replay recent logs captured by client-logger (if available) so the admin
                // sees the same startup log stream the device console shows.
                try {
                    replayHistoryToRemote();
                } catch (_) {
                    /* ignore */
                }
                // Emit an immediate line so the admin can verify the pipeline.
                try {
                    queueRemoteLog('info', [
                        'Remote logs enabled',
                        { href: window.location?.href, ua: navigator?.userAgent },
                    ]);
                    flushRemoteLogs();
                } catch (_) {
                    /* ignore */
                }
                scheduleRemoteFlush();
            }
        } catch (_) {
            // ignore
        }
    }

    // If the device was reloaded while a remote log viewer was open, resume streaming briefly.
    try {
        const until = getRemoteLogsEnabledUntil();
        if (until && until > Date.now()) {
            setRemoteLogsEnabled(true);
        }
    } catch (_) {
        /* ignore */
    }

    // Allow other scripts (e.g. client-logger.js) to forward their logs without
    // relying on patched console methods.
    try {
        if (typeof window !== 'undefined') {
            window.__posterramaRemoteLogSink = (level, args, t) => {
                try {
                    const entry = buildLogEntry(
                        String(level || 'log').toLowerCase(),
                        args || [],
                        t
                    );
                    __appendHistoryEntry(entry);
                    if (!remoteLogs.enabled) return;
                    remoteLogs.buffer.push(entry);
                    if (remoteLogs.buffer.length >= remoteLogs.maxBatch) flushRemoteLogs();
                    else scheduleRemoteFlush();
                } catch (_) {
                    /* ignore */
                }
            };
        }
    } catch (_) {
        /* ignore */
    }

    // Debug logger (toggle with window.__POSTERRAMA_LIVE_DEBUG = false to silence)
    function liveDbg() {
        try {
            if (typeof window !== 'undefined' && window.__POSTERRAMA_LIVE_DEBUG === false) return;
        } catch (_) {
            // ignore logger availability check
        }
        // Only log to console if debug is enabled (check URL param or localStorage)
        try {
            let debugEnabled = false;
            try {
                const urlParams = new URLSearchParams(window.location.search);
                debugEnabled = urlParams.get('debug') === 'true';
                if (!debugEnabled) {
                    debugEnabled = localStorage.getItem('posterrama_debug_enabled') === 'true';
                }
            } catch (_) {
                /* URL/localStorage check failed */
            }

            if (debugEnabled) {
                // Use window.logger if available (for debugLogView), otherwise console
                if (
                    typeof window !== 'undefined' &&
                    window.logger &&
                    typeof window.logger.debug === 'function'
                ) {
                    window.logger.debug.apply(window.logger, arguments);
                } else {
                    console.info.apply(console, arguments);
                }
            }
        } catch (_) {
            // ignore logger fallback
        }
    }

    // Calculate exponential backoff delay
    function getReconnectDelay() {
        const delay = Math.min(
            reconnection.baseDelay *
                Math.pow(reconnection.backoffMultiplier, reconnection.attempts),
            reconnection.maxDelay
        );
        // Add jitter (±20%) to prevent thundering herd
        const jitter = delay * 0.4 * (Math.random() - 0.5);
        return Math.floor(delay + jitter);
    }

    // Schedule reconnection with exponential backoff
    function scheduleReconnect() {
        if (reconnection.reconnectTimer) return; // Already scheduled

        // Never give up: a display has nobody to reload it after a long outage
        const delay = getReconnectDelay();
        liveDbg('[Live] Scheduling reconnect', {
            attempt: reconnection.attempts + 1,
            delay: `${delay}ms`,
        });

        reconnection.reconnectTimer = setTimeout(() => {
            reconnection.reconnectTimer = null;
            reconnection.attempts++;
            connectWS();
        }, delay);
    }

    // Do not wait for the timer when there is a reason to think the server can be reached again
    function reconnectNow() {
        if (state.ws && state.ws.readyState === WebSocket.OPEN) return;
        if (reconnection.reconnectTimer) {
            clearTimeout(reconnection.reconnectTimer);
            reconnection.reconnectTimer = null;
        }
        reconnection.attempts = 0;
        connectWS();
    }

    // Start ping/pong health checks
    function startPingPongCheck(ws) {
        stopPingPongCheck(); // Clear any existing interval

        reconnection.lastPong = Date.now();
        reconnection.missedPongs = 0;

        reconnection.pingInterval = setInterval(() => {
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                stopPingPongCheck();
                return;
            }

            // Check if we missed too many pongs
            const timeSinceLastPong = Date.now() - reconnection.lastPong;
            if (timeSinceLastPong > 60000) {
                // 1 minute without pong
                reconnection.missedPongs++;
                liveDbg('[Live] Missed pong', {
                    missedPongs: reconnection.missedPongs,
                    timeSinceLastPong: `${Math.floor(timeSinceLastPong / 1000)}s`,
                });

                if (reconnection.missedPongs >= reconnection.maxMissedPongs) {
                    liveDbg('[Live] Connection unhealthy, forcing reconnect');
                    ws.close(1000, 'Health check failed');
                    return;
                }
            }

            // Send ping
            try {
                ws.send(JSON.stringify({ kind: 'ping', ts: Date.now() }));
            } catch (err) {
                liveDbg('[Live] Failed to send ping', { error: err.message });
            }
        }, 20000); // Ping every 20 seconds
    }

    // Stop ping/pong health checks
    function stopPingPongCheck() {
        if (reconnection.pingInterval) {
            clearInterval(reconnection.pingInterval);
            reconnection.pingInterval = null;
        }
    }

    // Flush buffered messages
    function flushBuffer(ws) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        if (reconnection.messageBuffer.length === 0) return;

        liveDbg('[Live] Flushing message buffer', {
            count: reconnection.messageBuffer.length,
        });

        const now = Date.now();
        const messages = reconnection.messageBuffer.filter(
            item => now - item.ts < 30000 // Only send messages <30s old
        );

        messages.forEach(item => {
            try {
                ws.send(JSON.stringify(item.msg));
            } catch (err) {
                liveDbg('[Live] Failed to send buffered message', { error: err.message });
            }
        });

        reconnection.messageBuffer = [];
    }

    function connectWS() {
        if (!state.enabled || !state.deviceId || !state.deviceSecret) return;
        // Don't create duplicate connections
        if (
            state.ws &&
            (state.ws.readyState === WebSocket.CONNECTING || state.ws.readyState === WebSocket.OPEN)
        ) {
            return;
        }
        const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
        const url = `${proto}://${window.location.host}/ws/devices`;
        window.debugLog &&
            window.debugLog('DEVICE_MGMT_WS_CONNECT_ATTEMPT', {
                url,
                proto,
                host: window.location.host,
                hasDeviceId: !!state.deviceId,
                hasSecret: !!state.deviceSecret,
                enabled: state.enabled,
                reconnectAttempt: reconnection.attempts,
            });
        try {
            const ws = new WebSocket(url);
            state.ws = ws;
            window.debugLog &&
                window.debugLog('DEVICE_MGMT_WS_CREATED', { readyState: ws.readyState });
            ws.onopen = () => {
                liveDbg('[Live] WS open', { url });
                window.debugLog &&
                    window.debugLog('DEVICE_MGMT_WS_OPEN', { url, readyState: ws.readyState });

                // Reset reconnection state on successful connection
                reconnection.attempts = 0;
                if (reconnection.reconnectTimer) {
                    clearTimeout(reconnection.reconnectTimer);
                    reconnection.reconnectTimer = null;
                }

                // Start health checks
                startPingPongCheck(ws);

                try {
                    ws.send(
                        JSON.stringify({
                            kind: 'hello',
                            deviceId: state.deviceId,
                            secret: state.deviceSecret,
                        })
                    );
                    liveDbg('[Live] WS hello sent', { deviceId: state.deviceId });

                    // Flush any buffered messages
                    setTimeout(() => flushBuffer(ws), 100);
                } catch (_) {
                    /* ignore initial hello send errors */
                }
            };
            ws.onmessage = ev => {
                try {
                    const msg = JSON.parse(ev.data);

                    // Debug: Log ALL incoming WebSocket messages
                    console.log(
                        '%c[WS] Message received',
                        'background: #006600; color: white; padding: 2px 6px;',
                        {
                            kind: msg?.kind,
                            type: msg?.type,
                            hasPayload: !!msg?.payload,
                            payloadKeys: msg?.payload ? Object.keys(msg.payload) : [],
                        }
                    );

                    if (!msg || !msg.kind) return;

                    // Handle pong response
                    if (msg.kind === 'pong') {
                        reconnection.lastPong = Date.now();
                        reconnection.missedPongs = 0;
                        liveDbg('[Live] WS pong received');
                        return;
                    }

                    if (msg.kind === 'hello-ack') {
                        liveDbg('[Live] WS hello-ack');
                        return;
                    }
                    if (msg.kind === 'command') {
                        const t = msg.type || '';
                        liveDbg('[Live] WS command received', { type: t, payload: msg.payload });
                        // helper to send ack back (best-effort)
                        const sendAck = (status = 'ok', info = null) => {
                            try {
                                if (state.ws && state.ws.readyState === WebSocket.OPEN && msg.id) {
                                    state.ws.send(
                                        JSON.stringify({ kind: 'ack', id: msg.id, status, info })
                                    );
                                }
                            } catch (_) {
                                // ignore ack send errors
                            }
                        };
                        // First try runtime playback hooks for immediate action
                        try {
                            const api = window.__posterramaPlayback || {};
                            if (t === 'playback.prev' && api.prev) {
                                liveDbg('[Live] invoking playback.prev');
                                api.prev();
                                return void sendAck('ok');
                            }
                            if (t === 'playback.next' && api.next) {
                                liveDbg('[Live] invoking playback.next');
                                api.next();
                                return void sendAck('ok');
                            }
                            if (t === 'playback.pause' && api.pause) {
                                liveDbg('[Live] invoking playback.pause');
                                api.pause();
                                return void sendAck('ok');
                            }
                            if (t === 'playback.resume' && api.resume) {
                                liveDbg('[Live] invoking playback.resume');
                                api.resume();
                                return void sendAck('ok');
                            }
                            if (t === 'power.off') {
                                if (api.powerOff) {
                                    liveDbg('[Live] invoking power.off');
                                    api.powerOff();
                                    return void sendAck('ok');
                                }
                                // No early return - fall through to handleCommand for fallback
                            }
                            if (t === 'power.on') {
                                if (api.powerOn) {
                                    liveDbg('[Live] invoking power.on');
                                    api.powerOn();
                                    return void sendAck('ok');
                                }
                                // No early return - fall through to handleCommand for fallback
                            }
                            if (t === 'power.toggle') {
                                if (api.powerToggle) {
                                    liveDbg('[Live] invoking power.toggle');
                                    api.powerToggle();
                                    return void sendAck('ok');
                                }
                                // No early return - fall through to handleCommand for fallback
                            }
                        } catch (_) {
                            /* ignore playback hook errors */
                        }

                        // Handle settings.apply command from server broadcast
                        if (t === 'settings.apply' && msg.payload) {
                            try {
                                const prevTransitionEffect =
                                    typeof window !== 'undefined'
                                        ? window.appConfig?.transitionEffect
                                        : undefined;
                                liveDbg('[Live] WS settings.apply received', {
                                    keys: Object.keys(msg.payload || {}),
                                });
                                window.debugLog &&
                                    window.debugLog('DEVICE_MGMT_WS_SETTINGS_APPLY', {
                                        keys: Object.keys(msg.payload || {}),
                                        payload: msg.payload,
                                    });

                                // Apply settings to window.appConfig
                                if (typeof window.applySettings === 'function') {
                                    window.applySettings(msg.payload);
                                } else {
                                    // Fallback: deep merge into appConfig and dispatch event
                                    if (
                                        typeof window.appConfig === 'object' &&
                                        window.appConfig !== null
                                    ) {
                                        window.appConfig = deepMerge(window.appConfig, msg.payload);
                                    } else {
                                        window.appConfig = msg.payload;
                                    }

                                    const event = new CustomEvent('settingsUpdated', {
                                        detail: { settings: msg.payload },
                                    });
                                    window.dispatchEvent(event);
                                }

                                // If this is a screensaver transition-only change, apply it live.
                                // Rationale: reloading is slow on TVs/tablets (SW cache + browser quirks)
                                // and makes the UI feel unresponsive when toggling transition effects.
                                try {
                                    const keys = Object.keys(msg.payload || {});
                                    const isScreensaver = currentMode() === 'screensaver';
                                    const isTransitionOnly =
                                        keys.length > 0 &&
                                        keys.every(k =>
                                            [
                                                'transitionEffect',
                                                'transitionIntervalSeconds',
                                            ].includes(k)
                                        );

                                    if (isScreensaver && isTransitionOnly) {
                                        // Ensure the change is visible immediately by forcing
                                        // a next transition (uses the newly selected effect).
                                        const nextTransitionEffect =
                                            window.appConfig?.transitionEffect;
                                        const changedEffect =
                                            prevTransitionEffect !== undefined &&
                                            nextTransitionEffect !== undefined &&
                                            prevTransitionEffect !== nextTransitionEffect;

                                        if (changedEffect) {
                                            setTimeout(() => {
                                                try {
                                                    window.PosterramaScreensaver?.showNextBackground?.(
                                                        {
                                                            forceNext: true,
                                                        }
                                                    );
                                                } catch (_) {
                                                    /* noop */
                                                }
                                            }, 50);
                                        }

                                        sendAck('ok');
                                        return;
                                    }
                                } catch (_) {
                                    /* noop */
                                }

                                // For most settings changes, reload the page to ensure they take effect
                                // Skip reload ONLY for mode-only changes (handled by mode.navigate command)
                                const isModeOnlyChange =
                                    Object.keys(msg.payload).length === 1 &&
                                    (msg.payload.mode !== undefined ||
                                        msg.payload.cinemaMode !== undefined);

                                // Also skip reload if ONLY wallartMode.enabled is changing (mode flag)
                                // But we still need to navigate if mode actually changed
                                const isWallartModeToggle =
                                    Object.keys(msg.payload).length === 1 &&
                                    msg.payload.wallartMode &&
                                    Object.keys(msg.payload.wallartMode).length === 1 &&
                                    msg.payload.wallartMode.enabled !== undefined;

                                // If wallartMode toggled, check if we need to navigate
                                if (isWallartModeToggle) {
                                    const newWallartEnabled = msg.payload.wallartMode.enabled;
                                    const newMode = window.appConfig?.cinemaMode
                                        ? 'cinema'
                                        : newWallartEnabled
                                          ? 'wallart'
                                          : 'screensaver';
                                    const curr = currentMode();
                                    if (curr !== newMode && window.PosterramaCore?.navigateToMode) {
                                        liveDbg(
                                            '[Live] wallartMode toggled, navigating to new mode',
                                            {
                                                from: curr,
                                                to: newMode,
                                            }
                                        );
                                        try {
                                            localStorage.setItem(
                                                'pr_just_navigated_mode',
                                                Date.now().toString()
                                            );
                                        } catch (_) {
                                            /* localStorage may not be available in some contexts */
                                        }
                                        window.PosterramaCore.navigateToMode(newMode);
                                        return;
                                    }
                                }

                                if (!isModeOnlyChange && !isWallartModeToggle) {
                                    liveDbg('[Live] settings.apply triggering debounced reload', {
                                        reason: 'settings changed',
                                        keys: Object.keys(msg.payload),
                                    });
                                    // Use debounced reload to batch multiple rapid changes
                                    // This prevents WebSocket disconnect issues when user makes
                                    // multiple settings changes in Home Assistant quickly
                                    debouncedReload(2000); // 2 second debounce window
                                }

                                sendAck('ok');
                                return;
                            } catch (e) {
                                liveDbg('[Live] settings.apply failed:', e);
                                sendAck('error', String(e?.message || e));
                                return;
                            }
                        }

                        // Fallback to mgmt command handler
                        liveDbg('[Live] delegating to handleCommand', { type: msg.type });
                        // For commands that may reload/reset, ack first then perform action
                        const typ = msg.type || '';
                        if (
                            typ === 'core.mgmt.reload' ||
                            typ === 'core.mgmt.reset' ||
                            typ === 'core.mgmt.clearCache' ||
                            typ === 'core.mgmt.swUnregister'
                        ) {
                            sendAck('ok');
                            handleCommand({ type: msg.type, payload: msg.payload });
                            return;
                        }
                        // For others, attempt to execute and then ack
                        try {
                            handleCommand({ type: msg.type, payload: msg.payload });
                            sendAck('ok');
                            // Report the new state now; the next regular heartbeat can take a while
                            if (/^(power|playback)\./.test(typ)) setTimeout(sendHeartbeat, 250);
                        } catch (e) {
                            sendAck('error', String(e && e.message ? e.message : e));
                        }
                    } else if (msg.kind === 'sync-tick') {
                        // Forward sync-tick to runtime slideshow for transition alignment
                        try {
                            if (typeof window.__posterramaOnSyncTick === 'function') {
                                window.__posterramaOnSyncTick(msg.payload || {});
                            }
                        } catch (_) {
                            /* ignore sync handler errors */
                        }
                    } else if (msg.kind === 'media-updated') {
                        // The server has a new playlist, e.g. after other libraries were chosen
                        window.PosterramaCore?.refreshMediaSoon?.();
                    } else if (msg.kind === 'apply-settings' && msg.payload) {
                        // Apply partial settings live if a global applySettings is exposed
                        try {
                            console.log(
                                '%c[apply-settings] Received',
                                'background: #0066ff; color: white; padding: 2px 6px;',
                                {
                                    keys: Object.keys(msg.payload || {}),
                                    cinemaMode: msg.payload.cinemaMode,
                                    wallartEnabled: msg.payload.wallartMode?.enabled,
                                }
                            );
                            liveDbg('[Live] WS apply-settings received', {
                                keys: Object.keys(msg.payload || {}),
                            });

                            // Check if mode changed - requires navigation, not just settings update
                            const payload = msg.payload || {};
                            const newCinemaMode = payload.cinemaMode;
                            const newWallartEnabled = payload.wallartMode?.enabled;

                            // Determine new mode from payload
                            let newMode = null;
                            if (newCinemaMode === true) {
                                newMode = 'cinema';
                            } else if (newWallartEnabled === true) {
                                newMode = 'wallart';
                            } else if (newCinemaMode === false && newWallartEnabled === false) {
                                newMode = 'screensaver';
                            }

                            const curr = currentMode();

                            console.log(
                                '%c[apply-settings] Mode check',
                                'background: #0066ff; color: white; padding: 2px 6px;',
                                {
                                    currentMode: curr,
                                    newMode: newMode,
                                    willNavigate: newMode && curr !== newMode,
                                    hasNavigateToMode: !!window.PosterramaCore?.navigateToMode,
                                }
                            );

                            // Skip navigation in preview mode - the admin decides what a preview shows
                            const isPreview =
                                window.location.search.includes('preview=1') ||
                                (window.PosterramaCore?.isPreviewMode &&
                                    window.PosterramaCore.isPreviewMode());

                            // If mode changed, navigate to new mode (but not in preview mode)
                            if (
                                newMode &&
                                curr !== newMode &&
                                window.PosterramaCore?.navigateToMode &&
                                !isPreview
                            ) {
                                liveDbg('[Live] apply-settings detected mode change, navigating', {
                                    from: curr,
                                    to: newMode,
                                });
                                try {
                                    localStorage.setItem(
                                        'pr_just_navigated_mode',
                                        Date.now().toString()
                                    );
                                } catch (_) {
                                    /* localStorage may not be available */
                                }
                                window.PosterramaCore.navigateToMode(newMode);
                                return; // Don't apply settings, page will reload
                            }

                            // No mode change - apply settings live
                            if (typeof window.applySettings === 'function') {
                                window.debugLog &&
                                    window.debugLog('DEVICE_MGMT_WS_APPLY_SETTINGS', {
                                        keys: Object.keys(msg.payload || {}),
                                        payload: msg.payload,
                                    });
                                window.applySettings(msg.payload);
                                // Not a command, but we can optionally ack to log reception
                                try {
                                    if (
                                        state.ws &&
                                        state.ws.readyState === WebSocket.OPEN &&
                                        msg.id
                                    ) {
                                        state.ws.send(
                                            JSON.stringify({
                                                kind: 'ack',
                                                id: msg.id,
                                                status: 'ok',
                                            })
                                        );
                                    }
                                } catch (_) {
                                    /* noop: ack send after apply-settings failed */
                                }
                            }
                        } catch (_) {
                            /* ignore applySettings errors */
                        }
                    }
                } catch (_) {
                    /* ignore ws message parse errors */
                }
            };
            ws.onclose = ev => {
                if (state.ws && state.ws !== ws) return; // Already replaced by a newer one
                state.ws = null;
                stopPingPongCheck(); // Stop health checks

                window.debugLog &&
                    window.debugLog('DEVICE_MGMT_WS_CLOSE', {
                        code: ev?.code,
                        reason: ev?.reason,
                        wasClean: ev?.wasClean,
                        reconnectAttempt: reconnection.attempts,
                    });
                try {
                    liveDbg('[Live] WS close', {
                        code: ev?.code,
                        reason: ev?.reason,
                        wasClean: ev?.wasClean,
                    });
                } catch (_) {
                    // ignore parse or handling errors
                }

                // Schedule reconnect with exponential backoff
                scheduleReconnect();
            };
            ws.onerror = err => {
                window.debugLog &&
                    window.debugLog('DEVICE_MGMT_WS_ERROR', {
                        error: err?.message || 'WebSocket error',
                        type: err?.type,
                        readyState: ws?.readyState,
                        reconnectAttempt: reconnection.attempts,
                    });
                try {
                    liveDbg('[Live] WS error', {
                        error: err?.message || 'WebSocket error',
                        reconnectAttempt: reconnection.attempts,
                    });
                } catch (_) {
                    // ignore logging errors
                }
                // Note: onclose will be called automatically after onerror
            };
        } catch (err) {
            window.debugLog &&
                window.debugLog('DEVICE_MGMT_WS_CONNECT_EXCEPTION', {
                    error: err?.message,
                    stack: err?.stack,
                    reconnectAttempt: reconnection.attempts,
                });
            liveDbg('[Live] WS connect exception, scheduling reconnect', {
                error: err?.message,
            });
            scheduleReconnect();
        }
    }

    // Legacy scheduleReconnect for backward compatibility (now uses new reconnection system)
    // This function might be called from other parts of the code
    async function handleCommand(cmd) {
        const type = cmd?.type || '';
        const payload = cmd?.payload;
        liveDbg('[Live] queued command received', { type });
        window.debugLog && window.debugLog('DEVICE_MGMT_COMMAND', { type, payload });
        switch (type) {
            case 'core.mgmt.enableRemoteLogs': {
                // payload: { enabled: boolean }
                try {
                    const enabled =
                        payload && typeof payload.enabled === 'boolean' ? payload.enabled : true;
                    setRemoteLogsEnabled(enabled);
                } catch (_) {
                    // ignore
                }
                break;
            }
            // Core management commands
            case 'core.mgmt.reload':
                window.debugLog && window.debugLog('DEVICE_MGMT_CMD_RELOAD', {});
                forceReload();
                break;
            case 'core.mgmt.swUnregister':
                await unregisterServiceWorkers();
                // reload after unregister to ensure a clean scope
                forceReload();
                break;
            case 'core.mgmt.reset':
                try {
                    await clearCaches();
                } catch (_) {
                    // ignore cache clear errors
                }
                try {
                    await unregisterServiceWorkers();
                } catch (_) {
                    // ignore SW unregister errors
                }
                forceReload();
                break;
            case 'core.mgmt.clearCache':
                await clearCaches();
                // optional reload after cache clear
                forceReload();
                break;
            // Playback and power commands (mirror WS behavior)
            case 'playback.prev': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    if (api.prev) {
                        liveDbg('[Live] invoking playback.prev (queued)');
                        return void api.prev();
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'playback.next': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    if (api.next) {
                        liveDbg('[Live] invoking playback.next (queued)');
                        return void api.next();
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'playback.pause': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    if (api.pause) {
                        liveDbg('[Live] invoking playback.pause (queued)');
                        return void api.pause();
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'playback.resume': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    if (api.resume) {
                        liveDbg('[Live] invoking playback.resume (queued)');
                        return void api.resume();
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'playback.toggle': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    // If explicit toggle is provided, base decision on runtime paused flag when available
                    const paused =
                        typeof window !== 'undefined' && window.__posterramaPaused != null
                            ? !!window.__posterramaPaused
                            : null;
                    if (paused === true && api.resume) {
                        liveDbg('[Live] invoking playback.resume (queued via toggle)');
                        return void api.resume();
                    }
                    if (paused === false && api.pause) {
                        liveDbg('[Live] invoking playback.pause (queued via toggle)');
                        return void api.pause();
                    }
                    // Fallback: if pause available prefer pause; else try resume
                    if (api.pause) {
                        liveDbg('[Live] invoking playback.pause (queued via toggle,fallback)');
                        return void api.pause();
                    }
                    if (api.resume) {
                        liveDbg('[Live] invoking playback.resume (queued via toggle,fallback)');
                        return void api.resume();
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'playback.pin':
            case 'playback.unpin': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    const action = type === 'playback.pin' ? api.pin : api.unpin;
                    if (action) {
                        liveDbg(`[Live] invoking ${type}`);
                        return void action();
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'power.off': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    if (api.powerOff) {
                        liveDbg('[Live] invoking power.off (queued)');
                        return void api.powerOff();
                    }
                    // Fallback: create simple power off overlay
                    liveDbg('[Live] power.off fallback - creating overlay');
                    const overlay = document.createElement('div');
                    overlay.id = 'posterrama-power-off-overlay';
                    overlay.style.cssText = `
                        position: fixed;
                        inset: 0;
                        background: #000;
                        z-index: 999999;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        color: rgba(255,255,255,0.3);
                        font-family: system-ui, -apple-system, sans-serif;
                        font-size: 24px;
                    `;
                    overlay.innerHTML = '<div>Display Off</div>';
                    document.body.appendChild(overlay);

                    // Mark as powered off
                    if (typeof window !== 'undefined') {
                        window.__posterramaPoweredOff = true;
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'power.on': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    if (api.powerOn) {
                        liveDbg('[Live] invoking power.on (queued)');
                        return void api.powerOn();
                    }
                    // Fallback: remove power off overlay if present
                    liveDbg('[Live] power.on fallback - removing overlay');
                    const overlay = document.getElementById('posterrama-power-off-overlay');
                    if (overlay) {
                        overlay.remove();
                    }

                    // Mark as powered on
                    if (typeof window !== 'undefined') {
                        window.__posterramaPoweredOff = false;
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'power.toggle': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    if (api.powerToggle) {
                        liveDbg('[Live] invoking power.toggle (queued)');
                        return void api.powerToggle();
                    }
                    // Fallback: toggle based on current state
                    liveDbg('[Live] power.toggle fallback');
                    const isPoweredOff = window.__posterramaPoweredOff || false;
                    if (isPoweredOff) {
                        // Currently off, turn on
                        const overlay = document.getElementById('posterrama-power-off-overlay');
                        if (overlay) overlay.remove();
                        window.__posterramaPoweredOff = false;
                    } else {
                        // Currently on, turn off
                        const overlay = document.createElement('div');
                        overlay.id = 'posterrama-power-off-overlay';
                        overlay.style.cssText = `
                            position: fixed;
                            inset: 0;
                            background: #000;
                            z-index: 999999;
                            display: flex;
                            align-items: center;
                            justify-content: center;
                            color: rgba(255,255,255,0.3);
                            font-family: system-ui, -apple-system, sans-serif;
                            font-size: 24px;
                        `;
                        overlay.innerHTML = '<div>Display Off</div>';
                        document.body.appendChild(overlay);
                        window.__posterramaPoweredOff = true;
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'remote.key': {
                try {
                    const api =
                        (typeof window !== 'undefined' && window.__posterramaPlayback) || {};
                    const key = (payload && payload.key) || '';
                    if (typeof api.remoteKey === 'function') {
                        liveDbg('[Live] invoking remote.key (queued)', { key });
                        return void api.remoteKey(key);
                    }
                    if (typeof api.navigate === 'function') {
                        liveDbg('[Live] invoking navigate (queued)', { key });
                        return void api.navigate(key);
                    }
                    // Fallbacks for common media keys
                    if (key === 'playpause') {
                        if (api.pause || api.resume) {
                            const paused =
                                typeof window !== 'undefined' && window.__posterramaPaused != null
                                    ? !!window.__posterramaPaused
                                    : null;
                            if (paused === true && api.resume) return void api.resume();
                            if (paused === false && api.pause) return void api.pause();
                        }
                    }
                } catch (_) {
                    // ignore unsupported API or runtime
                }
                break;
            }
            case 'mode.navigate': {
                try {
                    const target = (payload && payload.mode) || '';
                    const Core = typeof window !== 'undefined' ? window.PosterramaCore : null;
                    if (Core && typeof Core.navigateToMode === 'function') {
                        liveDbg('[Live] invoking Core.navigateToMode', { target });
                        // Set flag so we send immediate heartbeat after page reload
                        try {
                            localStorage.setItem('pr_just_navigated_mode', Date.now().toString());
                        } catch (_) {
                            /* ignore localStorage errors */
                        }
                        Core.navigateToMode(String(target || 'screensaver'));
                        return;
                    }
                } catch (_) {
                    // Core not available or navigation failed; ignore
                }
                break;
            }
            case 'mode.cycle': {
                try {
                    const Core = typeof window !== 'undefined' ? window.PosterramaCore : null;
                    if (Core && typeof Core.navigateToMode === 'function') {
                        // Determine current mode and cycle to next
                        const currentPath = window.location.pathname || '';
                        let nextMode = 'screensaver';
                        if (currentPath.includes('/screensaver')) {
                            nextMode = 'wallart';
                        } else if (currentPath.includes('/wallart')) {
                            nextMode = 'cinema';
                        } else if (currentPath.includes('/cinema')) {
                            nextMode = 'screensaver';
                        }
                        liveDbg('[Live] invoking Core.navigateToMode (cycle)', {
                            from: currentPath,
                            to: nextMode,
                        });
                        try {
                            localStorage.setItem('pr_just_navigated_mode', Date.now().toString());
                        } catch (_) {
                            /* ignore localStorage errors */
                        }
                        Core.navigateToMode(nextMode);
                        return;
                    }
                } catch (_) {
                    // Core not available or navigation failed; ignore
                }
                break;
            }
            default:
                // Unknown or unsupported command type
                break;
        }
    }

    // Prevent rapid reload loops: allow at most one reload every 8 seconds
    function safeReload(nextUrl) {
        window.debugLog && window.debugLog('DEVICE_MGMT_SAFE_RELOAD_CALLED', { nextUrl });
        try {
            const now = Date.now();
            const key = 'pr_last_reload_ts';
            const last = Number(localStorage.getItem(key) || '0');
            if (now - last < 8000) {
                // Too soon since last reload; skip
                window.debugLog &&
                    window.debugLog('DEVICE_MGMT_RELOAD_BLOCKED', {
                        timeSinceLast: now - last,
                        threshold: 8000,
                    });
                return;
            }
            localStorage.setItem(key, String(now));
        } catch (_) {
            // If localStorage unavailable, still proceed but we tried
        }

        window.debugLog &&
            window.debugLog('DEVICE_MGMT_RELOAD_EXECUTING', { nextUrl: nextUrl || 'reload' });
        try {
            if (nextUrl && typeof nextUrl === 'string') {
                window.location.replace(nextUrl);
            } else {
                window.location.reload();
            }
        } catch (_) {
            // Best-effort reload fallback
            try {
                window.location.href = nextUrl || window.location.href;
            } catch (_) {
                /* noop: rate-limit/backoff guard */
            }
        }
    }

    function forceReload() {
        window.debugLog && window.debugLog('DEVICE_MGMT_FORCE_RELOAD', {});
        try {
            const busted = cacheBustUrl(window.location.href);
            // Also remove known query params that can cause repeated actions
            try {
                const url = new URL(busted);
                ['pair', 'pairCode', 'pairToken', 'deviceReset', 'device', 'devreset'].forEach(k =>
                    url.searchParams.delete(k)
                );
                safeReload(url.toString());
                return;
            } catch (_) {
                // If URL API fails, just use busted
            }
            safeReload(busted);
        } catch (_) {
            safeReload();
        }
    }

    async function unregisterServiceWorkers() {
        if (!('serviceWorker' in navigator)) return;
        try {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(
                regs.map(r =>
                    r.unregister().catch(() => {
                        // ignore per-registration unregister errors
                    })
                )
            );
        } catch (_) {
            // ignore SW registry errors
        }
    }

    async function clearCaches() {
        if (!('caches' in window)) return;
        try {
            const keys = await caches.keys();
            await Promise.all(
                keys.map(k =>
                    caches.delete(k).catch(() => {
                        // ignore per-cache delete errors
                        return false;
                    })
                )
            );
        } catch (_) {
            // ignore cache deletion errors
        }
    }

    function startHeartbeat() {
        stopHeartbeat();

        // Check if we just navigated from mode.navigate command
        let justNavigated = false;
        try {
            const navTs = localStorage.getItem('pr_just_navigated_mode');
            if (navTs) {
                const elapsed = Date.now() - Number(navTs);
                // If navigation happened in last 10 seconds, it's recent enough
                if (elapsed < 10000) {
                    justNavigated = true;
                    liveDbg(
                        '[Live] Detected recent mode navigation, will send immediate heartbeat'
                    );
                }
                // Clear the flag
                localStorage.removeItem('pr_just_navigated_mode');
            }
        } catch (_) {
            /* ignore localStorage errors */
        }

        // Detect if we're in cinema mode (needs more time for media fetch)
        const isCinemaMode =
            document.body && document.body.dataset && document.body.dataset.mode === 'cinema';

        // If we just navigated to cinema, give more time for media to load
        // Otherwise use shorter delay for screensaver/wallart
        const firstIn = justNavigated
            ? isCinemaMode
                ? 1500
                : 500
            : 3000 + Math.floor(Math.random() * 2000);

        window.debugLog &&
            window.debugLog('DEVICE_MGMT_HEARTBEAT_START', {
                firstIn,
                justNavigated,
                isCinemaMode,
            });
        state.heartbeatTimer = setTimeout(() => {
            sendHeartbeat();
            state.heartbeatTimer = setInterval(sendHeartbeat, 20000);
        }, firstIn);
        // Also send one early beat once the runtime exposes current media to reduce initial mismatch
        try {
            let tries = 0;
            state.earlyBeatTimer = setInterval(() => {
                tries++;
                try {
                    const hasCurr =
                        typeof window !== 'undefined' &&
                        (window.__posterramaCurrentMediaId != null ||
                            (window.__posterramaCurrentMedia &&
                                (window.__posterramaCurrentMedia.title ||
                                    window.__posterramaCurrentMedia.posterUrl)));
                    if (hasCurr || tries > 6) {
                        clearInterval(state.earlyBeatTimer);
                        state.earlyBeatTimer = null;
                        // small debounce to let UI settle
                        setTimeout(
                            () => {
                                try {
                                    sendHeartbeat();
                                } catch (_) {
                                    /* noop */
                                }
                            },
                            hasCurr ? 150 : 500
                        );
                    }
                } catch (_) {
                    if (state.earlyBeatTimer) {
                        clearInterval(state.earlyBeatTimer);
                        state.earlyBeatTimer = null;
                    }
                }
            }, 300);
        } catch (_) {
            /* ignore early-beat probe errors */
        }

        // Event listeners: only add once, not on every startHeartbeat call
        if (!state.heartbeatListenersAdded) {
            state.heartbeatListenersAdded = true;

            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') {
                    // send a quick beat when user returns
                    sendHeartbeat();
                    reconnectNow();
                }
            });
            window.addEventListener('online', reconnectNow);

            // debounce small resize bursts
            let resizeDebounce;
            window.addEventListener('resize', () => {
                clearTimeout(resizeDebounce);
                resizeDebounce = setTimeout(sendHeartbeat, 500);
            });
        }

        // connect live channel
        connectWS();
    }

    function stopHeartbeat() {
        if (state.heartbeatTimer) {
            clearTimeout(state.heartbeatTimer);
            clearInterval(state.heartbeatTimer);
            state.heartbeatTimer = null;
        }
        if (state.earlyBeatTimer) {
            clearInterval(state.earlyBeatTimer);
            state.earlyBeatTimer = null;
        }
    }

    // A page can ask for this more than once, but a pairing code can only be used once
    let initPromise = null;
    function init(appConfig) {
        if (!initPromise) {
            initPromise = runInit(appConfig).catch(err => {
                initPromise = null;
                throw err;
            });
        }
        return initPromise;
    }

    async function runInit(appConfig) {
        state.appConfig = appConfig || {};

        // DISABLE device management completely on promo site
        if (appConfig && appConfig.promoBoxEnabled === true) {
            state.enabled = false;
            console.debug('[Device Mgmt] Disabled on promo site');
            return; // Skip all device management initialization
        }

        const { id, secret } = await loadIdentityAsync();

        // Without an answer a known screen just goes on. A new one waits, as the server also has
        // to tell whether it needs the "Connect this screen" card.
        let bypass = await bypassProbe;
        for (
            let wait = 2000;
            bypass === null && !(id && secret);
            wait = Math.min(wait * 2, 30000)
        ) {
            await new Promise(resolve => setTimeout(resolve, wait));
            bypassProbe = askBypass();
            bypass = await bypassProbe;
        }
        if (bypass) {
            console.info('[DeviceMgmt] Bypass active (probe) – skipping initialization.');
            state.enabled = false;
            window.PosterramaDevice = { init: () => {}, getState: () => null, bypass: true };
            return;
        }

        state.deviceId = id;
        state.deviceSecret = secret;
        state.installId = getInstallId();
        const hasIdentity = !!(id && secret);

        // Device management is always enabled (unless promo site explicitly disables it above).
        state.enabled = true;

        // If URL contains a reset hint, force identity reset and re-register.
        try {
            const sp = new URLSearchParams(window.location.search);
            // Pairing claim: allow ?pair=CODE or ?pairCode=CODE to adopt an existing device
            const pairCode = sp.get('pairCode') || sp.get('pair');
            const pairToken = sp.get('pairToken') || sp.get('token');
            if (pairCode && pairCode.trim()) {
                try {
                    const res = await fetch('/api/devices/pair', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', ...idHeaders() },
                        body: JSON.stringify({
                            code: pairCode.trim(),
                            token: pairToken || undefined,
                        }),
                    });
                    if (res.ok) {
                        const data = await res.json();
                        // Save new identity and reload
                        await saveIdentity(data.deviceId, data.secret);
                        state.deviceId = data.deviceId;
                        state.deviceSecret = data.secret;
                        // Clean the URL to avoid repeating
                        try {
                            const url = new URL(window.location.href);
                            url.searchParams.delete('pair');
                            url.searchParams.delete('pairCode');
                            url.searchParams.delete('pairToken');
                            window.history.replaceState({}, document.title, url.toString());
                        } catch (_) {
                            // ignore URL cleanup errors
                        }
                        // Reload to pick up the new identity cleanly
                        forceReload();
                        return;
                    } else {
                        // Pairing failed; remove params and continue normally
                        try {
                            const url = new URL(window.location.href);
                            url.searchParams.delete('pair');
                            url.searchParams.delete('pairCode');
                            url.searchParams.delete('pairToken');
                            window.history.replaceState({}, document.title, url.toString());
                        } catch (_) {
                            // ignore URL cleanup errors (pairing failed)
                        }
                    }
                } catch (_) {
                    // ignore pairing request errors
                }
            }
            const shouldReset =
                sp.get('deviceReset') === '1' ||
                sp.get('device') === 'reset' ||
                sp.get('devreset') === '1';
            if (shouldReset) {
                // Clean the URL (no param) to avoid loops
                try {
                    const url = new URL(window.location.href);
                    ['deviceReset', 'device', 'devreset'].forEach(k => url.searchParams.delete(k));
                    window.history.replaceState({}, document.title, url.toString());
                } catch (_) {
                    // ignore URL cleanup errors
                }
                // Perform reset + reload for clarity
                if (
                    window.PosterramaDevice &&
                    typeof window.PosterramaDevice.resetIdentity === 'function'
                ) {
                    window.PosterramaDevice.resetIdentity();
                    return; // prevent starting old heartbeat
                }
            }
        } catch (_) {
            // ignore store.setItem errors
        }

        // If no identity yet OR identity is invalid on server, check if user wants to skip setup
        let needsSetup = !hasIdentity;

        if (hasIdentity) {
            console.log('🔍 [DEBUG] Checking if device is still registered on server');
            console.log(
                '  - secret from localStorage:',
                state.deviceSecret ? 'present' : 'MISSING'
            );
            try {
                const res = await checkRegistrationStatus(state.deviceId, state.deviceSecret);
                if (res.skipped) {
                    console.log('  → Skipping device check due to cooldown/in-flight');
                } else if (res.rateLimited) {
                    console.log(
                        '  → Rate limited on device check; will assume registered during cooldown'
                    );
                } else if (res.ok && res.data) {
                    console.log('  - Server response:', res.data);
                    if (!res.data.isRegistered) {
                        console.log('  → Device not registered on server, clearing local identity');
                        // Mark this hardware ID as deleted to prevent auto-recovery
                        try {
                            const hwId = state.hardwareId || getHardwareId();
                            if (hwId) {
                                localStorage.setItem(`posterrama-device-deleted-${hwId}`, 'true');
                                console.log(
                                    '  → Marked hardware ID as deleted, auto-recovery blocked'
                                );
                            }
                        } catch (_) {
                            /* ignore localStorage errors */
                        }
                        clearIdentity();
                        state.deviceId = null;
                        state.deviceSecret = null;
                        needsSetup = true;
                    } else if (res.data.reason === 'secret_required') {
                        console.log('  → Device registered but secret missing, forcing setup');
                        clearIdentity();
                        state.deviceId = null;
                        state.deviceSecret = null;
                        needsSetup = true;
                    } else {
                        console.log('  → Device is registered on server, skipping setup');
                    }
                } else {
                    console.log('  → Device check failed, assuming device is registered');
                }
            } catch (error) {
                console.log('  → Device check error, assuming registered:', error && error.message);
                needsSetup = false;
            }
        } else {
            console.log(
                '🔍 [DEBUG] No local identity found, checking if device exists on server with hardware ID'
            );

            // Allow disabling auto-recovery for testing via localStorage flag
            let autoRecoveryDisabled = false;
            try {
                const hardwareId = getHardwareId();

                // Check if auto-recovery is manually disabled (testing)
                autoRecoveryDisabled =
                    localStorage.getItem('posterrama-disable-auto-recovery') === 'true';

                // Check if this hardware ID was previously deleted (permanent block)
                const wasDeleted =
                    localStorage.getItem(`posterrama-device-deleted-${hardwareId}`) === 'true';

                if (autoRecoveryDisabled) {
                    console.log('  ⚠️  Auto-recovery DISABLED via localStorage flag');
                } else if (wasDeleted) {
                    console.log('  ⚠️  This device was previously deleted, auto-recovery blocked');
                    autoRecoveryDisabled = true;
                }
            } catch (_) {
                /* ignore localStorage errors */
            }

            // Try to recover identity by checking if our hardware ID is registered
            if (!autoRecoveryDisabled) {
                try {
                    const hardwareId = getHardwareId();
                    console.log('  - Generated hardware ID:', hardwareId);

                    const res = await checkRegistrationStatus(hardwareId);

                    if (res.ok && res.data) {
                        const result = res.data;
                        console.log('  - Server response for hardware ID:', result);

                        if (result.isRegistered) {
                            console.log(
                                '  → Device found on server with hardware ID, attempting automatic recovery'
                            );

                            // Try to automatically re-adopt this device since it's already registered with our hardware ID
                            try {
                                const recoveryResponse = await fetch('/api/devices/register', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    // No name or location: the server keeps those of the device
                                    body: JSON.stringify({ hardwareId }),
                                });

                                if (recoveryResponse.ok) {
                                    const recoveryData = await recoveryResponse.json();
                                    console.log('  → Automatic recovery successful:', recoveryData);

                                    // Save the recovered identity
                                    await saveIdentity(recoveryData.deviceId, recoveryData.secret);
                                    state.deviceId = recoveryData.deviceId;
                                    state.deviceSecret = recoveryData.secret;

                                    console.log('  → Local identity restored, skipping setup');

                                    // Enable device management and start heartbeat immediately
                                    state.enabled = true;

                                    // Start heartbeat (will send early beat when media detected)
                                    try {
                                        console.log('  → Starting heartbeat system');
                                        startHeartbeat();
                                    } catch (heartbeatError) {
                                        console.log(
                                            '  → Heartbeat start failed:',
                                            heartbeatError.message
                                        );
                                    }

                                    needsSetup = false;
                                } else {
                                    console.log('  → Automatic recovery failed, will show setup');
                                    needsSetup = true;
                                }
                            } catch (recoveryError) {
                                console.log('  → Recovery error:', recoveryError.message);
                                needsSetup = true;
                            }
                        } else {
                            console.log('  → Hardware ID not found on server, setup required');
                            needsSetup = true;
                        }
                    } else if (res.rateLimited || res.skipped) {
                        console.log(
                            '  → Rate-limited or skipped hardware ID check; deferring setup prompt'
                        );
                        needsSetup = true;
                    } else {
                        console.log('  → Server check failed, will show setup');
                        needsSetup = true;
                    }
                } catch (error) {
                    console.log('  → Network error checking hardware ID:', error.message);
                    needsSetup = true;
                }
            } else {
                // Auto-recovery disabled, always show setup
                console.log('  → Skipping auto-recovery, will show setup');
                needsSetup = true;
            }
        }

        console.log('🔍 [DEBUG] Setup decision: needsSetup =', needsSetup);

        if (needsSetup) {
            // Check if user previously chose to skip device setup
            let skipSetup = false;
            try {
                skipSetup = localStorage.getItem('posterrama-skip-device-setup') === 'true';
            } catch (_) {
                /* ignore localStorage errors */
            }

            if (!skipSetup) {
                await showWelcomeOverlay();
                // After overlay resolves, re-load identity and enable
                const next = await loadIdentityAsync();
                if (!next.id || !next.secret) {
                    state.enabled = false;
                    return; // user closed or failed; keep idle
                }
                state.deviceId = next.id;
                state.deviceSecret = next.secret;
                state.enabled = true;
            } else {
                // User chose to skip setup, disable device management
                state.enabled = false;
                // Add subtle setup button to runtime interface
                addSetupButton();
                return;
            }
        }

        // Start heartbeat system (includes early beat when media detected)
        startHeartbeat();
    }

    // Expose minimal debug helpers for testing without server roundtrip
    window.PosterramaDevice = {
        init,
        getState: () => {
            // Return current device state for header injection
            return {
                deviceId: state.deviceId,
                deviceSecret: state.deviceSecret,
                installId: state.installId || getInstallId(),
                hardwareId: state.hardwareId || getHardwareId(),
                enabled: state.enabled,
            };
        },
        beat: () => {
            try {
                return sendHeartbeat();
            } catch (_) {
                /* ignore */
            }
        },
        resetIdentity: async () => {
            try {
                await clearIdentity();
                state.deviceId = null;
                state.deviceSecret = null;
                // force a quick re-register + reload for clarity
                registerIfNeeded().then(() => {
                    try {
                        // Debounced reload to avoid loops
                        safeReload();
                    } catch (_) {
                        // ignore reload errors
                    }
                });
            } catch (_) {
                // ignore resetIdentity errors
            }
        },
        showSetup: () => {
            try {
                // Remove skip flag if set
                localStorage.removeItem('posterrama-skip-device-setup');
                // Remove setup button if present
                const btn = document.getElementById('pr-setup-btn');
                if (btn) btn.remove();
                // Show setup overlay
                return showWelcomeOverlay();
            } catch (_) {
                // ignore showSetup errors
            }
        },
        debugHandle: async cmd => {
            try {
                await handleCommand(cmd);
            } catch (_) {
                // ignore debugHandle errors
            }
        },
        debugBeat: () => {
            try {
                return sendHeartbeat();
            } catch (_) {
                // ignore debugBeat errors
            }
        },
        getInstallId,
        getHardwareId,
    };
})();
