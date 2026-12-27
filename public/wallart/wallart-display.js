// Wallart module: begin extracting wallart-specific helpers from script.js

(function initWallartModule() {
    // Reset pause state on page load (fresh start = not paused)
    // This ensures admin UI is updated correctly when display refreshes
    try {
        window.__posterramaPaused = false;
    } catch (_) {
        /* ignore */
    }

    window.debugLog && window.debugLog('WALLART_MODULE_INIT', { timestamp: Date.now() });
    try {
        // Apply wallart orientation with auto detection and flipped support
        function applyWallartOrientation(orientation) {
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
                    resolvedOrientation =
                        window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
                }
            }

            // Add resolved orientation class
            body.classList.add(`orientation-${resolvedOrientation}`);
            console.log(
                '[Wallart] Applied orientation:',
                resolvedOrientation,
                'from:',
                orientation
            );
            console.log('[Wallart] Body classes:', body.className);
        }

        const logDebug = msg => {
            try {
                window.logger && typeof window.logger.debug === 'function'
                    ? window.logger.debug(msg)
                    : console.debug(msg);
            } catch (_) {
                /* noop: debug log optional */
            }
        };

        // --- Ambient overlay helpers (extracted for reuse) ---
        const ensureAmbientOverlay = () => {
            try {
                let ambient = document.getElementById('wallart-ambient-overlay');
                if (!ambient) {
                    ambient = document.createElement('div');
                    ambient.id = 'wallart-ambient-overlay';
                    document.body.appendChild(ambient);
                }
                return ambient;
            } catch (_) {
                /* best-effort UI helper */
                return null;
            }
        };

        const updateAmbientFromGrid = gridEl => {
            try {
                const ambient = ensureAmbientOverlay();
                if (!ambient || !gridEl) return;
                const imgs = Array.from(gridEl.querySelectorAll('img')).slice(0, 24);
                if (imgs.length === 0) return;

                let r = 18,
                    g = 23,
                    b = 34;
                let count = 1;

                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                canvas.width = 8;
                canvas.height = 8;

                for (const img of imgs) {
                    try {
                        ctx.clearRect(0, 0, 8, 8);
                        ctx.drawImage(img, 0, 0, 8, 8);
                        const data = ctx.getImageData(2, 2, 4, 4).data;
                        for (let i = 0; i < data.length; i += 4) {
                            r += data[i];
                            g += data[i + 1];
                            b += data[i + 2];
                            count++;
                        }
                    } catch (_) {
                        /* cross-origin or not ready */
                    }
                }
                r = Math.round(r / count);
                g = Math.round(g / count);
                b = Math.round(b / count);

                const comp = [255 - r, 255 - g, 255 - b].map(v => Math.max(24, Math.min(220, v)));
                const start = `rgba(${r}, ${g}, ${b}, 0.9)`;
                const end = `rgba(${comp[0]}, ${comp[1]}, ${comp[2]}, 0.9)`;
                const nextBg = `linear-gradient(135deg, ${start} 0%, ${end} 100%)`;
                ambient.style.background = nextBg;
                ambient.style.opacity = '0.5';
            } catch (_) {
                /* best-effort UI helper */
            }
        };

        const updateAmbientFromImage = img => {
            try {
                const ambient = ensureAmbientOverlay();
                if (!ambient || !img) return;

                let r = 18,
                    g = 23,
                    b = 34;
                let count = 1;

                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                canvas.width = 8;
                canvas.height = 8;

                try {
                    ctx.clearRect(0, 0, 8, 8);
                    ctx.drawImage(img, 0, 0, 8, 8);
                    const data = ctx.getImageData(2, 2, 4, 4).data;
                    for (let i = 0; i < data.length; i += 4) {
                        r += data[i];
                        g += data[i + 1];
                        b += data[i + 2];
                        count++;
                    }
                } catch (_) {
                    /* cross-origin or not ready */
                }

                r = Math.round(r / count);
                g = Math.round(g / count);
                b = Math.round(b / count);

                const comp = [255 - r, 255 - g, 255 - b].map(v => Math.max(24, Math.min(220, v)));
                const start = `rgba(${r}, ${g}, ${b}, 0.9)`;
                const end = `rgba(${comp[0]}, ${comp[1]}, ${comp[2]}, 0.9)`;
                const nextBg = `linear-gradient(135deg, ${start} 0%, ${end} 100%)`;
                ambient.style.background = nextBg;
                ambient.style.opacity = '0.5';
            } catch (_) {
                /* best-effort UI helper */
            }
        };

        // Internal module state (kept minimal, per-page)
        const _state = {
            wallartGrid: null,
            layoutInfo: null,
            layoutVariant: 'classic',
            wallartConfig: {},
            appConfig: {},
            mediaQueue: [],
            currentPosters: [],
            usedPosters: new Set(),
            refreshTimeout: null,
            paused: false,
            refreshNow: null,
            startRetries: 0,
            startTimer: null,
            mediaFetchPromise: null,
            running: false,
            cells: [],
            cards: null,
        };

        const prefersReducedMotion = () => {
            try {
                return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            } catch (_) {
                return false;
            }
        };

        // Throttled live heartbeat trigger to reflect updates immediately
        // Trigger immediate heartbeat on poster change
        // Simple debounce to prevent duplicate calls within 500ms
        const triggerLiveBeat = () => {
            try {
                const dev = window.PosterramaDevice;
                if (!dev || typeof dev.beat !== 'function') return;
                const now = Date.now();
                const until = window.__posterramaBeatCooldownUntil || 0;
                if (now < until) return;
                window.__posterramaBeatCooldownUntil = now + 500;
                dev.beat();
            } catch (_) {
                /* noop */
            }
        };

        // Playback API and keyboard handling are shared by all layouts and survive a rebuild, so
        // they are set up only once per page.
        let pauseIndicatorEl = null;
        let controlsInstalled = false;
        const installControls = () => {
            if (controlsInstalled) return;
            controlsInstalled = true;

            // === Pause Indicator (shared between playback API and keyboard handler) ===
            const createPauseIndicator = () => {
                if (pauseIndicatorEl) return;
                pauseIndicatorEl = document.createElement('div');
                pauseIndicatorEl.className = 'wallart-pause-indicator';
                pauseIndicatorEl.innerHTML = `
                            <div class="pause-icon">
                                <span class="pause-bar"></span>
                                <span class="pause-bar"></span>
                            </div>
                            <span class="pause-text">PAUSED</span>
                        `;
                pauseIndicatorEl.style.cssText = `
                            position: fixed;
                            top: 50%;
                            left: 50%;
                            transform: translate(-50%, -50%) scale(0.8);
                            display: flex;
                            flex-direction: column;
                            align-items: center;
                            gap: 1rem;
                            padding: 2rem 3rem;
                            background: rgba(0, 0, 0, 0.3);
                            backdrop-filter: blur(10px);
                            -webkit-backdrop-filter: blur(10px);
                            border-radius: 16px;
                            border: 1px solid rgba(255, 255, 255, 0.1);
                            opacity: 0;
                            visibility: hidden;
                            transition: opacity 0.3s ease, transform 0.3s ease, visibility 0.3s;
                            z-index: 10050;
                        `;
                const icon = pauseIndicatorEl.querySelector('.pause-icon');
                if (icon) icon.style.cssText = 'display: flex; gap: 0.5rem;';
                pauseIndicatorEl.querySelectorAll('.pause-bar').forEach(bar => {
                    bar.style.cssText =
                        'display: block; width: 0.75rem; height: 3rem; background: #fff; border-radius: 0.25rem;';
                });
                const text = pauseIndicatorEl.querySelector('.pause-text');
                if (text)
                    text.style.cssText =
                        'font-size: 1.25rem; font-weight: 600; color: #fff; letter-spacing: 0.2em; text-transform: uppercase;';
                document.body.appendChild(pauseIndicatorEl);
            };

            const showPauseIndicator = () => {
                // Check if pause indicator is enabled in config (default: true)
                const cfg = window.appConfig || window.__serverConfig;
                if (cfg?.pauseIndicator?.enabled === false) return;
                if (!pauseIndicatorEl) createPauseIndicator();
                pauseIndicatorEl.style.opacity = '1';
                pauseIndicatorEl.style.visibility = 'visible';
                pauseIndicatorEl.style.transform = 'translate(-50%, -50%) scale(1)';
            };

            const hidePauseIndicator = () => {
                if (pauseIndicatorEl) {
                    pauseIndicatorEl.style.opacity = '0';
                    pauseIndicatorEl.style.visibility = 'hidden';
                    pauseIndicatorEl.style.transform = 'translate(-50%, -50%) scale(0.8)';
                }
            };

            // Minimal playback hooks so device-mgmt commands log and act
            try {
                window.__posterramaPlayback = {
                    next: () => {
                        try {
                            _state.paused = false;
                            _state.isPinned = false;
                            _state.pinnedMediaId = null;
                            window.__posterramaPaused = false;
                            hidePauseIndicator();
                            _state.refreshNow && _state.refreshNow();
                            triggerLiveBeat();
                        } catch (_) {
                            /* ignore playback next */
                        }
                    },
                    prev: () => {
                        try {
                            _state.paused = false;
                            _state.isPinned = false;
                            _state.pinnedMediaId = null;
                            window.__posterramaPaused = false;
                            hidePauseIndicator();
                            _state.refreshNow && _state.refreshNow();
                            triggerLiveBeat();
                        } catch (_) {
                            /* ignore playback prev */
                        }
                    },
                    pause: () => {
                        _state.paused = true;
                        try {
                            window.__posterramaPaused = true;
                        } catch (_) {
                            /* ignore flag */
                        }
                        showPauseIndicator();
                        try {
                            triggerLiveBeat();
                        } catch (_) {
                            /* noop */
                        }
                    },
                    resume: () => {
                        _state.paused = false;
                        _state.isPinned = false;
                        _state.pinnedMediaId = null;
                        try {
                            window.__posterramaPaused = false;
                        } catch (_) {
                            /* ignore flag */
                        }
                        hidePauseIndicator();
                        try {
                            triggerLiveBeat();
                        } catch (_) {
                            /* noop */
                        }
                        try {
                            _state.refreshNow && _state.refreshNow();
                        } catch (_) {
                            /* ignore refresh */
                        }
                    },
                    remoteKey: key => {
                        try {
                            switch (key) {
                                case 'left':
                                    window.__posterramaPlayback.prev();
                                    break;
                                case 'right':
                                    window.__posterramaPlayback.next();
                                    break;
                            }
                        } catch (_) {
                            /* ignore remote key */
                        }
                    },
                };
            } catch (_) {
                /* expose playback best-effort */
            }

            // === D-pad / Remote Control Keyboard Handler ===
            try {
                const togglePause = () => {
                    if (_state.paused) {
                        window.__posterramaPlayback.resume();
                    } else {
                        window.__posterramaPlayback.pause();
                    }
                };

                document.addEventListener('keydown', e => {
                    const tag = e.target && e.target.tagName;
                    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

                    switch (e.key) {
                        case 'ArrowRight':
                            e.preventDefault();
                            window.__posterramaPlayback.next();
                            break;
                        case 'ArrowLeft':
                            e.preventDefault();
                            window.__posterramaPlayback.prev();
                            break;
                        case ' ':
                        case 'Enter':
                        case 'MediaPlayPause':
                            e.preventDefault();
                            togglePause();
                            break;
                        case 'MediaPause':
                            e.preventDefault();
                            if (!_state.paused) {
                                window.__posterramaPlayback.pause();
                            }
                            break;
                        case 'MediaPlay':
                            e.preventDefault();
                            if (_state.paused) {
                                window.__posterramaPlayback.resume();
                            }
                            break;
                    }
                });
            } catch (_) {
                /* D-pad init best-effort */
            }
        };

        const posterId = poster => poster && (poster.id || poster.title || poster.posterUrl);

        // Ids of the posters around a position: touching along a side, or at a corner only
        const getNeighbors = (cell, cells, posters) => {
            const adjacent = new Set();
            const diagonal = new Set();
            if (!cell) return { adjacent, diagonal };
            cells.forEach((other, i) => {
                if (other === cell || !posters[i]) return;
                // Distance between the two rectangles: 0 = touching
                const dr = Math.max(other.r - (cell.r + cell.h), cell.r - (other.r + other.h));
                const dc = Math.max(other.c - (cell.c + cell.w), cell.c - (other.c + other.w));
                if (dr > 0 || dc > 0) return;
                (dr === 0 && dc === 0 ? diagonal : adjacent).add(posterId(posters[i]));
            });
            return { adjacent, diagonal };
        };

        // Fetch media through the page helper, with at most one request at a time
        const requestMedia = () => {
            if (_state.mediaFetchPromise || typeof window.fetchMedia !== 'function') return;
            const promise = Promise.resolve()
                .then(() => window.fetchMedia(true))
                .catch(() => false)
                .then(() => {
                    if (_state.mediaFetchPromise === promise) _state.mediaFetchPromise = null;
                });
            _state.mediaFetchPromise = promise;
        };

        // Identifies where the media comes from, to discard a refresh that a settings change overtook
        const mediaSourceKey = () => {
            const mode = window.appConfig?.wallartMode || {};
            return JSON.stringify([
                mode.gamesOnly === true,
                mode.musicMode?.enabled === true,
                mode.musicMode?.displayStyle,
                mode.layoutVariant,
            ]);
        };

        let mediaRefreshStarted = false;
        const startMediaRefresh = () => {
            if (mediaRefreshStarted || !window.PosterramaCore?.startMediaRefresh) return;
            mediaRefreshStarted = true;
            window.PosterramaCore.startMediaRefresh(async () => {
                if (typeof window.fetchMediaItems !== 'function') return true;
                const source = mediaSourceKey();
                const items = await window.fetchMediaItems(true);
                if (!Array.isArray(items) || items.length === 0) return false;
                if (source === mediaSourceKey()) api.updateMediaQueue(items);
                return true;
            });
        };

        // The layout is computed in pixels, so rebuild it after the screen size changes
        let resizeTimer = null;
        let builtSize = { w: 0, h: 0 };
        const onResize = () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (!_state.running) return;
                const w = window.innerWidth;
                const h = window.innerHeight;
                // Ignore small height changes: a mobile address bar that slides in or out
                const heightChange = Math.abs(h - builtSize.h) / Math.max(1, builtSize.h);
                if (w === builtSize.w && heightChange < 0.15) return;
                applyWallartOrientation(window.appConfig?.wallartMode?.orientation || 'auto');
                api.start(_state.wallartConfig);
            }, 400);
        };
        window.addEventListener('resize', onResize);
        window.addEventListener('orientationchange', onResize);

        const api = {
            // Replace the media list without changing what is on screen. The array is updated in
            // place because the running timers hold a reference to it.
            updateMediaQueue(items) {
                if (!Array.isArray(items) || items.length === 0) return;
                const queue = _state.mediaQueue;
                queue.length = 0;
                items.forEach(item => queue.push(item));
                window.mediaQueue = queue;

                _state.usedPosters.clear();
                _state.currentPosters.forEach(poster => {
                    const id = poster && (poster.id || poster.title || poster.posterUrl);
                    if (id) _state.usedPosters.add(id);
                });

                if (_state.cards) _state.cards.updateMedia(queue);
                if (window.ParallaxScrolling && window.ParallaxScrolling.isActive()) {
                    window.ParallaxScrolling.setPosters(queue);
                }
            },
            // Pure helper: compute grid sizing and placement
            calculateLayout(density = 'medium') {
                const screenWidth = window.innerWidth;
                const screenHeight = window.innerHeight;
                const isPortrait = screenHeight > screenWidth;
                const isMobile = screenWidth <= 768; // Mobile breakpoint
                const isPromoSite = document.body.classList.contains('promo-site');

                // Check if music mode is enabled - use square aspect ratio (1:1) for albums
                const isMusicMode = window.appConfig?.wallartMode?.musicMode?.enabled === true;
                const musicConfig = window.appConfig?.wallartMode?.musicMode || {};

                // Music density uses same values as wallart (low/medium/high/ludicrous)
                // No mapping needed - direct pass-through

                // Poster aspect ratio: 2/3 for movies, 1/1 for music albums (ALWAYS SQUARE!)
                // Music mode: variable SIZES of squares, not aspect ratios
                const posterAspectRatio = isMusicMode ? 1 : 2 / 3; // width/height

                // Adjust available screen height for promo site when promo box is visible
                let availableHeight = screenHeight;
                if (isPromoSite) {
                    const promoBox = document.getElementById('promo-box');
                    if (promoBox && !document.body.classList.contains('wallart-mode')) {
                        const promoBoxHeight = promoBox.offsetHeight || 120; // fallback height
                        availableHeight = screenHeight - promoBoxHeight * 0.8; // Give some margin
                    }
                }

                // Optimize for both desktop and mobile with different density factors
                let densityFactors;
                if (isMobile || isPortrait) {
                    densityFactors = { low: 0.25, medium: 0.2, high: 0.167, ludicrous: 0.11 };
                } else {
                    densityFactors = { low: 0.15, medium: 0.12, high: 0.09, ludicrous: 0.07 };
                }
                // Use music density if in music mode, otherwise use wallart density
                const effectiveDensity =
                    isMusicMode && musicConfig.density ? musicConfig.density : density;
                let densityFactor = densityFactors[effectiveDensity] || densityFactors['medium'];

                const isHeroGrid = window.wallartConfig?.layoutVariant === 'heroGrid';
                if (window.IS_PREVIEW && !isHeroGrid) {
                    densityFactor = densityFactor * 0.5; // Double the effective density for preview (classic layouts only)
                }

                // The cells fill the screen exactly, edge to edge. Pick the number of columns (close
                // to the density setting) and rows for which a cell comes closest to the shape of a
                // poster; the images are cropped slightly to make up for the difference.
                const wantedCols = Math.max(
                    1,
                    Math.floor(screenWidth / Math.max(1, Math.round(screenWidth * densityFactor)))
                );
                let cols = wantedCols;
                let finalRows = 1;
                let bestScore = Infinity;
                [wantedCols, wantedCols + 1, wantedCols - 1].forEach(candidate => {
                    if (candidate < 1) return;
                    const idealHeight = screenWidth / candidate / posterAspectRatio;
                    const candidateRows = Math.max(1, Math.round(availableHeight / idealHeight));
                    const stretch = availableHeight / candidateRows / idealHeight;
                    // Only leave the configured density for a clearly better fit
                    const score =
                        Math.abs(Math.log(stretch)) + (candidate === wantedCols ? 0 : 0.04);
                    if (score < bestScore) {
                        bestScore = score;
                        cols = candidate;
                        finalRows = candidateRows;
                    }
                });

                const finalPosterWidth = screenWidth / cols;
                const finalPosterHeight = availableHeight / finalRows;
                const gridWidth = screenWidth;
                const gridHeight = availableHeight;
                const gridLeft = 0;
                const gridTop = 0;

                const posterCount = cols * finalRows;
                const bufferedCount = Math.ceil(posterCount * 1.5);
                const coverage = ((gridWidth * gridHeight) / (screenWidth * availableHeight)) * 100;

                logDebug(
                    `Wallart Layout: ${cols}x${finalRows} = ${posterCount} posters, ${Math.round(coverage)}% coverage, ${Math.round(finalPosterWidth)}x${Math.round(finalPosterHeight)}px each`
                );

                return {
                    minPosterWidth: finalPosterWidth,
                    posterCount: posterCount,
                    totalNeeded: bufferedCount,
                    columns: cols,
                    rows: finalRows,
                    actualPosterWidth: finalPosterWidth,
                    actualPosterHeight: finalPosterHeight,
                    gridTop: gridTop,
                    gridLeft: gridLeft,
                    totalGridHeight: gridHeight,
                    coverage: Math.round(coverage),
                    shiftDistance: finalPosterHeight,
                };
            },
            // Start wallart cycle with module-owned lifecycle (idempotent)
            start(cfg) {
                try {
                    const wallartConfig = { ...(cfg || {}), ...(window.wallartConfig || {}) };

                    // Reset per-start one-shot signals (e.g., loader hide on first poster)
                    _state.__contentReadySignaled = false;

                    window.debugLog &&
                        window.debugLog('WALLART_START_CALLED', {
                            hasConfig: !!cfg,
                            retryCount: _state.startRetries || 0,
                        });

                    // Reuse global appConfig/mediaQueue when available to avoid duplicate fetches
                    const appConfig = window.appConfig || {};
                    const mediaQueue = Array.isArray(window.mediaQueue) ? window.mediaQueue : [];

                    // If no media yet, try to fetch then retry shortly to avoid blank screen
                    if (!mediaQueue || mediaQueue.length === 0) {
                        window.debugLog &&
                            window.debugLog('WALLART_NO_MEDIA_RETRY', {
                                retryCount: _state.startRetries || 0,
                            });

                        // Keep trying, less often over time: the server can still be building its
                        // playlist, or can be unreachable for a while
                        const delay = Math.min(30000, 600 * Math.pow(1.4, _state.startRetries));
                        _state.startRetries++;
                        requestMedia();
                        clearTimeout(_state.startTimer);
                        _state.startTimer = setTimeout(() => api.start(wallartConfig), delay);
                        return;
                    }

                    // Reset retry counter on successful start
                    _state.startRetries = 0;
                    window.debugLog &&
                        window.debugLog('WALLART_START_WITH_MEDIA', {
                            mediaCount: mediaQueue.length,
                        });

                    // Stop whatever is still running before building the new layout
                    api.stop();
                    installControls();
                    startMediaRefresh();
                    builtSize = { w: window.innerWidth, h: window.innerHeight };

                    // Parallax depth has its own runtime. It consists of nothing but movement, so
                    // with reduced motion the regular grid is shown instead.
                    const isParallax =
                        String(wallartConfig.animationType || '').toLowerCase() ===
                            'parallaxdepth' && !prefersReducedMotion();
                    if (isParallax && window.ParallaxScrolling) {
                        _state.running = true;
                        _state.layoutVariant = wallartConfig.layoutVariant || 'classic';
                        _state.wallartConfig = wallartConfig;
                        _state.appConfig = appConfig;
                        _state.mediaQueue = mediaQueue;
                        _state.currentPosters = [];
                        _state.usedPosters = new Set();
                        _state.refreshNow = () => window.ParallaxScrolling.advance();

                        window.ParallaxScrolling.init(wallartConfig, mediaQueue);
                        window.__posterramaCurrentMedia = mediaQueue[0];
                        window.__posterramaCurrentMediaId =
                            mediaQueue[0].id || mediaQueue[0].title || mediaQueue[0].posterUrl;
                        window.__posterramaPaused = _state.paused;
                        window.dispatchEvent(new Event('posterrama:content-ready'));
                        triggerLiveBeat();
                        return;
                    }
                    if (isParallax) {
                        console.error('[Wallart] ParallaxScrolling module not loaded, using grid');
                    }

                    // Ensure grid exists via helper
                    window.debugLog && window.debugLog('WALLART_CREATE_GRID_START', {});
                    const created = api.runtime.createGridElement(wallartConfig);
                    const wallartGrid = created.gridEl;
                    const layoutInfo = created.layoutInfo;
                    window.debugLog &&
                        window.debugLog('WALLART_CREATE_GRID_DONE', {
                            hasGrid: !!wallartGrid,
                            hasLayout: !!layoutInfo,
                        });
                    if (!wallartGrid || !layoutInfo) return;
                    _state.running = true;

                    const layoutVariant = wallartConfig.layoutVariant || 'classic';

                    // Populate grid and compute initial state
                    window.debugLog && window.debugLog('WALLART_INIT_GRID_START', {});
                    const posterCount = Number(layoutInfo.posterCount) || 0;
                    const init = api.runtime.initializeGrid({
                        wallartGrid,
                        layoutInfo,
                        layoutVariant,
                        wallartConfig,
                        appConfig,
                        mediaQueue,
                        posterCount,
                    });
                    const currentPosters = init?.currentPosters || [];
                    const usedPosters = init?.usedPosters || new Set();
                    window.debugLog &&
                        window.debugLog('WALLART_INIT_GRID_DONE', {
                            postersCount: currentPosters.length,
                        });

                    // Persist module state
                    _state.wallartGrid = wallartGrid;
                    _state.layoutInfo = layoutInfo;
                    _state.layoutVariant = layoutVariant;
                    _state.wallartConfig = wallartConfig;
                    _state.appConfig = appConfig;
                    _state.mediaQueue = mediaQueue;
                    _state.currentPosters = currentPosters;
                    _state.usedPosters = usedPosters;
                    _state.cells = init?.cells || [];
                    _state.cards = init?.cards || null;
                    window.debugLog && window.debugLog('WALLART_STATE_PERSISTED', {});

                    // Preload first visible posters for better LCP (Largest Contentful Paint)
                    try {
                        if (currentPosters && currentPosters.length > 0) {
                            const preloadCount = Math.min(6, currentPosters.length);
                            for (let i = 0; i < preloadCount; i++) {
                                const poster = currentPosters[i];
                                const posterUrl = poster?.posterUrl || poster?.poster_path;
                                if (posterUrl) {
                                    const preloadImg = new Image();
                                    preloadImg.fetchPriority = i === 0 ? 'high' : 'low';
                                    preloadImg.src = posterUrl;
                                }
                            }
                        }
                    } catch (_) {
                        /* optional performance optimization */
                    }

                    // Expose read-only getter for device-mgmt heartbeats
                    try {
                        if (!Object.getOwnPropertyDescriptor(window, '__wallartCurrentPosters')) {
                            Object.defineProperty(window, '__wallartCurrentPosters', {
                                get() {
                                    return _state.currentPosters;
                                },
                            });
                        }
                    } catch (_) {
                        /* optional */
                    }

                    // Compute refresh interval logic (mirrors legacy). Read on every tick, so a
                    // changed tempo takes effect without a rebuild.
                    let refreshInterval = 0;
                    let maxRandomVariation = 0;
                    const updateTiming = () => {
                        const cfg = _state.wallartConfig || wallartConfig;
                        const refreshRate = cfg.refreshRate || cfg.randomness || 5;
                        const randomness = cfg.randomness || 0;
                        const baseInterval = 25000; // slowest
                        const minInterval = 2000; // fastest clamp
                        refreshInterval = Math.max(
                            minInterval,
                            baseInterval - (refreshRate - 1) * 2555
                        );
                        maxRandomVariation =
                            randomness > 0
                                ? Math.round(refreshInterval * 0.4 * (randomness / 10))
                                : 0;
                    };

                    // Tick function (adapted from legacy refreshSinglePoster)
                    const refreshTick = () => {
                        window.debugLog && window.debugLog('WALLART_REFRESH_TICK', {});
                        updateTiming();
                        try {
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_PAUSED_CHECK', {
                                    paused: !!_state.paused,
                                    isPinned: !!_state.isPinned,
                                });
                            // Respect paused state or pinned state (used by remote controls)
                            if (_state.paused || _state.isPinned) {
                                _state.refreshTimeout = setTimeout(refreshTick, 2000);
                                return;
                            }
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_EXTRACT_STATE', {});
                            const { wallartGrid, currentPosters, usedPosters } = _state;
                            const mediaQueue = _state.mediaQueue;
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_VALIDATION', {
                                    hasGrid: !!wallartGrid,
                                    postersCount: currentPosters?.length || 0,
                                    mediaCount: mediaQueue?.length || 0,
                                });
                            if (
                                !wallartGrid ||
                                currentPosters.length === 0 ||
                                mediaQueue.length === 0
                            ) {
                                window.debugLog &&
                                    window.debugLog('WALLART_REFRESH_NO_DATA', {
                                        hasGrid: !!wallartGrid,
                                        postersCount: currentPosters.length,
                                        mediaCount: mediaQueue.length,
                                    });
                                _state.refreshTimeout = setTimeout(refreshTick, 5000);
                                return; // nothing to do yet
                            }
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_GET_CONFIG', {});
                            // Use _state.wallartConfig to get latest settings (may be updated by preview)
                            const currentConfig = _state.wallartConfig || wallartConfig;
                            const animationType =
                                currentConfig.animationType ||
                                currentConfig.animationPack ||
                                'fade';

                            const packType = String(animationType).toLowerCase();

                            // Determine poster transition effect
                            // If packType is a burst pattern, use fade for individual posters
                            // Otherwise, use the packType as the poster transition
                            const burstPatterns = ['staggered', 'ripple', 'scanline'];
                            const posterTransition = burstPatterns.includes(packType)
                                ? 'fade'
                                : packType;

                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_QUERY_DOM', {
                                    packType,
                                    posterTransition,
                                });
                            const tileEls = wallartGrid.querySelectorAll('.wallart-poster-item');
                            const cols = parseInt(wallartGrid.dataset.columns || '0', 10);
                            const rows = parseInt(wallartGrid.dataset.rows || '0', 10);
                            const total = currentPosters.length;
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_DOM_QUERIED', {
                                    tileCount: tileEls.length,
                                    cols,
                                    rows,
                                    total,
                                });
                            if (!cols || !rows || tileEls.length === 0) {
                                _state.refreshTimeout = setTimeout(refreshTick, 5000);
                                return;
                            }

                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_DEFINE_HELPERS', {});
                            // Helper to get a new poster (uses module helper)
                            const getUnique = (excludeId, index) =>
                                api.runtime.getUniqueRandomPoster(
                                    currentPosters,
                                    usedPosters,
                                    mediaQueue,
                                    excludeId,
                                    getNeighbors(_state.cells[index], _state.cells, currentPosters)
                                );

                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_CHECK_PACK_TYPE', {
                                    packType,
                                });
                            // Burst-style packs
                            if (
                                packType === 'staggered' ||
                                packType === 'ripple' ||
                                packType === 'scanline'
                            ) {
                                const rr =
                                    wallartConfig.refreshRate || wallartConfig.randomness || 5;
                                const base = 4 + Math.round(rr / 3);
                                let burstSize = Math.min(
                                    Math.max(base, Math.ceil(total * 0.06)),
                                    12
                                );
                                burstSize = Math.max(3, Math.min(burstSize, total));

                                let indices = Array.from({ length: total }, (_, i) => i);
                                if (wallartGrid.dataset.heroGrid === 'true') {
                                    indices = indices.filter(
                                        i => tileEls[i]?.dataset?.hero !== 'true'
                                    );
                                }

                                let ordered = [];
                                const delays = new Map();
                                const cooldownSets = Array.isArray(window._wallartRecentUpdates)
                                    ? window._wallartRecentUpdates
                                    : [];
                                const cooldown = new Set();
                                try {
                                    for (const s of cooldownSets)
                                        s && s.forEach && s.forEach(i => cooldown.add(i));
                                } catch (_) {
                                    /* ignore */
                                }

                                if (packType === 'staggered') {
                                    const withDiag = indices.map(i => ({
                                        i,
                                        row: Math.floor(i / cols),
                                        col: i % cols,
                                        diag: Math.floor(i / cols) + (i % cols),
                                    }));
                                    const byDiag = new Map();
                                    for (const item of withDiag) {
                                        if (!byDiag.has(item.diag)) byDiag.set(item.diag, []);
                                        byDiag.get(item.diag).push(item);
                                    }
                                    window._wallartDiagFlip = !window._wallartDiagFlip;
                                    let diags = Array.from(byDiag.keys()).sort((a, b) => a - b);
                                    if (window._wallartDiagFlip) diags.reverse();
                                    const startOffset = Math.floor(Math.random() * diags.length);
                                    diags = diags
                                        .slice(startOffset)
                                        .concat(diags.slice(0, startOffset));
                                    const diagQuota = total >= 60 ? 2 : 1;
                                    const picked = [];
                                    for (const d of diags) {
                                        const group = byDiag.get(d) || [];
                                        group.sort(() => Math.random() - 0.5);
                                        for (
                                            let k = 0;
                                            k < Math.min(diagQuota, group.length);
                                            k++
                                        ) {
                                            picked.push(group[k]);
                                            if (picked.length >= burstSize) break;
                                        }
                                        if (picked.length >= burstSize) break;
                                    }
                                    const chosen = picked.map(p => p.i);
                                    const filtered = chosen.filter(i => !cooldown.has(i));
                                    if (
                                        filtered.length >= Math.max(3, Math.floor(burstSize * 0.7))
                                    ) {
                                        ordered = filtered.slice(0, burstSize);
                                    } else {
                                        ordered = filtered
                                            .concat(chosen.filter(i => !filtered.includes(i)))
                                            .slice(0, burstSize);
                                    }
                                    for (const i of ordered) {
                                        const r = Math.floor(i / cols);
                                        const c = i % cols;
                                        const diag = r + c;
                                        const jitter = Math.floor(Math.random() * 90);
                                        const checker = ((r + c) % 2) * 25;
                                        delays.set(i, diag * 80 + jitter + checker);
                                    }
                                } else if (packType === 'ripple') {
                                    const originIndex = Math.floor(Math.random() * total);
                                    const oc = originIndex % cols;
                                    const orow = Math.floor(originIndex / cols);
                                    const withDistance = indices.map(i => {
                                        const row = Math.floor(i / cols);
                                        const col = i % cols;
                                        const dist = Math.hypot(col - oc, row - orow);
                                        const ring = Math.max(0, Math.floor(dist));
                                        return { i, row, col, dist, ring };
                                    });
                                    const rr2 =
                                        wallartConfig.refreshRate || wallartConfig.randomness || 5;
                                    let targetBurst = Math.ceil(total * 0.1) + Math.floor(rr2 / 2);
                                    targetBurst = Math.max(
                                        6,
                                        Math.min(targetBurst, Math.ceil(total * 0.22), 24)
                                    );
                                    const byRing = new Map();
                                    for (const item of withDistance) {
                                        if (!byRing.has(item.ring)) byRing.set(item.ring, []);
                                        byRing.get(item.ring).push(item);
                                    }
                                    const rings = Array.from(byRing.keys()).sort((a, b) => a - b);
                                    const ringQuota = total >= 60 ? 3 : 2;
                                    const picked = [];
                                    for (const ring of rings) {
                                        const group = byRing.get(ring) || [];
                                        group.sort(() => Math.random() - 0.5);
                                        for (
                                            let k = 0;
                                            k < Math.min(ringQuota, group.length);
                                            k++
                                        ) {
                                            picked.push(group[k]);
                                            if (picked.length >= targetBurst) break;
                                        }
                                        if (picked.length >= targetBurst) break;
                                    }
                                    if (picked.length < targetBurst) {
                                        const remaining = withDistance
                                            .filter(x => !picked.some(p => p.i === x.i))
                                            .sort((a, b) => a.dist - b.dist)
                                            .slice(0, targetBurst - picked.length);
                                        picked.push(...remaining);
                                    }
                                    const chosen = picked.map(p => p.i);
                                    const filtered = chosen.filter(i => !cooldown.has(i));
                                    if (
                                        filtered.length >=
                                        Math.max(3, Math.floor(targetBurst * 0.7))
                                    ) {
                                        ordered = filtered.slice(0, targetBurst);
                                    } else {
                                        ordered = filtered
                                            .concat(chosen.filter(i => !filtered.includes(i)))
                                            .slice(0, targetBurst);
                                    }
                                    for (const p of picked) {
                                        const jitter = Math.floor(Math.random() * 120);
                                        const checker = ((p.row + p.col) % 2) * 30;
                                        delays.set(p.i, p.ring * 140 + jitter + checker);
                                    }
                                } else if (packType === 'scanline') {
                                    if (typeof window._wallartScanline === 'undefined') {
                                        window._wallartScanline = { row: 0, dir: 1 };
                                    }
                                    const s = window._wallartScanline;
                                    const thickness = rows >= 6 ? 2 : 1;
                                    const rowsToUpdate = [];
                                    for (let t = 0; t < thickness; t++) {
                                        const r = s.row + t * s.dir;
                                        if (r >= 0 && r < rows) rowsToUpdate.push(r);
                                    }
                                    s.row += s.dir;
                                    if (s.row >= rows - 1 || s.row <= 0) {
                                        s.dir *= -1;
                                        s.row = Math.max(0, Math.min(rows - 1, s.row));
                                    }
                                    const chosen = [];
                                    for (const r of rowsToUpdate) {
                                        for (let c = 0; c < cols; c++) chosen.push(r * cols + c);
                                    }
                                    let chosenFiltered = chosen.filter(i => !cooldown.has(i));
                                    if (
                                        chosenFiltered.length <
                                        Math.max(3, Math.floor(chosen.length * 0.6))
                                    ) {
                                        chosenFiltered = chosen;
                                    }
                                    ordered = chosenFiltered;
                                    window._wallartScanlineFlip = !window._wallartScanlineFlip;
                                    for (const i of ordered) {
                                        const r = Math.floor(i / cols);
                                        const c = i % cols;
                                        const base = window._wallartScanlineFlip ? c : cols - 1 - c;
                                        const jitter = Math.floor(Math.random() * 40);
                                        delays.set(i, base * 45 + (r % rows) * 10 + jitter);
                                    }
                                }

                                // Execute burst
                                let maxDelay = 0;
                                window.debugLog &&
                                    window.debugLog('WALLART_REFRESH_TICK_EXECUTE_BURST', {
                                        orderedCount: ordered.length,
                                    });
                                for (const idx of ordered) {
                                    const delay = delays.get(idx) || 0;
                                    if (delay > maxDelay) maxDelay = delay;
                                    setTimeout(() => {
                                        const targetElement = tileEls[idx];
                                        if (!targetElement) return;
                                        const currentPosterAtPosition = currentPosters[idx];
                                        const currentPosterId = currentPosterAtPosition
                                            ? currentPosterAtPosition.id ||
                                              currentPosterAtPosition.title ||
                                              currentPosterAtPosition.posterUrl
                                            : null;
                                        const next = getUnique(currentPosterId, idx);
                                        if (!next) return;
                                        if (currentPosterAtPosition && currentPosterId)
                                            usedPosters.delete(currentPosterId);
                                        currentPosters[idx] = next;
                                        targetElement.dataset.posterId =
                                            next.id || next.title || String(idx);
                                        window.debugLog &&
                                            window.debugLog('WALLART_REFRESH_TICK_BEFORE_ANIMATE', {
                                                idx,
                                                posterTransition,
                                            });
                                        const fn = window.animatePosterChange || null;
                                        if (fn && typeof fn === 'function')
                                            fn(targetElement, next, posterTransition);
                                        window.debugLog &&
                                            window.debugLog('WALLART_REFRESH_TICK_AFTER_ANIMATE', {
                                                idx,
                                            });
                                        // Keep heartbeat focused on hero; do not override current media here
                                    }, delay);
                                }
                                try {
                                    window._wallartRecentUpdates = Array.isArray(
                                        window._wallartRecentUpdates
                                    )
                                        ? window._wallartRecentUpdates
                                        : [];
                                    window._wallartRecentUpdates.push(new Set(ordered));
                                    if (window._wallartRecentUpdates.length > 3) {
                                        window._wallartRecentUpdates.shift();
                                    }
                                } catch (_) {
                                    /* ignore */
                                }

                                const randomFactor = Math.random() * Math.random();
                                const isNegative = Math.random() < 0.5;
                                const randomVariation =
                                    (isNegative ? -1 : 1) * randomFactor * maxRandomVariation;
                                const nextInterval = Math.max(
                                    200,
                                    refreshInterval + randomVariation
                                );
                                const padding = 250;
                                _state.refreshTimeout = setTimeout(
                                    refreshTick,
                                    nextInterval + maxDelay + padding
                                );
                                return; // done
                            }

                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_SINGLE_TILE_PATH', {});
                            // Single-tile update path
                            let randomPosition;
                            let attempts = 0;
                            do {
                                randomPosition = Math.floor(Math.random() * currentPosters.length);
                                attempts++;
                            } while (
                                randomPosition === window.lastWallartPosition &&
                                currentPosters.length > 1 &&
                                attempts < 20
                            );
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_RANDOM_POSITION_SELECTED', {
                                    randomPosition,
                                });
                            if (wallartGrid.dataset.heroGrid === 'true') {
                                if (tileEls[randomPosition]?.dataset?.hero === 'true') {
                                    const candidates = Array.from(tileEls)
                                        .map((_, i) => i)
                                        .filter(i => tileEls[i]?.dataset?.hero !== 'true');
                                    if (candidates.length > 0) {
                                        randomPosition =
                                            candidates[
                                                Math.floor(Math.random() * candidates.length)
                                            ];
                                    }
                                }
                            }
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_HERO_CHECK_DONE', {
                                    randomPosition,
                                });
                            window.lastWallartPosition = randomPosition;
                            const currentPosterAtPosition = currentPosters[randomPosition];
                            const currentPosterId = currentPosterAtPosition
                                ? currentPosterAtPosition.id ||
                                  currentPosterAtPosition.title ||
                                  currentPosterAtPosition.posterUrl
                                : null;
                            const next = getUnique(currentPosterId, randomPosition);
                            if (!next) {
                                _state.refreshTimeout = setTimeout(refreshTick, refreshInterval);
                                return;
                            }
                            if (currentPosterAtPosition && currentPosterId)
                                usedPosters.delete(currentPosterId);
                            currentPosters[randomPosition] = next;
                            const targetElement = tileEls[randomPosition];
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_SINGLE_BEFORE_ANIMATE', {
                                    randomPosition,
                                    posterTransition,
                                });
                            if (targetElement) {
                                targetElement.dataset.posterId =
                                    next.id || next.title || randomPosition;
                                const fn = window.animatePosterChange || null;
                                if (fn && typeof fn === 'function')
                                    fn(targetElement, next, posterTransition);
                                // Keep heartbeat focused on hero; do not override current media here
                            }
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_SINGLE_AFTER_ANIMATE', {
                                    randomPosition,
                                });
                            const randomFactor = Math.random() * Math.random();
                            const isNegative = Math.random() < 0.5;
                            const randomVariation =
                                (isNegative ? -1 : 1) * randomFactor * maxRandomVariation;
                            const nextInterval = Math.max(200, refreshInterval + randomVariation);
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_SCHEDULE_NEXT', {
                                    nextInterval,
                                });
                            _state.refreshTimeout = setTimeout(refreshTick, nextInterval);
                            window.debugLog && window.debugLog('WALLART_REFRESH_TICK_COMPLETE', {});
                        } catch (_) {
                            window.debugLog &&
                                window.debugLog('WALLART_REFRESH_TICK_ERROR', { error: String(_) });
                            // non-fatal: schedule another attempt to keep UI alive
                            _state.refreshTimeout = setTimeout(refreshTick, 3000);
                        }
                    };

                    // Start periodic refresh
                    // Expose a way for remote to force a tick
                    _state.refreshNow = () => {
                        try {
                            if (_state.refreshTimeout) clearTimeout(_state.refreshTimeout);
                        } catch (_) {
                            /* ignore clear */
                        }
                        refreshTick();
                    };
                    if (_state.refreshTimeout) clearTimeout(_state.refreshTimeout);
                    window.debugLog &&
                        window.debugLog('WALLART_SCHEDULE_REFRESH_TICK', { delayMs: 1200 });
                    if (_state.cards) {
                        // Artist and film cards rotate by themselves
                        _state.refreshNow = () => _state.cards && _state.cards.next();
                    } else {
                        _state.refreshTimeout = setTimeout(refreshTick, 1200);
                    }

                    // Seed current media for device-mgmt visibility (prefer hero if present)
                    try {
                        const first = currentPosters && currentPosters[0];
                        if (first) {
                            window.__posterramaCurrentMedia = first;
                            window.__posterramaCurrentMediaId =
                                first.id || first.title || first.posterUrl || null;
                            window.__posterramaPaused = _state.paused;
                        }
                    } catch (_) {
                        /* expose initial media best-effort */
                    }
                    // Initial beat handled near hero attach when applicable
                } catch (_) {
                    /* noop */
                }
            },
            // Stop/cleanup wallart cycle
            stop() {
                try {
                    // Stop parallax scrolling if active
                    if (window.ParallaxScrolling && window.ParallaxScrolling.isActive()) {
                        window.ParallaxScrolling.cleanup();
                    }

                    _state.running = false;
                    clearTimeout(_state.startTimer);
                    _state.startTimer = null;
                    _state.refreshNow = null;

                    // Artist and film cards run their own timers
                    _state.cards = null;
                    if (window.ArtistCards) window.ArtistCards.stop();
                    if (window.FilmCards) window.FilmCards.stop();

                    // Stop normal wallart grid
                    if (_state.refreshTimeout) {
                        clearTimeout(_state.refreshTimeout);
                        _state.refreshTimeout = null;
                    }
                    if (window.wallartHeroTimer) {
                        clearInterval(window.wallartHeroTimer);
                        window.wallartHeroTimer = null;
                    }
                    const grid = document.getElementById('wallart-grid');
                    if (grid) grid.remove();
                    const ambient = document.getElementById('wallart-ambient-overlay');
                    if (ambient) ambient.remove();
                } catch (_) {
                    /* noop */
                }
            },
            ambient: {
                ensure: ensureAmbientOverlay,
                updateFromGrid: updateAmbientFromGrid,
                updateFromImage: updateAmbientFromImage,
            },
            // Create and attach the grid element using module's layout calculation
            runtime: {
                initializeGrid(params = {}) {
                    try {
                        // Local throttled heartbeat helper
                        const safeBeat = () => {
                            try {
                                const dev = window.PosterramaDevice;
                                if (!dev || typeof dev.beat !== 'function') return;
                                const now = Date.now();
                                const until = window.__posterramaBeatCooldownUntil || 0;
                                if (now < until) return;
                                window.__posterramaBeatCooldownUntil = now + 1500;
                                dev.beat();
                            } catch (_) {
                                /* noop */
                            }
                        };
                        const {
                            wallartGrid,
                            layoutInfo,
                            layoutVariant = 'classic',
                            wallartConfig = {},
                            appConfig = {},
                            mediaQueue = [],
                            posterCount: posterCountIn,
                        } = params || {};
                        if (!wallartGrid || !layoutInfo) return null;
                        // Every cell gets a poster: a small library is repeated
                        const posterCount = Number(posterCountIn || layoutInfo.posterCount) || 0;
                        if (posterCount <= 0 || !mediaQueue.length)
                            return { currentPosters: [], usedPosters: new Set() };

                        // Check for artist-cards mode - use separate module
                        const isMusicMode = appConfig?.wallartMode?.musicMode?.enabled === true;
                        const musicConfig = appConfig?.wallartMode?.musicMode || {};
                        const displayStyle = musicConfig.displayStyle || 'covers-only';

                        if (isMusicMode && displayStyle === 'artist-cards' && window.ArtistCards) {
                            const cards = window.ArtistCards.initialize({
                                container: wallartGrid,
                                mediaQueue,
                                appConfig,
                                wallartConfig,
                            });
                            return { ...cards, cards: window.ArtistCards };
                        }

                        const currentPosters = [];
                        const usedPosters = new Set();
                        const cells = []; // Position of each poster: row, column, height and width
                        let cards = null;

                        // Apply base grid CSS according to layoutInfo
                        const cols = layoutInfo.columns;
                        const rows = layoutInfo.rows;

                        // Check if parallaxDepth mode is enabled
                        const animationType = wallartConfig.animationType || 'fade';
                        const isParallaxDepth = animationType.toLowerCase() === 'parallaxdepth';
                        const parallaxConfig = wallartConfig.parallaxDepth || {};
                        const perspective = isParallaxDepth
                            ? parseInt(parallaxConfig.perspective) || 1000
                            : 0;

                        wallartGrid.style.cssText = `
                            display: grid !important;
                            grid-template-columns: repeat(${cols}, minmax(0, 1fr)) !important;
                            grid-template-rows: repeat(${rows}, minmax(0, 1fr)) !important;
                            gap: 0 !important;
                            padding: 0 !important;
                            margin: 0 !important;
                            background: transparent !important;
                            width: ${cols * layoutInfo.actualPosterWidth}px !important;
                            height: ${rows * layoutInfo.actualPosterHeight}px !important;
                            position: fixed !important;
                            top: ${layoutInfo.gridTop}px !important;
                            left: ${layoutInfo.gridLeft}px !important;
                            z-index: 10000 !important;
                            overflow: visible !important;
                            ${
                                isParallaxDepth
                                    ? `
                                perspective: ${perspective}px !important;
                                perspective-origin: 50% 50% !important;
                                transform-style: preserve-3d !important;
                            `
                                    : ''
                            }
                        `;
                        wallartGrid.dataset.columns = String(cols);
                        wallartGrid.dataset.rows = String(rows);

                        // Helper to request a unique poster from queue for a position in the grid
                        const pickUnique = (excludeId, cell) =>
                            api.runtime.getUniqueRandomPoster(
                                currentPosters,
                                usedPosters,
                                mediaQueue,
                                excludeId,
                                getNeighbors(cell, cells, currentPosters)
                            );

                        // Determine effective layout - Music mode overrides filmCards unless artist-cards is active
                        const isMusicModeEnabled =
                            appConfig?.wallartMode?.musicMode?.enabled === true;
                        const musicDisplayStyle = appConfig?.wallartMode?.musicMode?.displayStyle;
                        let effectiveLayoutVariant = layoutVariant;

                        // If Music Mode is enabled and layout is filmCards, override to classic unless artist-cards is the display style
                        if (
                            isMusicModeEnabled &&
                            layoutVariant === 'filmCards' &&
                            musicDisplayStyle !== 'artist-cards'
                        ) {
                            console.log(
                                '[Wallart Display] Music Mode enabled with non-artist-cards style, overriding filmCards layout to classic'
                            );
                            effectiveLayoutVariant = 'classic';
                        }

                        if (effectiveLayoutVariant === 'heroGrid') {
                            // Determine hero settings
                            const heroCfg = (wallartConfig.layoutSettings || {}).heroGrid || {};
                            const rawHeroSideValue =
                                heroCfg.heroSide || wallartConfig.heroSide || appConfig.heroSide;
                            const rawHeroSide = (rawHeroSideValue || '').toString().toLowerCase();
                            const heroSide = rawHeroSide === 'right' ? 'right' : 'left';
                            const heroRotValue =
                                heroCfg.heroRotationMinutes ??
                                wallartConfig.heroRotationMinutes ??
                                appConfig.heroRotationMinutes;
                            const heroRotationMinutes = Math.max(0, Number(heroRotValue) || 10);

                            // Determine poster transition for hero rotation
                            const animationType =
                                wallartConfig.animationType ||
                                wallartConfig.animationPack ||
                                'fade';
                            const burstPatterns = ['staggered', 'ripple', 'scanline'];
                            const heroPosterTransition = burstPatterns.includes(
                                animationType.toLowerCase()
                            )
                                ? 'fade'
                                : animationType.toLowerCase();

                            wallartGrid.dataset.layoutVariant = 'heroGrid';
                            wallartGrid.dataset.heroGrid = 'true';
                            wallartGrid.dataset.heroSide = heroSide;
                            wallartGrid.dataset.classicSoftTiles =
                                wallartConfig.classicSoftTiles === true ? 'true' : 'false';

                            // Compute hero span
                            const baseCellW = layoutInfo.actualPosterWidth;
                            const baseCellH = layoutInfo.actualPosterHeight;
                            const portraitMode = window.innerHeight > window.innerWidth;
                            const isMusicMode = appConfig?.wallartMode?.musicMode?.enabled === true;

                            let heroSpan;
                            let heroRowSpan;

                            if (portraitMode) {
                                heroSpan = 4; // 4x4
                                heroRowSpan = 4;
                                heroSpan = Math.max(2, Math.min(heroSpan, cols - 1));
                                heroRowSpan = Math.max(2, Math.min(heroRowSpan, rows - 1));
                            } else {
                                if (isMusicMode) {
                                    // For music mode: make hero PERFECTLY SQUARE (same rows as cols)
                                    // Use about 1/3 of the screen width
                                    heroSpan = Math.max(2, Math.min(Math.floor(cols / 3), rows));
                                    heroRowSpan = heroSpan; // SQUARE!
                                    // Ensure we don't take up the whole screen
                                    const minRemainingCols = Math.max(2, Math.ceil(cols * 0.25));
                                    if (heroSpan > cols - minRemainingCols) {
                                        heroSpan = Math.max(2, cols - minRemainingCols);
                                        heroRowSpan = heroSpan;
                                    }
                                    // Also check rows
                                    if (heroRowSpan > rows - 1) {
                                        heroRowSpan = Math.max(2, rows - 1);
                                        heroSpan = heroRowSpan;
                                    }
                                } else {
                                    // For movies: use 2:3 aspect ratio
                                    const aspectRatio = 2 / 3;
                                    const heroTargetW = Math.round(
                                        aspectRatio * (rows * baseCellH)
                                    );
                                    heroSpan = Math.max(1, Math.round(heroTargetW / baseCellW));
                                    const minRemainingCols = Math.max(2, Math.ceil(cols * 0.25));
                                    heroSpan = Math.min(heroSpan, cols - minRemainingCols);
                                    heroSpan = Math.max(2, heroSpan);
                                    heroRowSpan = rows; // Full height for movies
                                }
                            }

                            // Occupancy grid
                            const occupied = Array.from({ length: rows }, () =>
                                Array(cols).fill(false)
                            );

                            // Place hero first
                            const firstHero = pickUnique(null);
                            if (firstHero) {
                                currentPosters.push(firstHero);
                                cells.push({
                                    r: portraitMode
                                        ? rows >= heroRowSpan + 2
                                            ? Math.floor((rows - heroRowSpan) / 2)
                                            : 0
                                        : isMusicMode
                                          ? Math.max(0, Math.floor((rows - heroRowSpan) / 2))
                                          : 0,
                                    c: heroSide === 'left' ? 0 : cols - heroSpan,
                                    h: heroRowSpan,
                                    w: heroSpan,
                                });
                                const heroEl = api.runtime.createPosterElement(
                                    firstHero,
                                    0,
                                    heroSpan,
                                    layoutInfo.actualPosterWidth
                                );
                                if (!heroEl) throw new Error('Failed to create hero element');
                                const startCol = heroSide === 'left' ? 1 : cols - heroSpan + 1;
                                heroEl.style.gridColumn = `${startCol} / span ${heroSpan}`;

                                if (portraitMode) {
                                    const heroHeight = heroRowSpan || 4;
                                    if (rows >= heroHeight + 2) {
                                        const heroStartRow =
                                            Math.floor((rows - heroHeight) / 2) + 1;
                                        const heroEndRow = heroStartRow + heroHeight;
                                        heroEl.style.gridRow = `${heroStartRow} / ${heroEndRow}`;
                                    } else if (rows >= heroHeight) {
                                        heroEl.style.gridRow = `1 / ${heroHeight + 1}`;
                                    } else {
                                        heroEl.style.gridRow = `1 / -1`;
                                    }
                                } else {
                                    if (isMusicMode) {
                                        // For music: center the square hero vertically
                                        const heroStartRow = Math.max(
                                            1,
                                            Math.floor((rows - heroRowSpan) / 2) + 1
                                        );
                                        heroEl.style.gridRow = `${heroStartRow} / span ${heroRowSpan}`;
                                    } else {
                                        // For movies: full height
                                        heroEl.style.gridRow = `1 / -1`;
                                    }
                                }
                                heroEl.dataset.hero = 'true';
                                const heroImg = heroEl.querySelector('img');
                                if (heroImg) {
                                    heroImg.style.objectFit = 'cover';
                                    heroImg.style.objectPosition = 'center';
                                    heroImg.style.background = 'black';
                                    heroImg.style.transform = 'none';
                                }
                                heroEl.style.opacity = '0';
                                heroEl.style.transition = 'opacity 600ms ease';
                                setTimeout(() => (heroEl.style.opacity = '1'), 60);
                                wallartGrid.appendChild(heroEl);
                                try {
                                    if (!_state.__contentReadySignaled) {
                                        _state.__contentReadySignaled = true;
                                        window.dispatchEvent(new Event('posterrama:content-ready'));
                                    }
                                } catch (_) {
                                    /* best-effort */
                                }
                                // Expose hero as current media for device heartbeat
                                try {
                                    window.__posterramaCurrentMedia = firstHero;
                                    window.__posterramaCurrentMediaId =
                                        firstHero.id ||
                                        firstHero.title ||
                                        firstHero.posterUrl ||
                                        null;
                                    window.__posterramaPaused = _state.paused;
                                } catch (_) {
                                    /* best-effort hero exposure */
                                }
                                try {
                                    safeBeat();
                                } catch (_) {
                                    /* noop */
                                }

                                // Mark occupied
                                if (portraitMode) {
                                    const heroHeight = heroRowSpan || Math.min(4, rows);
                                    let heroStartRow = 0;
                                    if (rows >= heroHeight + 2) {
                                        heroStartRow = Math.floor((rows - heroHeight) / 2);
                                    }
                                    for (
                                        let r = heroStartRow;
                                        r < Math.min(rows, heroStartRow + heroHeight);
                                        r++
                                    ) {
                                        for (let c = 0; c < heroSpan; c++) {
                                            const colIdx =
                                                (heroSide === 'left' ? 0 : cols - heroSpan) + c;
                                            occupied[r][colIdx] = true;
                                        }
                                    }
                                } else {
                                    if (isMusicMode) {
                                        // For music: only mark the square hero area
                                        const heroStartRow = Math.max(
                                            0,
                                            Math.floor((rows - heroRowSpan) / 2)
                                        );
                                        for (
                                            let r = heroStartRow;
                                            r < Math.min(rows, heroStartRow + heroRowSpan);
                                            r++
                                        ) {
                                            for (let c = 0; c < heroSpan; c++) {
                                                const colIdx =
                                                    (heroSide === 'left' ? 0 : cols - heroSpan) + c;
                                                occupied[r][colIdx] = true;
                                            }
                                        }
                                    } else {
                                        // For movies: mark full height
                                        for (let r = 0; r < rows; r++) {
                                            for (let c = 0; c < heroSpan; c++) {
                                                const colIdx =
                                                    (heroSide === 'left' ? 0 : cols - heroSpan) + c;
                                                occupied[r][colIdx] = true;
                                            }
                                        }
                                    }
                                }

                                // Hero rotation timer (export to global for symmetry with legacy)
                                try {
                                    if (window.wallartHeroTimer) {
                                        clearInterval(window.wallartHeroTimer);
                                        window.wallartHeroTimer = null;
                                    }
                                    if (heroRotationMinutes > 0) {
                                        const ms = heroRotationMinutes * 60 * 1000;
                                        window.wallartHeroTimer = setInterval(() => {
                                            if (_state.paused || _state.isPinned) return;
                                            const currentHero = currentPosters[0];
                                            const excludeId = currentHero
                                                ? currentHero.id ||
                                                  currentHero.title ||
                                                  currentHero.posterUrl
                                                : null;
                                            const next = pickUnique(excludeId, cells[0]);
                                            if (!next) return;
                                            currentPosters[0] = next;
                                            const heroElNow =
                                                wallartGrid.querySelector('[data-hero="true"]');
                                            if (heroElNow) {
                                                const fn = window.animatePosterChange || null;
                                                if (fn && typeof fn === 'function')
                                                    fn(heroElNow, next, heroPosterTransition);
                                            }
                                            // Update heartbeat exposure to new hero
                                            try {
                                                window.__posterramaCurrentMedia = next;
                                                window.__posterramaCurrentMediaId =
                                                    next.id || next.title || next.posterUrl || null;
                                                window.__posterramaPaused = _state.paused;
                                            } catch (_) {
                                                /* noop */
                                            }
                                            try {
                                                safeBeat();
                                            } catch (_) {
                                                /* noop */
                                            }
                                        }, ms);
                                    }
                                } catch (_) {
                                    /* no-op: hero rotation timer cleanup */
                                }
                            }

                            // Placement helpers
                            const placeTile = (r, c, hSpan, wSpan, poster, orderIndex) => {
                                const el = api.runtime.createPosterElement(
                                    poster,
                                    orderIndex,
                                    Math.max(hSpan, wSpan),
                                    layoutInfo.actualPosterWidth
                                );
                                if (!el) return;
                                el.style.gridRow = `${r + 1} / span ${hSpan}`;
                                el.style.gridColumn = `${c + 1} / span ${wSpan}`;
                                el.style.opacity = '0';
                                el.style.transform = 'scale(0.96)';
                                el.style.transition = 'opacity 520ms ease, transform 600ms ease';
                                const delay = r * 70 + c * 55 + Math.floor(Math.random() * 50);
                                setTimeout(() => {
                                    el.style.opacity = '1';
                                    el.style.transform = 'scale(1)';
                                }, delay);
                                wallartGrid.appendChild(el);
                                try {
                                    if (!_state.__contentReadySignaled) {
                                        _state.__contentReadySignaled = true;
                                        window.dispatchEvent(new Event('posterrama:content-ready'));
                                    }
                                } catch (_) {
                                    /* best-effort */
                                }
                            };
                            const canPlace = (r, c, h, w) => {
                                if (r + h > rows || c + w > cols) return false;
                                for (let rr = 0; rr < h; rr++) {
                                    for (let cc = 0; cc < w; cc++) {
                                        if (occupied[r + rr][c + cc]) return false;
                                    }
                                }
                                return true;
                            };
                            const mark = (r, c, h, w) => {
                                for (let rr = 0; rr < h; rr++) {
                                    for (let cc = 0; cc < w; cc++) {
                                        occupied[r + rr][c + cc] = true;
                                    }
                                }
                            };

                            // Aim for varied sizes: large (3x3), mediums (2x2), then singles (1x1)
                            const heroArea = heroSpan * rows;
                            const areaCells = Math.max(0, cols * rows - heroArea);

                            // More dynamic distribution based on available space
                            let targetLarge = Math.floor(areaCells / 50); // ~2-4 large tiles
                            let targetMedium = Math.floor(areaCells / 15); // ~8-12 medium tiles

                            // Ensure minimums for visual variety
                            if (targetLarge < 1 && areaCells > 40) targetLarge = 1;
                            if (targetMedium < 5 && areaCells > 30) targetMedium = 5;

                            let counter = 0;

                            // Place large tiles (3x3)
                            const largeCandidates = [];
                            for (let r = 0; r < rows - 2; r++) {
                                for (let c = 0; c < cols - 2; c++) largeCandidates.push({ r, c });
                            }
                            largeCandidates.sort(() => Math.random() - 0.5);
                            let placedLarge = 0;
                            for (const { r, c } of largeCandidates) {
                                if (placedLarge >= targetLarge) break;
                                if (!canPlace(r, c, 3, 3)) continue;
                                const cell = { r, c, h: 3, w: 3 };
                                const poster = pickUnique(null, cell);
                                if (!poster) continue;
                                currentPosters.push(poster);
                                cells.push(cell);
                                placeTile(r, c, 3, 3, poster, ++counter);
                                mark(r, c, 3, 3);
                                placedLarge++;
                            }

                            // Place medium tiles (2x2)
                            const mediumCandidates = [];
                            for (let r = 0; r < rows - 1; r++) {
                                for (let c = 0; c < cols - 1; c++) mediumCandidates.push({ r, c });
                            }
                            mediumCandidates.sort(() => Math.random() - 0.5);
                            let placedMedium = 0;
                            for (const { r, c } of mediumCandidates) {
                                if (placedMedium >= targetMedium) break;
                                if (!canPlace(r, c, 2, 2)) continue;
                                const cell = { r, c, h: 2, w: 2 };
                                const poster = pickUnique(null, cell);
                                if (!poster) continue;
                                currentPosters.push(poster);
                                cells.push(cell);
                                placeTile(r, c, 2, 2, poster, ++counter);
                                mark(r, c, 2, 2);
                                placedMedium++;
                            }
                            // Fill remaining space with singles (1x1)
                            for (let r = 0; r < rows; r++) {
                                for (let c = 0; c < cols; c++) {
                                    if (occupied[r][c]) continue;
                                    const cell = { r, c, h: 1, w: 1 };
                                    const poster = pickUnique(null, cell);
                                    if (!poster) continue;
                                    currentPosters.push(poster);
                                    cells.push(cell);
                                    placeTile(r, c, 1, 1, poster, ++counter);
                                    occupied[r][c] = true;
                                }
                            }
                        } else if (effectiveLayoutVariant === 'filmCards') {
                            // Film Cards Spotlight - Director/Genre/Actor grouping (like artist-cards)
                            console.log('[Wallart Display] Using Film Cards spotlight layout');

                            const result = window.FilmCards
                                ? window.FilmCards.initialize({
                                      container: wallartGrid,
                                      mediaQueue: mediaQueue,
                                      appConfig: window.appConfig,
                                      isPreview: window.IS_PREVIEW === true,
                                  })
                                : null;

                            if (result && result.currentPosters.length > 0) {
                                cards = window.FilmCards;
                                // Hide loader as soon as FilmCards renders its first content.
                                if (!_state.__contentReadySignaled) {
                                    _state.__contentReadySignaled = true;
                                    window.dispatchEvent(new Event('posterrama:content-ready'));
                                }
                                currentPosters.push(...result.currentPosters);
                                result.usedPosters.forEach(id => usedPosters.add(id));
                                // Skip normal grid logic - FilmCards handles everything
                            } else {
                                console.warn(
                                    '[Wallart Display] No film cards to show, using classic layout'
                                );
                                effectiveLayoutVariant = 'classic';
                            }
                        }

                        if (effectiveLayoutVariant === 'classic') {
                            // Classic layout
                            wallartGrid.dataset.layoutVariant = 'classic';
                            wallartGrid.dataset.classicSoftTiles =
                                wallartConfig.classicSoftTiles === true ? 'true' : 'false';
                            const pack = (
                                wallartConfig.animationPack ||
                                (['staggered', 'ripple', 'scanline'].includes(
                                    (wallartConfig.animationType || '').toLowerCase()
                                )
                                    ? wallartConfig.animationType
                                    : null) ||
                                'staggered'
                            ).toLowerCase();
                            for (let i = 0; i < posterCount; i++) {
                                const cell = { r: Math.floor(i / cols), c: i % cols, h: 1, w: 1 };
                                const poster = pickUnique(null, cell);
                                if (!poster) break;
                                currentPosters.push(poster);
                                cells.push(cell);
                                const el = api.runtime.createPosterElement(
                                    poster,
                                    i,
                                    1,
                                    layoutInfo.actualPosterWidth
                                );
                                if (!el) continue;
                                if (pack === 'staggered') {
                                    el.style.opacity = '0';
                                    el.style.transform = 'scale(0.96)';
                                    el.style.transition =
                                        'opacity 500ms ease, transform 600ms ease';
                                    const delay = (i % cols) * 60 + Math.floor(i / cols) * 40;
                                    setTimeout(() => {
                                        el.style.opacity = '1';
                                        el.style.transform = 'scale(1)';
                                    }, delay);
                                } else if (pack === 'ripple') {
                                    const col = i % cols;
                                    const row = Math.floor(i / cols);
                                    const cx = (cols - 1) / 2;
                                    const cy = (rows - 1) / 2;
                                    const dist = Math.hypot(col - cx, row - cy);
                                    const delay = Math.round(dist * 90);
                                    el.style.opacity = '0';
                                    el.style.transform = 'scale(0.94)';
                                    el.style.transition =
                                        'opacity 520ms ease, transform 620ms ease';
                                    setTimeout(() => {
                                        el.style.opacity = '1';
                                        el.style.transform = 'scale(1)';
                                    }, delay);
                                } else if (pack === 'scanline') {
                                    const col = i % cols;
                                    const row = Math.floor(i / cols);
                                    el.style.opacity = '0';
                                    el.style.transform = 'translateY(8px)';
                                    el.style.transition =
                                        'opacity 420ms ease-out, transform 460ms ease-out';
                                    const delay =
                                        row * 90 + col * 35 + Math.floor(Math.random() * 30);
                                    setTimeout(() => {
                                        el.style.opacity = '1';
                                        el.style.transform = 'translateY(0)';
                                    }, delay);
                                } else {
                                    el.style.animationDelay = `${i * 0.02}s`;
                                    el.style.animation = 'wallartFadeIn 0.6s ease-out forwards';
                                }
                                wallartGrid.appendChild(el);
                                try {
                                    if (!_state.__contentReadySignaled) {
                                        _state.__contentReadySignaled = true;
                                        window.dispatchEvent(new Event('posterrama:content-ready'));
                                    }
                                } catch (_) {
                                    /* best-effort */
                                }
                            }
                        }

                        // Ambient overlay after render
                        try {
                            if (wallartConfig.ambientGradient) {
                                const ambientMod =
                                    window.PosterramaWallart && window.PosterramaWallart.ambient;
                                const isHero = wallartGrid?.dataset?.heroGrid === 'true';
                                if (isHero) {
                                    const heroImg =
                                        wallartGrid.querySelector('[data-hero="true"] img');
                                    if (heroImg) {
                                        if (ambientMod?.updateFromImage)
                                            ambientMod.updateFromImage(heroImg);
                                        else updateAmbientFromImage(heroImg);
                                    } else {
                                        if (ambientMod?.updateFromGrid)
                                            ambientMod.updateFromGrid(wallartGrid);
                                        else updateAmbientFromGrid(wallartGrid);
                                    }
                                } else {
                                    if (ambientMod?.updateFromGrid)
                                        ambientMod.updateFromGrid(wallartGrid);
                                    else updateAmbientFromGrid(wallartGrid);
                                }
                            }
                        } catch (_) {
                            /* no-op: ambient update best-effort */
                        }

                        return { currentPosters, usedPosters, cells, cards };
                    } catch (e) {
                        return null;
                    }
                },
                createGridElement(cfg = {}) {
                    try {
                        // Remove existing grid if present (for rebuilds)
                        const existingGrid = document.getElementById('wallart-grid');
                        if (existingGrid) {
                            existingGrid.remove();
                        }

                        const layoutInfo = api.calculateLayout(cfg.density);
                        const grid = document.createElement('div');
                        grid.id = 'wallart-grid';
                        grid.className = 'wallart-grid';
                        // Base grid styles mirrored from legacy startWallartCycle
                        grid.style.cssText = `
                            position: fixed !important;
                            width: ${layoutInfo.columns * layoutInfo.actualPosterWidth}px !important;
                            height: ${layoutInfo.totalGridHeight}px !important;
                            z-index: 100 !important;
                            background: transparent !important;
                            display: grid !important;
                            grid-template-columns: repeat(${layoutInfo.columns}, minmax(0, 1fr)) !important;
                            grid-template-rows: repeat(${layoutInfo.rows}, minmax(0, 1fr)) !important;
                            gap: 0 !important;
                            padding: 0 !important;
                            margin: 0 !important;
                            box-sizing: border-box !important;
                            overflow: visible !important;
                            opacity: 1 !important;
                            align-content: start !important;
                            pointer-events: none !important;
                        `;
                        grid.style.transform = `translate(${layoutInfo.gridLeft}px, ${layoutInfo.gridTop}px)`;
                        // datasets consumed by refresh/update logic
                        grid.dataset.minPosterWidth = layoutInfo.minPosterWidth;
                        grid.dataset.posterCount = layoutInfo.posterCount;
                        grid.dataset.totalNeeded = layoutInfo.totalNeeded;
                        grid.dataset.columns = layoutInfo.columns;
                        grid.dataset.rows = layoutInfo.rows;
                        document.body.appendChild(grid);
                        return { gridEl: grid, layoutInfo };
                    } catch (_) {
                        return { gridEl: null, layoutInfo: null };
                    }
                },
                createPosterElement(item, index, tileSize = 1, posterWidth = 0) {
                    try {
                        const posterItem = document.createElement('div');
                        posterItem.className = 'wallart-poster-item';
                        posterItem.dataset.originalIndex = index;
                        posterItem.dataset.posterId = item.id || item.title || index;
                        posterItem.dataset.tileSize = tileSize;
                        posterItem.dataset.posterWidth = posterWidth;

                        const isMobile =
                            window.innerWidth <= 768 ||
                            /Mobile|Android|iPhone|iPad/i.test(navigator.userAgent);

                        // Check if this is a music item
                        const isMusicItem = item.type === 'music';

                        // Check if parallaxDepth mode is enabled
                        const wallartConfig = window.appConfig?.wallartMode || {};
                        const animationType = wallartConfig.animationType || 'fade';
                        const isParallaxDepth = animationType.toLowerCase() === 'parallaxdepth';

                        // Assign layer for parallax depth effect
                        const layerStyle = '';
                        if (isParallaxDepth) {
                            const parallaxConfig = wallartConfig.parallaxDepth || {};
                            const layerCount = parseInt(parallaxConfig.layerCount) || 3;

                            // Distribute posters across layers (0 = background, layerCount-1 = foreground)
                            // Layers only affect animation SPEED, not visual size
                            const layer = index % layerCount;
                            posterItem.dataset.parallaxLayer = layer;
                        }

                        posterItem.style.cssText = `
                            background: #000;
                            overflow: hidden;
                            opacity: 1;
                            display: block;
                            width: 100%;
                            height: 100%;
                            position: relative;
                            pointer-events: auto;
                            ${layerStyle}
                            ${isMobile ? 'will-change: opacity;' : ''}
                        `;

                        const img = document.createElement('img');
                        // For artist-cards display style, use artist photo instead of album cover
                        const musicConfig = window.appConfig?.wallartMode?.musicMode || {};
                        let displayStyle = musicConfig.displayStyle || 'covers-only';
                        // displayStyle 'album-info' has been removed; treat it as covers-only.
                        if (displayStyle === 'album-info') displayStyle = 'covers-only';
                        // displayStyle 'grid' is not supported; treat it as covers-only.
                        if (displayStyle === 'grid') displayStyle = 'covers-only';
                        const useArtistPhoto =
                            isMusicItem && displayStyle === 'artist-cards' && item.backdropUrl;
                        const imageUrl = useArtistPhoto ? item.backdropUrl : item.posterUrl;

                        // PROGRESSIVE LOADING: Show low-quality thumbnail first, then upgrade to full quality
                        if (imageUrl) {
                            // Extract base URL and add quality parameter for thumbnail
                            const thumbUrl = imageUrl.includes('?')
                                ? `${imageUrl}&quality=30&width=200`
                                : `${imageUrl}?quality=30&width=200`;

                            // Show thumbnail immediately
                            img.src = thumbUrl;
                            img.style.filter = 'blur(2px)';
                            img.style.transition = 'filter 0.3s ease-out';

                            // Load full quality in background
                            // (unless the tile has been given another poster by then)
                            const fullImg = new Image();
                            fullImg.onload = () => {
                                if (img.dataset.replaced) return;
                                img.src = imageUrl;
                                img.style.filter = 'none';
                            };
                            fullImg.onerror = () => {
                                if (img.dataset.replaced) return;
                                // Thumbnail is better than nothing, remove blur anyway
                                img.style.filter = 'none';
                            };
                            // Stagger full quality loading: first 12 immediately, rest delayed
                            const isFirstBatch = index < 12;
                            const delay = isFirstBatch ? 0 : (index - 12) * 50; // First 12 instant, rest 50ms apart
                            setTimeout(() => {
                                fullImg.src = imageUrl;
                            }, delay);
                        } else {
                            img.src = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
                        }
                        img.alt = item.title || 'Movie Poster';

                        // For music albums, use cover/contain to show square album art properly
                        // For movies/shows, keep contain to show full portrait poster
                        const objectFit = isMusicItem ? 'cover' : 'contain';

                        img.style.cssText = `
                            width: 100%;
                            height: 100%;
                            object-fit: ${objectFit};
                            object-position: center;
                            display: block;
                            transform: none;
                            background: #000;
                            ${isMobile ? 'will-change: opacity;' : ''}
                        `;
                        posterItem.appendChild(img);

                        // Add music metadata overlay if configured.
                        // Historically, classic layout uses 1x1 tiles only; we still want metadata there when
                        // displayStyle is not covers-only.
                        if (isMusicItem) {
                            try {
                                const musicConfig = window.appConfig?.wallartMode?.musicMode || {};
                                let displayStyle = musicConfig.displayStyle || 'covers-only';
                                // displayStyle 'album-info' has been removed; treat it as covers-only.
                                if (displayStyle === 'album-info') displayStyle = 'covers-only';
                                // displayStyle 'grid' is not supported; treat it as covers-only.
                                if (displayStyle === 'grid') displayStyle = 'covers-only';
                                const showArtist = musicConfig.showArtist !== false;
                                const showAlbumTitle = musicConfig.showAlbumTitle !== false;
                                const _showYear = musicConfig.showYear !== false;
                                const _showGenre = musicConfig.showGenre === true;

                                const tileSizeNum = Number(tileSize);
                                const effectiveTileSize = Number.isFinite(tileSizeNum)
                                    ? tileSizeNum
                                    : 1;
                                const layoutVariant =
                                    window.appConfig?.wallartMode?.layoutVariant || 'classic';
                                const allowSinglesInClassic =
                                    layoutVariant === 'classic' && displayStyle !== 'covers-only';
                                const shouldShowOverlay =
                                    displayStyle !== 'covers-only' &&
                                    (allowSinglesInClassic || effectiveTileSize >= 2);

                                if (!shouldShowOverlay) return posterItem;

                                // Display style: covers-only (no overlay, just pure album covers)
                                if (displayStyle === 'covers-only') {
                                    // No overlay for covers-only mode
                                }

                                // Display style: artist-cards (artist photo with prominent artist name)
                                else if (displayStyle === 'artist-cards') {
                                    const firstNonEmptyString = (...vals) => {
                                        for (const v of vals) {
                                            if (typeof v === 'string' && v.trim()) return v.trim();
                                        }
                                        return '';
                                    };
                                    const artistText = firstNonEmptyString(
                                        item?.artist,
                                        item?.grandparentTitle,
                                        item?.parentTitle,
                                        item?.originalTitle,
                                        item?.metadata?.artist,
                                        item?.meta?.artist
                                    );
                                    const albumText = firstNonEmptyString(
                                        item?.album,
                                        item?.title,
                                        item?.name,
                                        item?.metadata?.album,
                                        item?.meta?.album
                                    );

                                    const overlay = document.createElement('div');
                                    overlay.className = 'music-metadata-overlay artist-cards';
                                    overlay.style.cssText = `
                                        position: absolute;
                                        inset: 0;
                                        background: linear-gradient(to top, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.3) 40%, transparent 70%);
                                        color: #fff;
                                        padding: 16px;
                                        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                                        pointer-events: none;
                                        display: flex;
                                        flex-direction: column;
                                        z-index: 10;
                                        justify-content: flex-end;
                                    `;

                                    if (showArtist && artistText) {
                                        const heading = document.createElement('div');
                                        heading.style.cssText =
                                            'font-size: 1.3em; font-weight: 700; margin-bottom: 4px; text-shadow: 0 3px 12px rgba(0,0,0,0.95), 0 0 6px rgba(0,0,0,0.9); line-height: 1.2;';
                                        heading.textContent = artistText;
                                        overlay.appendChild(heading);
                                    }

                                    if (showAlbumTitle && albumText) {
                                        const sub = document.createElement('div');
                                        sub.style.cssText =
                                            'font-size: 0.75em; opacity: 0.9; text-shadow: 0 2px 8px rgba(0,0,0,0.9), 0 0 4px rgba(0,0,0,0.8); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
                                        sub.textContent = albumText;
                                        overlay.appendChild(sub);
                                    }

                                    if (overlay.children && overlay.children.length > 0) {
                                        posterItem.appendChild(overlay);
                                    }
                                }
                            } catch (overlayErr) {
                                // Gracefully ignore overlay creation errors
                                console.error(
                                    '[Wallart] Failed to create music metadata overlay:',
                                    overlayErr
                                );
                            }
                        }

                        return posterItem;
                    } catch (err) {
                        // createPosterElement failed; throw error for debugging
                        console.error('[Wallart] createPosterElement failed:', err);
                        throw err;
                    }
                },
                getUniqueRandomPoster(
                    currentPosters,
                    usedPosters,
                    mediaQueue,
                    excludePosterId,
                    neighbors = null
                ) {
                    try {
                        if (!Array.isArray(mediaQueue) || mediaQueue.length === 0) return null;

                        const visibleIds = new Set();
                        try {
                            (currentPosters || []).forEach(p => {
                                if (!p) return;
                                const id = p.id || p.title || p.posterUrl;
                                if (id) visibleIds.add(id);
                            });
                        } catch (_) {
                            // best-effort: ignore errors building visible id set
                        }

                        let pool = mediaQueue.filter(item => {
                            const id = item.id || item.title || item.posterUrl;
                            if (!id) return false;
                            if (excludePosterId && id === excludePosterId) return false;
                            if (visibleIds.has(id)) return false;
                            if (
                                usedPosters &&
                                typeof usedPosters.has === 'function' &&
                                usedPosters.has(id)
                            )
                                return false;
                            return true;
                        });

                        if (pool.length === 0) {
                            pool = mediaQueue.filter(item => {
                                const id = item.id || item.title || item.posterUrl;
                                if (!id) return false;
                                if (excludePosterId && id === excludePosterId) return false;
                                if (visibleIds.has(id)) return false;
                                return true;
                            });
                        }

                        // Everything is on screen already: repeat the posters shown least often, and
                        // keep equal posters apart where possible
                        if (pool.length === 0) {
                            const others = mediaQueue.filter(
                                item => posterId(item) && posterId(item) !== excludePosterId
                            );
                            const { adjacent = new Set(), diagonal = new Set() } = neighbors || {};
                            const apart = others.filter(item => !adjacent.has(posterId(item)));
                            const farApart = apart.filter(item => !diagonal.has(posterId(item)));
                            const candidates =
                                [farApart, apart, others].find(l => l.length > 0) || [];
                            const shown = new Map();
                            (currentPosters || []).forEach(p => {
                                shown.set(posterId(p), (shown.get(posterId(p)) || 0) + 1);
                            });
                            const counts = candidates.map(item => shown.get(posterId(item)) || 0);
                            const least = Math.min(...counts);
                            pool = candidates.filter((_, i) => counts[i] === least);
                        }

                        if (pool.length === 0) pool = mediaQueue.slice();

                        const idx = Math.floor(Math.random() * pool.length);
                        const selected = pool[idx];
                        const selId = selected?.id || selected?.title || selected?.posterUrl;
                        if (selId && usedPosters && typeof usedPosters.add === 'function') {
                            usedPosters.add(selId);
                        }
                        return selected || null;
                    } catch (_) {
                        return null;
                    }
                },
            },
        };

        window.PosterramaWallart = api;

        // Listen for settingsUpdated event from core.js (preview mode, WebSocket, BroadcastChannel, etc.)
        try {
            if (document.body && document.body.dataset.mode === 'wallart') {
                window.addEventListener('settingsUpdated', event => {
                    try {
                        window.debugLog &&
                            window.debugLog('WALLART_SETTINGS_UPDATED_EVENT', {
                                detail: event.detail,
                            });

                        const settings = event.detail?.settings;
                        if (!settings) return;

                        // Check if wallart mode is enabled in the new settings
                        const wallartEnabled = settings.wallartMode?.enabled;
                        if (wallartEnabled === false) return;

                        // Get old config for comparison - if empty, wallart hasn't started yet, so skip
                        // We need this check BEFORE orientation handling to avoid rebuild on initial load
                        const oldConfig = _state.wallartConfig || {};
                        const isFirstLoad = Object.keys(oldConfig).length === 0;

                        if (isFirstLoad) {
                            // On first load, just set the orientation classes without triggering rebuild
                            if (settings.previewOrientation) {
                                const isPortrait = settings.previewOrientation === 'portrait';
                                document.body.classList.toggle('preview-portrait', isPortrait);
                                document.body.classList.toggle('preview-landscape', !isPortrait);
                            }
                            // Apply wallart orientation on first load (both preview and normal mode)
                            if (settings.wallartMode?.orientation) {
                                applyWallartOrientation(settings.wallartMode.orientation);
                            }
                            // Still waiting for media: start with these settings afterwards
                            if (_state.startTimer) {
                                window.wallartConfig = {
                                    ...window.wallartConfig,
                                    ...window.appConfig?.wallartMode,
                                    ...settings.wallartMode,
                                };
                            }
                            return;
                        }

                        // Apply wallart orientation ALWAYS (not just in preview mode)
                        if (settings.wallartMode?.orientation) {
                            applyWallartOrientation(settings.wallartMode.orientation);
                        }

                        // Apply preview orientation if provided (for preview mode only)
                        // Only check for changes AFTER initial load to avoid unnecessary rebuild
                        if (settings.previewOrientation) {
                            const isPortrait = settings.previewOrientation === 'portrait';
                            const wasPortrait =
                                document.body.classList.contains('preview-portrait');

                            document.body.classList.toggle('preview-portrait', isPortrait);
                            document.body.classList.toggle('preview-landscape', !isPortrait);

                            // If orientation changed, rebuild layout WITHOUT reload to avoid infinite loop
                            if (wasPortrait !== isPortrait) {
                                window.debugLog &&
                                    window.debugLog('WALLART_ORIENTATION_CHANGE_REBUILD', {
                                        wasPortrait,
                                        isPortrait,
                                    });

                                // Stop current cycle to avoid conflicts
                                api.stop();

                                // Rebuild grid with new orientation
                                // Give browser a moment to apply orientation classes
                                _state.startTimer = setTimeout(() => {
                                    try {
                                        // Merge latest settings into wallartConfig
                                        const updatedConfig = {
                                            ..._state.wallartConfig,
                                            ...settings.wallartMode,
                                        };
                                        api.start(updatedConfig);
                                    } catch (e) {
                                        console.error('[Wallart] Orientation rebuild failed:', e);
                                    }
                                }, 100);

                                // Early return to avoid duplicate rebuild logic below
                                return;
                            }
                        }

                        const newWallartConfig = settings.wallartMode || {};

                        // IMPORTANT: settings contains only the DELTA (changed properties)
                        // We need to merge with window.appConfig to get the FULL config for comparison
                        // Deep merge for nested musicMode object
                        const mergedWallartConfig = {
                            ...window.appConfig?.wallartMode,
                            ...newWallartConfig,
                            musicMode: {
                                ...(window.appConfig?.wallartMode?.musicMode || {}),
                                ...(newWallartConfig.musicMode || {}),
                            },
                        };

                        // Some setting changes require refetching the media queue (e.g. switching
                        // between movies/music/games or changing filmCards requirements).
                        const oldLayoutVariant = oldConfig.layoutVariant;
                        const newLayoutVariant = mergedWallartConfig.layoutVariant;
                        const oldGamesOnly = oldConfig.gamesOnly === true;
                        const newGamesOnly = mergedWallartConfig.gamesOnly === true;
                        const oldMusicEnabled = oldConfig.musicMode?.enabled === true;
                        const newMusicEnabled = mergedWallartConfig.musicMode?.enabled === true;
                        const oldMusicStyle = oldConfig.musicMode?.displayStyle;
                        const newMusicStyle = mergedWallartConfig.musicMode?.displayStyle;

                        const oldAnim = String(oldConfig.animationType || '').toLowerCase();
                        const newAnim = String(
                            mergedWallartConfig.animationType || ''
                        ).toLowerCase();

                        // Hard mode switch inside wallart: parallaxDepth uses a different runtime.
                        const parallaxSwitched =
                            (oldAnim === 'parallaxdepth' || newAnim === 'parallaxdepth') &&
                            oldAnim !== newAnim;

                        // When the content source changes, we must refetch; otherwise the preview
                        // can show movies in a music layout (square tiles) or vice versa.
                        const needsMediaRefetch =
                            oldGamesOnly !== newGamesOnly ||
                            oldMusicEnabled !== newMusicEnabled ||
                            oldLayoutVariant !== newLayoutVariant ||
                            // artist-cards uses a different endpoint
                            (oldMusicStyle === 'artist-cards') !==
                                (newMusicStyle === 'artist-cards');

                        // Separate layout changes (require restart) from config-only changes
                        const layoutKeys = ['density', 'layoutVariant', 'gamesOnly'];
                        const configKeys = [
                            'ambientGradient',
                            'refreshRate',
                            'randomness',
                            'animationType',
                            'classicSoftTiles',
                        ];

                        // Music mode changes that require layout rebuild
                        const musicModeKeys = ['enabled', 'density'];

                        let needsLayoutRebuild = false;
                        let needsConfigUpdate = false;

                        for (const key of layoutKeys) {
                            if (
                                key in mergedWallartConfig &&
                                mergedWallartConfig[key] !== oldConfig[key]
                            ) {
                                needsLayoutRebuild = true;
                                break;
                            }
                        }

                        // Check music mode changes
                        if (!needsLayoutRebuild && mergedWallartConfig.musicMode) {
                            const oldMusic = oldConfig.musicMode || {};
                            const newMusic = mergedWallartConfig.musicMode;
                            for (const key of musicModeKeys) {
                                if (key in newMusic && newMusic[key] !== oldMusic[key]) {
                                    needsLayoutRebuild = true;
                                    break;
                                }
                            }

                            // Display style and animation changes should update existing posters, not rebuild
                            const displayKeys = [
                                'displayStyle',
                                'animation',
                                'showArtist',
                                'showAlbumTitle',
                                'showYear',
                                'showGenre',
                            ];
                            if (!needsLayoutRebuild) {
                                for (const key of displayKeys) {
                                    if (key in newMusic && newMusic[key] !== oldMusic[key]) {
                                        needsConfigUpdate = true;
                                        break;
                                    }
                                }
                            }
                        }

                        if (!needsLayoutRebuild) {
                            for (const key of configKeys) {
                                if (
                                    key in mergedWallartConfig &&
                                    mergedWallartConfig[key] !== oldConfig[key]
                                ) {
                                    needsConfigUpdate = true;
                                    break;
                                }
                            }
                        }

                        // Check heroGrid settings (nested in layoutSettings.heroGrid)
                        if (
                            'layoutSettings' in mergedWallartConfig &&
                            mergedWallartConfig.layoutSettings &&
                            'heroGrid' in mergedWallartConfig.layoutSettings
                        ) {
                            const oldHero =
                                (oldConfig.layoutSettings && oldConfig.layoutSettings.heroGrid) ||
                                {};
                            const newHero = mergedWallartConfig.layoutSettings.heroGrid || {};
                            const heroKeys = [
                                'heroSide',
                                'heroRotationMinutes',
                                'biasAmbientToHero',
                            ];

                            for (const key of heroKeys) {
                                if (key in newHero && newHero[key] !== oldHero[key]) {
                                    needsLayoutRebuild = true;
                                    break;
                                }
                            }
                        }

                        // Check filmCards settings (nested in layoutSettings.filmCards)
                        // Group By (spotlight theme) needs an immediate rebuild so preview updates live.
                        if (
                            !needsLayoutRebuild &&
                            mergedWallartConfig.layoutSettings &&
                            mergedWallartConfig.layoutSettings.filmCards
                        ) {
                            const oldFilmCards =
                                (oldConfig.layoutSettings && oldConfig.layoutSettings.filmCards) ||
                                {};
                            const newFilmCards = mergedWallartConfig.layoutSettings.filmCards || {};
                            const filmCardKeys = [
                                'groupBy',
                                'cardRotationSeconds',
                                'posterRotationSeconds',
                                'minGroupSize',
                                'accentColor',
                            ];

                            for (const key of filmCardKeys) {
                                if (
                                    key in newFilmCards &&
                                    newFilmCards[key] !== oldFilmCards[key]
                                ) {
                                    needsLayoutRebuild = true;
                                    break;
                                }
                            }
                        }

                        // If we switched into/out of parallaxDepth we must restart the wallart runtime.
                        if (!needsLayoutRebuild && parallaxSwitched) {
                            needsLayoutRebuild = true;
                        }

                        // If the underlying content source needs to change, force a rebuild.
                        if (!needsLayoutRebuild && needsMediaRefetch) {
                            needsLayoutRebuild = true;
                        }

                        // Parallax: apply speed and perspective live, other settings need new layers
                        const oldDepth = oldConfig.parallaxDepth || {};
                        const newDepth = mergedWallartConfig.parallaxDepth || {};
                        const depthChanged = JSON.stringify(oldDepth) !== JSON.stringify(newDepth);
                        if (depthChanged && window.ParallaxScrolling?.isActive()) {
                            if (
                                oldDepth.layerCount !== newDepth.layerCount ||
                                oldDepth.depthScale !== newDepth.depthScale
                            ) {
                                needsLayoutRebuild = true;
                            } else {
                                window.ParallaxScrolling.updateConfig(newDepth);
                            }
                        }

                        if (needsLayoutRebuild) {
                            // Stop current cycle to avoid conflicts
                            api.stop();

                            // Reset retry counter so a few rapid preview toggles can't permanently
                            // trip the max-retry guard while the media queue is refetching.
                            _state.startRetries = 0;

                            // If the setting change requires a different media source, clear the queue
                            // and let the bootstrap/refetch helper rebuild it.
                            if (needsMediaRefetch) {
                                try {
                                    window.mediaQueue = [];
                                } catch (_) {
                                    /* best-effort */
                                }
                                _state.mediaQueue = [];
                                _state.mediaFetchPromise = null;
                                requestMedia();
                            }

                            // Clear state to force fresh rebuild
                            _state.wallartGrid = null;
                            _state.layoutInfo = null;
                            _state.currentPosters = [];
                            _state.usedPosters = new Set();

                            // Update stored config BEFORE rebuild so api.start uses correct values
                            _state.wallartConfig = mergedWallartConfig;
                            window.wallartConfig = mergedWallartConfig;

                            // Rebuild grid with new layout settings
                            // Small delay to ensure DOM cleanup is complete
                            _state.startTimer = setTimeout(() => {
                                try {
                                    api.start(mergedWallartConfig);
                                } catch (e) {
                                    console.error('[Wallart] Layout rebuild failed:', e);
                                }
                            }, 150);
                        } else if (needsConfigUpdate) {
                            // Check if animation type changed - if so, demo it immediately
                            const animationChanged =
                                mergedWallartConfig.animationType &&
                                mergedWallartConfig.animationType !== oldConfig.animationType;

                            // Check if music mode display changed
                            const musicDisplayChanged =
                                mergedWallartConfig.musicMode &&
                                oldConfig.musicMode &&
                                (mergedWallartConfig.musicMode.displayStyle !==
                                    oldConfig.musicMode.displayStyle ||
                                    mergedWallartConfig.musicMode.showArtist !==
                                        oldConfig.musicMode.showArtist ||
                                    mergedWallartConfig.musicMode.showAlbumTitle !==
                                        oldConfig.musicMode.showAlbumTitle ||
                                    mergedWallartConfig.musicMode.showYear !==
                                        oldConfig.musicMode.showYear ||
                                    mergedWallartConfig.musicMode.showGenre !==
                                        oldConfig.musicMode.showGenre);

                            // Update the stored config so future operations use new values
                            _state.wallartConfig = {
                                ..._state.wallartConfig,
                                ...mergedWallartConfig,
                            };
                            window.wallartConfig = { ..._state.wallartConfig };

                            // Apply classic soft tile styling immediately without requiring a rebuild.
                            try {
                                const grid =
                                    _state.wallartGrid || document.getElementById('wallart-grid');
                                if (grid && grid.dataset) {
                                    grid.dataset.classicSoftTiles =
                                        mergedWallartConfig.classicSoftTiles === true
                                            ? 'true'
                                            : 'false';
                                }
                            } catch (_) {
                                /* best-effort */
                            }

                            // If music display settings changed, force rebuild to apply new overlay style
                            if (musicDisplayChanged) {
                                // Stop and rebuild with new music config
                                api.stop();
                                _state.wallartGrid = null;
                                _state.layoutInfo = null;
                                _state.currentPosters = [];
                                _state.usedPosters = new Set();

                                // Some music display changes (e.g. artist-cards) require refetching media.
                                if (needsMediaRefetch) {
                                    try {
                                        window.mediaQueue = [];
                                    } catch (_) {
                                        /* best-effort */
                                    }
                                    _state.mediaQueue = [];
                                    _state.mediaFetchPromise = null;
                                    requestMedia();
                                }

                                _state.startTimer = setTimeout(() => {
                                    try {
                                        api.start(mergedWallartConfig);
                                    } catch (e) {
                                        console.error('[Wallart] Music display rebuild failed:', e);
                                    }
                                }, 150);
                                return; // Skip animation demo below
                            }

                            // If animation changed, demonstrate it immediately in preview
                            if (animationChanged && window.animatePosterChange) {
                                // Find a random poster to animate - use correct selector
                                const posters = document.querySelectorAll(
                                    '.wallart-poster-item img'
                                );

                                if (posters.length > 0) {
                                    const randomImg =
                                        posters[Math.floor(Math.random() * posters.length)];
                                    const currentSrc = randomImg.src;
                                    const currentAlt = randomImg.alt || 'Animation Preview';

                                    // Get the parent poster element (not the img)
                                    const posterElement = randomImg.parentElement;

                                    // Trigger the animation by "replacing" the poster with itself
                                    // This will show the animation effect without changing content
                                    // animatePosterChange expects (element, newItem, animationType)
                                    window.animatePosterChange(
                                        posterElement,
                                        {
                                            posterUrl: currentSrc,
                                            title: currentAlt,
                                        },
                                        mergedWallartConfig.animationType
                                    );
                                }
                            }

                            // Config updates (tempo, animation) will be picked up by existing cycle
                        } else {
                            // No visual changes detected, keeping current grid. Remember the
                            // settings, so the next comparison is made against the latest ones.
                            _state.wallartConfig = mergedWallartConfig;
                            window.wallartConfig = mergedWallartConfig;
                        }
                    } catch (e) {
                        console.error('[Wallart] Failed to handle settingsUpdated:', e);
                    }
                });
            }
        } catch (_) {
            /* noop */
        }

        // Expose animatePosterChange for poster replacement animations
        // Restored from v2.7.8 where all animations worked perfectly
        try {
            // Load the new image first: swapping right away would fade in an empty tile, and a
            // broken image would leave a hole. On failure the current poster simply stays.
            window.animatePosterChange = function (element, newItem, animationType = 'fade') {
                if (!element || !newItem || !newItem.posterUrl) return;
                const preload = new Image();
                element._pendingPoster = preload;
                preload.onload = () => {
                    if (element._pendingPoster !== preload || !element.isConnected) return;
                    element._pendingPoster = null;
                    runPosterAnimation(element, newItem, animationType);
                };
                preload.src = newItem.posterUrl;
            };

            const runPosterAnimation = (element, newItem, animationType) => {
                try {
                    if (!element || !newItem || !newItem.posterUrl) return;

                    const img = element.querySelector('img');
                    if (!img) return;
                    img.dataset.replaced = 'true';

                    // Mobile detection for optimized animations
                    const isMobile =
                        window.innerWidth <= 768 ||
                        /Mobile|Android|iPhone|iPad/i.test(navigator.userAgent);

                    // Check if this is a music item - use music animation if configured
                    const isMusicItem = newItem.type === 'music';
                    const musicConfig = window.appConfig?.wallartMode?.musicMode || {};
                    const musicAnimation = musicConfig.animation || 'vinyl-spin';

                    // Use music-specific animation for music items
                    if (isMusicItem && musicAnimation && musicAnimation !== 'default') {
                        animationType = musicAnimation;
                    }
                    if (prefersReducedMotion()) animationType = 'fade';

                    // Determine animation type
                    const anim = String(animationType).toLowerCase();
                    const duration = 600; // ms - default animation duration

                    // Map burst patterns to fade for individual tiles
                    if (anim === 'staggered' || anim === 'ripple' || anim === 'scanline') {
                        animationType = 'fade';
                    }

                    // Apply animation based on type
                    if (anim === 'parallaxdepth') {
                        // Parallax depth animation with layer-based movement speed
                        const parallaxConfig = window.appConfig?.wallartMode?.parallaxDepth || {};
                        const speed = parseFloat(parallaxConfig.speed) || 1.0;
                        const smoothScroll = parallaxConfig.smoothScroll !== false;
                        const layer = parseInt(element.dataset.parallaxLayer) || 0;

                        // Layers move at different speeds and distances (background slower/shorter, foreground faster/longer)
                        const layerSpeedMultiplier = 1 + layer * 0.5 * speed;
                        const baseDuration = smoothScroll ? 700 : 500;
                        const duration = baseDuration / layerSpeedMultiplier;
                        const fadeTime = `${duration}ms`;
                        const moveDistance = 40 * layerSpeedMultiplier; // px

                        // Step 1: Fade out and slide down
                        img.style.transition = `all ${fadeTime} cubic-bezier(0.4, 0, 0.2, 1)`;
                        img.style.opacity = '0';
                        img.style.transform = `translateY(${moveDistance}px)`;

                        // Step 2: Change image and position at top
                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.transition = 'none';
                            img.style.transform = `translateY(-${moveDistance}px)`;
                            img.style.opacity = '0';
                            img.offsetHeight; // Force reflow

                            // Step 3: Fade in and slide to center
                            img.style.transition = `all ${fadeTime} cubic-bezier(0.4, 0, 0.2, 1)`;
                            setTimeout(() => {
                                img.style.opacity = '1';
                                img.style.transform = 'translateY(0)';
                            }, 50);
                        }, duration);
                    } else if (
                        anim === 'fade' ||
                        anim === 'staggered' ||
                        anim === 'ripple' ||
                        anim === 'scanline'
                    ) {
                        const fadeTime = isMobile ? '0.4s' : '0.5s';
                        const waitTime = isMobile ? 400 : 500;

                        // Step 1: Fade out current image
                        img.style.transition = `opacity ${fadeTime} ease-in-out`;
                        img.style.opacity = '0';

                        // Step 2: After fade out, change image and fade in
                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';

                            // Step 3: Fade in new image
                            setTimeout(() => {
                                img.style.opacity = '1';
                            }, 50);
                        }, waitTime);
                    } else if (anim === 'slideleft') {
                        // Mobile optimized timings and transforms
                        const slideScale = isMobile ? 'scale(1)' : 'scale(1.05)';
                        const slideTime = isMobile ? '0.4s' : '0.6s';
                        const waitTime = isMobile ? 400 : 600;
                        const slideDistance = isMobile ? '50px' : '100px';

                        // Reset any existing transition first
                        img.style.transition = 'none';
                        img.style.transform = `${slideScale} translateX(0px)`;
                        img.offsetHeight; // Force reflow

                        // Step 1: Slide out to the left with fade
                        img.style.transition = `all ${slideTime} ease-in-out`;
                        img.style.opacity = '0';
                        img.style.transform = `${slideScale} translateX(-${slideDistance})`;

                        // Step 2: Change image and slide in from right
                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.transition = 'none';
                            img.style.transform = `${slideScale} translateX(${slideDistance})`;
                            img.style.opacity = '0';
                            img.offsetHeight; // Force reflow

                            // Step 3: Slide in from right
                            img.style.transition = `all ${slideTime} ease-out`;
                            setTimeout(() => {
                                img.style.opacity = '1';
                                img.style.transform = `${slideScale} translateX(0px)`;
                            }, 50);
                        }, waitTime);
                    } else if (anim === 'slideup') {
                        // Mobile optimized timings and transforms
                        const slideScale = isMobile ? 'scale(1)' : 'scale(1.05)';
                        const slideTime = isMobile ? '0.4s' : '0.6s';
                        const waitTime = isMobile ? 400 : 600;
                        const slideDistance = isMobile ? '50px' : '100px';

                        // Reset any existing transition first
                        img.style.transition = 'none';
                        img.style.transform = `${slideScale} translateY(0px)`;
                        img.offsetHeight; // Force reflow

                        // Step 1: Slide up and fade out
                        img.style.transition = `all ${slideTime} ease-in-out`;
                        img.style.opacity = '0';
                        img.style.transform = `${slideScale} translateY(-${slideDistance})`;

                        // Step 2: Change image and slide in from bottom
                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.transition = 'none';
                            img.style.transform = `${slideScale} translateY(${slideDistance})`;
                            img.style.opacity = '0';
                            img.offsetHeight; // Force reflow

                            // Step 3: Slide in from bottom
                            img.style.transition = `all ${slideTime} ease-out`;
                            setTimeout(() => {
                                img.style.opacity = '1';
                                img.style.transform = `${slideScale} translateY(0px)`;
                            }, 50);
                        }, waitTime);
                    } else if (anim === 'zoom') {
                        // Zoom out old, zoom in new
                        img.style.transition = `transform ${duration}ms ease, opacity ${duration}ms ease`;
                        img.style.transform = 'scale(1.3)';
                        img.style.opacity = '0';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.transform = 'scale(0.7)';
                            img.style.transition = 'none';
                            requestAnimationFrame(() => {
                                img.style.transition = `transform ${duration}ms ease, opacity ${duration}ms ease`;
                                img.style.transform = 'scale(1)';
                                img.style.opacity = '1';
                            });
                        }, duration);
                    } else if (anim === 'flip') {
                        // 3D flip effect - need perspective on parent
                        element.style.perspective = '1000px';
                        img.style.transition = `transform ${duration / 2}ms ease`;
                        img.style.transform = 'rotateY(90deg)';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.transform = 'rotateY(-90deg)';
                            img.style.transition = 'none';
                            requestAnimationFrame(() => {
                                img.style.transition = `transform ${duration / 2}ms ease`;
                                img.style.transform = 'rotateY(0deg)';
                            });
                        }, duration / 2);
                    } else if (anim === 'parallax') {
                        // Subtle depth/parallax effect with scale and opacity
                        img.style.transition = `transform ${duration}ms ease, opacity ${duration}ms ease`;
                        img.style.transform = 'scale(0.95) translateZ(-50px)';
                        img.style.opacity = '0';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.transform = 'scale(1.05) translateZ(50px)';
                            img.style.transition = 'none';
                            requestAnimationFrame(() => {
                                img.style.transition = `transform ${duration}ms ease, opacity ${duration}ms ease`;
                                img.style.transform = 'scale(1) translateZ(0)';
                                img.style.opacity = '1';
                            });
                        }, duration);
                    } else if (anim === 'neonpulse') {
                        // Neon pulse effect with glow
                        img.style.transition = `opacity ${duration}ms ease, filter ${duration}ms ease`;
                        img.style.filter = 'brightness(0.3) blur(10px)';
                        img.style.opacity = '0';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.filter = 'brightness(1.5) blur(0px)';
                            img.style.transition = 'none';
                            requestAnimationFrame(() => {
                                img.style.transition = `opacity ${duration}ms ease, filter ${duration}ms ease`;
                                img.style.opacity = '1';
                                img.style.filter = 'brightness(1) blur(0px)';
                            });
                        }, duration);
                    } else if (anim === 'chromaticshift') {
                        // RGB split/chromatic aberration effect
                        const keyframes = `
                            @keyframes chromaticOut {
                                0% { transform: translate(0, 0); filter: none; }
                                100% { 
                                    transform: translate(-3px, 0); 
                                    filter: saturate(2) hue-rotate(10deg);
                                    opacity: 0;
                                }
                            }
                            @keyframes chromaticIn {
                                0% { 
                                    transform: translate(3px, 0); 
                                    filter: saturate(2) hue-rotate(-10deg);
                                    opacity: 0;
                                }
                                100% { transform: translate(0, 0); filter: none; opacity: 1; }
                            }
                        `;

                        // Inject keyframes if not already present
                        if (!document.getElementById('chromatic-keyframes')) {
                            const style = document.createElement('style');
                            style.id = 'chromatic-keyframes';
                            style.textContent = keyframes;
                            document.head.appendChild(style);
                        }

                        img.style.animation = `chromaticOut ${duration}ms ease forwards`;

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.animation = `chromaticIn ${duration}ms ease forwards`;
                        }, duration);
                    } else if (anim === 'mosaicshatter') {
                        // Mosaic/pixelate effect
                        img.style.transition = `filter ${duration}ms ease, opacity ${duration}ms ease`;
                        img.style.filter = 'blur(20px) saturate(0)';
                        img.style.opacity = '0';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            img.style.filter = 'blur(20px) saturate(0)';
                            img.style.transition = 'none';
                            requestAnimationFrame(() => {
                                img.style.transition = `filter ${duration}ms ease, opacity ${duration}ms ease`;
                                img.style.filter = 'blur(0px) saturate(1)';
                                img.style.opacity = '1';
                            });
                        }, duration);
                    } else if (anim === 'vinyl-spin') {
                        // Music-specific: Vinyl record spinning effect
                        const spinDuration = isMobile ? 800 : 1000;
                        element.style.perspective = '1000px';

                        img.style.transition = `transform ${spinDuration / 2}ms ease-in, opacity ${spinDuration / 2}ms ease`;
                        img.style.transform = 'rotateZ(180deg) scale(0.8)';
                        img.style.opacity = '0';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Album Cover';
                            img.style.transition = 'none';
                            img.style.transform = 'rotateZ(-180deg) scale(0.8)';
                            img.style.opacity = '0';
                            img.offsetHeight;

                            img.style.transition = `transform ${spinDuration / 2}ms ease-out, opacity ${spinDuration / 2}ms ease`;
                            setTimeout(() => {
                                img.style.transform = 'rotateZ(0deg) scale(1)';
                                img.style.opacity = '1';
                            }, 50);
                        }, spinDuration / 2);
                    } else if (anim === 'slide-fade') {
                        // Music-specific: Smooth slide with fade
                        const slideDuration = isMobile ? 600 : 800;
                        const slideDistance = isMobile ? '40px' : '60px';

                        img.style.transition = `all ${slideDuration / 2}ms ease-in`;
                        img.style.transform = `translateY(${slideDistance})`;
                        img.style.opacity = '0';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Album Cover';
                            img.style.transition = 'none';
                            img.style.transform = `translateY(-${slideDistance})`;
                            img.style.opacity = '0';
                            img.offsetHeight;

                            img.style.transition = `all ${slideDuration / 2}ms ease-out`;
                            setTimeout(() => {
                                img.style.transform = 'translateY(0)';
                                img.style.opacity = '1';
                            }, 50);
                        }, slideDuration / 2);
                    } else if (anim === 'crossfade') {
                        // Music-specific: Pure crossfade
                        const fadeDuration = isMobile ? 700 : 900;

                        const newImg = document.createElement('img');
                        newImg.src = newItem.posterUrl;
                        newImg.alt = newItem.title || 'Album Cover';
                        newImg.style.cssText = `
                            position: absolute;
                            inset: 0;
                            width: 100%;
                            height: 100%;
                            object-fit: cover;
                            opacity: 0;
                            transition: opacity ${fadeDuration}ms ease;
                        `;

                        element.appendChild(newImg);
                        setTimeout(() => (newImg.style.opacity = '1'), 50);

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Album Cover';
                            newImg.remove();
                        }, fadeDuration + 100);
                    } else {
                        // Default: fade
                        img.style.transition = `opacity ${duration}ms ease`;
                        img.style.opacity = '0';

                        setTimeout(() => {
                            img.src = newItem.posterUrl;
                            img.alt = newItem.title || 'Movie Poster';
                            requestAnimationFrame(() => {
                                img.style.opacity = '1';
                            });
                        }, duration);
                    }

                    // Update dataset
                    element.dataset.posterId = newItem.id || newItem.title || newItem.posterUrl;
                } catch (e) {
                    console.warn('[animatePosterChange] Error:', e);
                }
            };
        } catch (_) {
            /* noop: animation helper is optional */
        }

        // Apply initial orientation when appConfig is available
        function tryApplyInitialOrientation() {
            try {
                const initialOrientation = window.appConfig?.wallartMode?.orientation;
                if (initialOrientation) {
                    applyWallartOrientation(initialOrientation);
                    return true;
                }
                return false;
            } catch (e) {
                console.warn('[Wallart] Failed to apply initial orientation:', e);
                return false;
            }
        }

        // Try immediately first
        if (!tryApplyInitialOrientation()) {
            // If appConfig not ready, poll for it
            const checkInterval = setInterval(() => {
                if (tryApplyInitialOrientation()) {
                    clearInterval(checkInterval);
                }
            }, 50);

            // Stop polling after 5 seconds
            setTimeout(() => clearInterval(checkInterval), 5000);
        }

        // Initialize burn-in prevention (loads dynamically if enabled)
        try {
            if (window.PosterramaCore && window.PosterramaCore.initBurnInPrevention) {
                window.PosterramaCore.initBurnInPrevention(window.appConfig);
            }
        } catch (_) {
            // Burn-in prevention is optional
        }

        try {
            const debugOn =
                (window.logger &&
                    typeof window.logger.isDebug === 'function' &&
                    window.logger.isDebug()) ||
                window.POSTERRAMA_DEBUG;
            if (document.body && document.body.dataset.mode === 'wallart' && debugOn) {
                (window.logger && window.logger.debug ? window.logger.debug : console.log)(
                    '[Wallart] module loaded'
                );
            }
        } catch (_) {
            /* ignore debug log */
        }
    } catch (e) {
        if (window && window.console) console.debug('[Wallart] module init error');
    }
})();
