// Screensaver module: extracted helpers from script.js for screensaver-specific behavior
(function initScreensaverModule() {
    // Reset pause state on page load (fresh start = not paused)
    // This ensures admin UI is updated correctly when display refreshes
    try {
        window.__posterramaPaused = false;
    } catch (_) {
        /* ignore */
    }

    try {
        // Define a single namespace on window to avoid globals
        const _state = {
            ensureTimer: null,
            started: false,
            cycleTimer: null,
            idx: -1,
            paused: false,
            order: null,
            isPinned: false,
            pinnedMediaId: null,
            isTransitioning: false,
            posterToken: 0,
            loadedPoster: null, // Address of the last small poster that is ready to be shown
            loadedPosterSize: [2, 3],
            transitionToken: 0,
            loadToken: 0,
            loadingSince: 0,
            clockTimer: null,
            keysBound: false,
            appliedSettings: null,
            shownItem: null,
        };

        // Settings that affect timing/cycling and require a restart of the cycler
        const RESTART_SETTINGS = ['transitionEffect', 'transitionIntervalSeconds'];
        // Settings that only need a UI update
        const VISUAL_SETTINGS = [
            'showPoster',
            'showMetadata',
            'clockWidget',
            'clockFormat',
            'clockTimezone',
            'showClearlogo',
            'showClearLogo', // Note: admin sends showClearLogo, config has showClearlogo
            'showRottenTomatoes',
            'rottenTomatoesMinimumScore',
            'uiElementScaling',
            'uiScaling', // Handle nested uiScaling object
            'guessTheFilm',
        ];
        // Snapshot of the settings this module acts on. core.js updates window.appConfig before it
        // dispatches settingsUpdated, so the previous values have to be remembered here.
        const snapshotSettings = config => {
            const snap = {};
            [...RESTART_SETTINGS, ...VISUAL_SETTINGS].forEach(key => {
                snap[key] = JSON.stringify(config[key]);
            });
            snap.orientation = config.screensaverMode?.orientation || 'auto';
            snap.design = config.screensaverMode?.design || 'classic';
            return snap;
        };
        const prefersReducedMotion = () => {
            try {
                return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            } catch (_) {
                return false;
            }
        };
        // Quote a URL for use in a CSS url() value
        const cssUrl = url =>
            `url("${String(url).replace(/["\\\n\r]/g, c => encodeURIComponent(c))}")`;
        // Images at the size they are shown on this screen; the poster grows with --content-scale
        const sized = (url, width, height) =>
            window.PosterramaCore?.sizedImage
                ? window.PosterramaCore.sizedImage(url, width, height)
                : url;
        const screenImage = url => sized(url, window.innerWidth, window.innerHeight);
        // The camera travels past the whole picture: larger than the screen, so a wide picture shows
        // what does not fit on a standing one
        const TRAVEL_ROOM = 1.12;
        const travelImage = url => {
            const height = window.innerHeight * TRAVEL_ROOM;
            return sized(url, Math.max(window.innerWidth * TRAVEL_ROOM, (height * 16) / 9), height);
        };
        const travel = async (layer, url, seconds) => {
            const picture = new Image();
            picture.src = url;
            await picture.decode?.().catch(() => {});
            // Of the layer: with a design it can be lower than the screen
            const vw = layer.clientWidth || window.innerWidth;
            const vh = layer.clientHeight || window.innerHeight;
            const shape = picture.naturalWidth / picture.naturalHeight || 16 / 9;
            const width = Math.max(vw * TRAVEL_ROOM, vh * TRAVEL_ROOM * shape);
            const height = width / shape;
            // Around the middle, where most happens, and never faster than is pleasant to look at
            const way = (room, most) => {
                const length = Math.min(room, most * seconds);
                const start = -(room - length) / 2;
                const ends = [start, start - length];
                return Math.random() < 0.5 ? ends : ends.reverse();
            };
            const [fromX, toX] = way(width - vw, vw * 0.07);
            const [fromY, toY] = way(height - vh, vh * 0.006);
            return () => {
                const set = (name, value) =>
                    layer.style.setProperty(`--ss-travel-${name}`, `${value.toFixed(1)}px`);
                layer.classList.add('is-travelling');
                set('width', width);
                set('height', height);
                set('from-x', fromX);
                set('from-y', fromY);
                set('to-x', toX);
                set('to-y', toY);
                layer.style.animation = `ss-travel ${seconds}s cubic-bezier(0.3, 0, 0.7, 1) forwards`;
            };
        };
        const smallPoster = url => {
            const scale = parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue('--content-scale')
            );
            return sized(url, 270 * (scale || 1));
        };
        const isUsableUrl = url => !!url && url !== 'null' && url !== 'undefined';
        // Small helpers for DOM access
        const $ = sel => document.getElementById(sel);
        const setText = (id, val) => {
            try {
                const el = $(id);
                if (!el) return;
                el.textContent = val || '';
            } catch (_) {
                /* noop */
            }
        };
        const showEl = (id, show, display = 'block') => {
            try {
                const el = $(id);
                if (!el) return;
                el.style.display = show ? display : 'none';
                el.classList.toggle('is-hidden', !show);
            } catch (_) {
                /* noop */
            }
        };

        const applyPosterEffect = ({ onChange } = { onChange: true }) => {
            try {
                const poster = $('poster');
                if (!poster) return;

                // No poster-only transition effects (back to pre-new-animations behavior).
                // Keep this as a safety cleanup in case an old client left classes behind.
                poster.classList.remove(
                    'ss-poster-tilt',
                    'ss-poster-analogzoom',
                    'ss-poster-focus',
                    'ss-poster-sweep'
                );

                void onChange;
            } catch (_) {
                /* noop */
            }
        };
        // Not every poster is 2:3. It keeps its width and stands on the same line as the text.
        const setPosterShape = (width, height) => {
            const shape = width / height;
            const { style } = document.documentElement;
            if (shape >= 0.64 && shape <= 1.1) {
                style.setProperty('--poster-shape', shape.toFixed(4));
            } else style.removeProperty('--poster-shape');
        };
        const setPoster = url => {
            // In the refactored screensaver, we render the poster on the single #poster element
            try {
                const poster = $('poster');
                if (!poster) return;
                // Ignore a slow full-size image once another poster has been requested
                const token = ++_state.posterToken;
                if (url && _state.loadedPoster === smallPoster(url)) {
                    poster.style.backgroundImage = cssUrl(_state.loadedPoster);
                    setPosterShape(..._state.loadedPosterSize);
                    poster.style.filter = 'none';
                } else if (url) {
                    // PROGRESSIVE LOADING: Show thumbnail first for instant feedback
                    const thumbUrl = url.includes('?')
                        ? `${url}&quality=30&width=400`
                        : `${url}?quality=30&width=400`;

                    poster.style.backgroundImage = cssUrl(thumbUrl);
                    poster.style.filter = 'blur(3px)';
                    poster.style.transition = 'filter 0.5s ease-out';

                    // Load full quality in background
                    const fullImg = new Image();
                    fullImg.onload = () => {
                        if (token !== _state.posterToken) return;
                        poster.style.backgroundImage = cssUrl(fullImg.src);
                        setPosterShape(fullImg.naturalWidth, fullImg.naturalHeight);
                        poster.style.filter = 'none';
                    };
                    fullImg.onerror = () => {
                        if (token !== _state.posterToken) return;
                        // Keep thumbnail, remove blur
                        poster.style.filter = 'none';
                    };
                    fullImg.src = smallPoster(url);
                } else {
                    poster.style.backgroundImage = '';
                }
            } catch (_) {
                /* noop */
            }
        };
        // The tomato stands behind the year and the rating, or on the poster without texts
        let _rtBadge = null;
        let _rtIcon = null;
        let _rtScore = null;
        const ensureRtBadgeAttached = () => {
            try {
                const texts = window.appConfig?.showMetadata !== false && $('meta-info');
                const place = texts || $('poster');
                if (!place) return null;
                if (!_rtBadge) {
                    _rtBadge = document.createElement('span');
                    _rtBadge.id = 'rt-badge';
                }
                if (!_rtIcon) {
                    _rtIcon = document.createElement('img');
                    _rtIcon.id = 'rt-icon';
                    _rtIcon.alt = 'Rotten Tomatoes';
                    // No badge rather than a broken image
                    _rtIcon.onerror = () => {
                        _rtBadge.classList.remove('visible');
                        _rtBadge.style.display = 'none';
                    };
                }
                if (!_rtScore) {
                    _rtScore = document.createElement('span');
                    _rtScore.id = 'rt-score';
                    _rtBadge.append(_rtIcon, _rtScore);
                }
                if (_rtBadge.parentNode !== place) {
                    if (texts) $('rating').after(_rtBadge);
                    else place.append(_rtBadge);
                }
                return _rtBadge;
            } catch (_) {
                return null;
            }
        };
        // Icon for a Rotten Tomatoes score, or '' when there is nothing to show
        const getRtIconUrl = rt => {
            if (!rt) return '';
            // The score is a number or a string like "93%". Old exports have 'rating' instead.
            const score = parseFloat(rt.score || rt.rating);
            let icon = String(rt.icon || '').toLowerCase();
            if (!icon) {
                if (!(score > 0)) return '';
                icon = score >= 60 ? 'fresh' : 'rotten';
            }
            const min = Number(window.appConfig?.rottenTomatoesMinimumScore) || 0;
            if (min > 0 && !(score >= min)) return '';
            // Only certified when the media server says so. Older posterpacks have a guess.
            if (rt.certified === true) return '/icons/rt-certified-fresh.svg';
            if (icon === 'fresh' || icon.startsWith('certified')) return '/icons/rt-fresh.svg';
            return '/icons/rt-rotten.svg';
        };
        const setClearlogo = url => {
            try {
                const el = $('clearlogo');
                if (!el) return;

                // Hidden until the image has loaded, so a missing or broken logo never shows.
                // Whether logos are enabled is up to ensureVisibility().
                if (url && el.getAttribute('src') === url) return;
                el.classList.remove('loaded');
                el.onload = () => {
                    el.classList.add('loaded');
                    api.ensureVisibility();
                };
                el.onerror = () => el.classList.remove('loaded');
                if (url) {
                    el.src = url;
                } else {
                    el.removeAttribute('src');
                }
            } catch (_) {
                /* noop */
            }
        };
        // Heartbeat: smart cooldown to avoid spamming during rapid poster transitions
        // Trigger immediate heartbeat on poster change
        // Simple debounce to prevent duplicate calls within 500ms
        const triggerLiveBeat = () => {
            try {
                const dev = window.PosterramaDevice;
                if (!dev || typeof dev.beat !== 'function') return;
                const now = Date.now();

                // Short debounce only - prevent rapid-fire duplicate calls
                const until = window.__posterramaBeatCooldownUntil || 0;
                if (now < until) return;
                window.__posterramaBeatCooldownUntil = now + 500;

                dev.beat();
            } catch (_) {
                /* noop */
            }
        };
        // The designs (designs.js): one composition instead of the texts, the poster and the clock
        const designOf = () => {
            const design = window.appConfig?.screensaverMode?.design;
            return design && design !== 'classic' ? design : '';
        };
        let _designs = null;
        const loadDesigns = () => {
            if (window.PosterramaScreensaverDesigns)
                return Promise.resolve(window.PosterramaScreensaverDesigns);
            const own = document.querySelector('script[src*="screensaver.js"]');
            const version = /\?.*/.exec(own?.getAttribute('src') || '')?.[0] || '';
            const add = (tag, about) =>
                new Promise(resolve => {
                    const node = document.createElement(tag);
                    node.onload = () => resolve(true);
                    node.onerror = () => {
                        node.remove();
                        resolve(false);
                    };
                    Object.assign(node, about);
                    document.head.appendChild(node);
                });
            _designs =
                _designs ||
                (async () => {
                    add('link', {
                        rel: 'stylesheet',
                        href: `/screensaver/designs.css${version}`,
                    });
                    await add('script', { src: `/pictures.js${version}` });
                    await add('script', { src: `/screensaver/designs.js${version}` });
                    const all = window.PosterramaScreensaverDesigns;
                    if (!all) _designs = null; // The next title tries again
                    return all || null;
                })();
            return _designs;
        };
        /** "Coming soon · 15 January", and for an album also who made it */
        const soonOf = item => {
            const soon = window.PosterramaCore?.comingSoonText?.(item) || '';
            return soon && [item.type === 'music' && item.artist, soon].filter(Boolean).join(' · ');
        };
        /** The design with this title, or the own arrangement when there is none */
        const updateDesign = async item => {
            const design = designOf();
            const mark = () => {
                const { classList } = document.body;
                const isOn = !!design && !!window.PosterramaScreensaverDesigns && !isGuessing();
                classList.toggle('ss-designed', isOn);
                for (const name of ['title', 'wide', 'time'])
                    classList.toggle(`ss-design-is-${name}`, isOn && name === design);
                return isOn;
            };
            if (!mark()) window.PosterramaScreensaverDesigns?.clear();
            if (!design || isGuessing()) return;
            const all = await loadDesigns();
            // Another title, or a game, can have come in the meantime
            if (!all || item !== _state.shownItem || design !== designOf() || !mark()) return;
            _clockUpdateFn?.();
            await all.show(design, item, {
                details: window.appConfig?.showMetadata !== false,
                clock: window.appConfig?.clockWidget !== false,
                soon: soonOf(item),
            });
        };
        const updateInfo = item => {
            updateDesign(item);
            try {
                const metaVisible = window.appConfig?.showMetadata !== false;
                const posterVisible = window.appConfig?.showPoster !== false;
                // Title and tagline
                setText('title', item?.title || '');
                // Beyond Latin letters, digits and punctuation
                $('title')?.classList.toggle(
                    'is-other-script',
                    /[\u0250-\u1dff\u1f00-\u1fff\u2150-\uffff]/.test(item?.title || '')
                );
                setText('tagline', soonOf(item) || item?.tagline || '');
                setText('year', item?.year ? String(item.year) : '');
                setText('rating', window.PosterramaCore.formatRating(item?.rating));
                setText('content-rating', item?.contentRating || item?.officialRating || '');
                // Poster
                if (posterVisible && item?.posterUrl) {
                    setPoster(item.posterUrl);
                    showEl('poster-wrapper', true, 'block');
                    applyPosterEffect({ onChange: true });
                } else {
                    showEl('poster-wrapper', false);
                    try {
                        const poster = $('poster');
                        if (poster) {
                            poster.classList.remove(
                                'ss-poster-tilt',
                                'ss-poster-analogzoom',
                                'ss-poster-focus',
                                'ss-poster-sweep'
                            );
                        }
                    } catch (_) {
                        /* noop */
                    }
                }
                // Clearlogo
                setClearlogo(item?.clearLogoUrl || item?.clearlogo || '');
                // IMDb link handling (disabled in cinema mode)
                try {
                    const posterLink = $('poster-link');
                    const cinemaOn = !!window.appConfig?.cinemaMode;
                    if (posterLink) {
                        if (cinemaOn) {
                            posterLink.removeAttribute('href');
                            posterLink.style.cursor = 'default';
                        } else {
                            // Prefer explicit imdbUrl; fallback to imdbId when available
                            const imdbUrl =
                                (item?.imdbUrl && item.imdbUrl !== 'null' && item.imdbUrl) ||
                                (item?.imdbId ? `https://www.imdb.com/title/${item.imdbId}` : null);
                            if (imdbUrl) {
                                posterLink.href = imdbUrl;
                            } else {
                                posterLink.removeAttribute('href');
                                posterLink.style.cursor = 'default';
                            }
                            posterLink.style.cursor = 'pointer';
                        }
                    }
                } catch (_) {
                    /* noop */
                }
                // Rotten Tomatoes badge/icon
                try {
                    const allowRt = !window.IS_PREVIEW && window.appConfig?.showRottenTomatoes;
                    const badge = ensureRtBadgeAttached();
                    const iconUrl = allowRt ? getRtIconUrl(item?.rottenTomatoes) : '';
                    if (badge) {
                        badge.classList.toggle('visible', !!iconUrl);
                        badge.style.display = iconUrl ? '' : 'none';
                        if (iconUrl) _rtIcon.src = iconUrl;
                        // A percentage, or nothing when the server only knows fresh or rotten
                        const { score, rating } = item?.rottenTomatoes || {};
                        const percent = Math.round(parseFloat(score || rating));
                        const known = !!iconUrl && percent > 10 && percent <= 100;
                        _rtScore.textContent = known ? `${percent}%` : '';
                        // Plex gives the same score as its own rating: once is enough
                        const stars = $('rating');
                        if (known && Math.round(parseFloat(stars?.textContent) * 10) === percent)
                            stars.textContent = '';
                    }
                } catch (_) {
                    /* noop */
                }
                // Container visibility
                const infoContainer = $('info-container');
                if (infoContainer) {
                    const show = metaVisible || (posterVisible && !!item?.posterUrl);
                    infoContainer.classList.toggle('visible', show);
                    infoContainer.style.display = show ? 'flex' : 'none';
                }
            } catch (_) {
                /* noop */
            }
        };

        // A long title gets smaller, and then shorter, so that the text does not run off the top
        const fitTitle = () => {
            const title = $('title');
            const text = $('text-wrapper');
            const box = $('info-container');
            if (!title || !text || !box) return;
            const tagline = $('tagline');
            title.style.cssText = '';
            tagline?.style.removeProperty('display');
            const scale = parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue('--content-scale')
            );
            const room =
                (box.clientHeight - parseFloat(getComputedStyle(box).paddingBottom)) / (scale || 1);
            const isTooHigh = () => text.offsetHeight > room;
            const size = parseFloat(getComputedStyle(title).fontSize);
            // Not higher than the poster next to it, when a somewhat smaller title is enough
            const poster = $('poster')?.offsetHeight / (scale || 1);
            for (const part of [0.85, 0.7]) {
                if (!(poster > 0) || text.offsetHeight <= poster) break;
                title.style.fontSize = `${size * part}px`;
            }
            if (!(room > 0) || !isTooHigh()) return;
            for (const part of [0.9, 0.8, 0.7, 0.6]) {
                title.style.fontSize = `${size * part}px`;
                if (!isTooHigh()) return;
            }
            const linesThatFit = () =>
                Math.floor(
                    (room - text.offsetHeight + title.offsetHeight) /
                        parseFloat(getComputedStyle(title).lineHeight)
                );
            if (linesThatFit() < 2) tagline?.style.setProperty('display', 'none', 'important');
            title.style.display = '-webkit-box';
            title.style.webkitBoxOrient = 'vertical';
            title.style.webkitLineClamp = Math.max(1, linesThatFit());
            title.style.overflow = 'hidden';
        };

        // "Guess the film" (guess.js), only loaded when that option is on
        const GUESS_EVERY = 4; // With 'sometimes'
        let _guessScript = null;
        let _guess = null; // The title that came in without its name; `isOpen` until the answer
        let _titlesSinceGuess = GUESS_EVERY; // The first one that can be is one
        const isGuessOn = () => ['sometimes', 'always'].includes(window.appConfig?.guessTheFilm);
        const isGuessing = () => !!_guess?.isOpen;
        const loadGuess = () => {
            if (window.PosterramaGuess) return Promise.resolve(window.PosterramaGuess);
            _guessScript =
                _guessScript ||
                new Promise(resolve => {
                    const script = document.createElement('script');
                    script.src = `/screensaver/guess.js${window.PosterramaCore?.fileVersion?.() || ''}`;
                    script.onload = () => resolve(window.PosterramaGuess);
                    script.onerror = () => {
                        // Titles come in as usual, and the next one tries again
                        _guessScript = null;
                        script.remove();
                        resolve(null);
                    };
                    document.head.appendChild(script);
                });
            return _guessScript;
        };
        // How long a title that comes now is on the screen
        const timeLeft = () => {
            const interval = getIntervalMs();
            const { syncEnabled } = window.appConfig || {};
            const isSynced = syncEnabled !== false && syncEnabled !== 'different';
            if (!isSynced) return interval;
            const passed = Date.now() - _state.syncedAt;
            if (passed < interval) return interval - passed;
            // The other screens change at whole steps of the clock; the first sign is still to come
            const isWaiting =
                !_state.syncedAt &&
                !_state.shownItem &&
                !!window.PosterramaDevice?.getState?.()?.deviceId;
            return isWaiting ? interval - (Date.now() % interval) : interval;
        };
        const isGuessTurn = (item, opts) => {
            if (!isGuessOn()) return false;
            // The same title once more, for example with another movement
            if (opts.keepIndex && item === _state.shownItem) return isGuessing();
            if (opts.step < 0) return false; // Back to one that was there: with its name
            if (window.appConfig.guessTheFilm === 'always' || opts.guess) return true;
            // Together with the other screens
            if (opts.slot !== undefined) return opts.slot % GUESS_EVERY === 0;
            return _titlesSinceGuess >= GUESS_EVERY - 1;
        };
        /** The game for a title, or null when it comes in as usual */
        const guessFor = async (item, url, opts, wanted) => {
            if (!isGuessTurn(item, opts)) return null;
            const guess = await loadGuess();
            // Too short to think about it, and to read the answer
            const isLongEnough = timeLeft() >= Math.min(getIntervalMs(), 12000) * 0.85;
            if (!guess?.canGuess(item) || !isLongEnough || !wanted()) return null;
            return guess.prepare({ item, url, isWhole: opts.isTravel, wanted });
        };
        const clearGuessScene = layer => layer.querySelector('.guess-scene')?.remove();

        // Global clock update function that can be called from anywhere
        let _clockUpdateFn = null;

        const api = {
            // Lifecycle: start screensaver helpers (idempotent)
            start() {
                try {
                    if (_state.started) return;
                    _state.started = true;
                    _state.appliedSettings = snapshotSettings(window.appConfig || {});
                    window.PosterramaCore?.apart?.join({
                        stays: () => _state.paused || _state.isPinned,
                        every: getIntervalMs,
                        next: () => {
                            api.startCycler();
                            api.showNextBackground({ forceNext: true });
                        },
                    });

                    // Add a mode class so shared CSS selectors can apply consistently.
                    try {
                        if (document && document.body) {
                            document.body.classList.add('screensaver-mode');
                        }
                    } catch (_) {
                        /* noop */
                    }

                    // Initialize clock widget
                    try {
                        const updateClock = () => {
                            try {
                                const config = window.appConfig || {};
                                const format = config.clockFormat || '24h';
                                const timezone = config.clockTimezone || 'auto';

                                // Get current time in the specified timezone
                                let now;
                                const isLocalTimezone =
                                    timezone === 'local' ||
                                    timezone === 'auto' ||
                                    timezone === 'Auto' ||
                                    !timezone;

                                if (isLocalTimezone) {
                                    now = new Date();
                                } else {
                                    // Use Intl API for timezone support
                                    const timeString = new Date().toLocaleString('en-US', {
                                        timeZone: timezone,
                                    });
                                    now = new Date(timeString);
                                }

                                let hours = now.getHours();
                                const minutes = String(now.getMinutes()).padStart(2, '0');

                                // Apply 12h/24h format
                                if (format === '12h') {
                                    hours = hours % 12 || 12; // Convert 0 to 12 for midnight
                                }

                                const hoursStr = String(hours).padStart(2, '0');
                                const hoursEl = document.getElementById('time-hours');
                                const minutesEl = document.getElementById('time-minutes');

                                if (hoursEl) hoursEl.textContent = hoursStr;
                                if (minutesEl) minutesEl.textContent = minutes;
                                const half =
                                    format === '12h' ? (now.getHours() < 12 ? 'AM' : 'PM') : '';
                                setText('time-ampm', half);
                                window.PosterramaScreensaverDesigns?.tick({
                                    hours: format === '12h' ? String(hours) : hoursStr,
                                    minutes,
                                    half,
                                    date: now.toLocaleDateString([], {
                                        weekday: 'long',
                                        day: 'numeric',
                                        month: 'long',
                                    }),
                                });
                            } catch (e) {
                                console.error('[Clock] Error in updateClock:', e);
                                // Fallback to simple local time on error - but respect format!
                                try {
                                    const config = window.appConfig || {};
                                    const format = config.clockFormat || '24h';
                                    const now = new Date();
                                    let hours = now.getHours();

                                    if (format === '12h') {
                                        hours = hours % 12 || 12;
                                    }

                                    const hoursStr = String(hours).padStart(2, '0');
                                    const minutes = String(now.getMinutes()).padStart(2, '0');
                                    const hoursEl = document.getElementById('time-hours');
                                    const minutesEl = document.getElementById('time-minutes');
                                    if (hoursEl) hoursEl.textContent = hoursStr;
                                    if (minutesEl) minutesEl.textContent = minutes;
                                } catch (fallbackErr) {
                                    console.error('[Clock] Fallback also failed:', fallbackErr);
                                }
                            }
                        };
                        _clockUpdateFn = updateClock; // Store for later use
                        updateClock(); // Initial update
                        if (_state.clockTimer) clearInterval(_state.clockTimer);
                        _state.clockTimer = setInterval(updateClock, 1000); // Update every second
                    } catch (_) {
                        /* clock update is optional */
                    }

                    if (isGuessOn()) loadGuess();
                    if (designOf()) loadDesigns();

                    // Seed a random starting index so refresh doesn't always begin at same item
                    try {
                        const items = Array.isArray(window.mediaQueue) ? window.mediaQueue : [];
                        if (items.length > 0 && (_state.idx === -1 || _state.idx == null)) {
                            _state.idx = Math.floor(Math.random() * items.length) - 1;
                        }
                        // Build a shuffled traversal order without mutating mediaQueue
                        const n = items.length;
                        if (n > 0) {
                            _state.order = Array.from({ length: n }, (_, i) => i);
                            for (let i = n - 1; i > 0; i--) {
                                const j = Math.floor(Math.random() * (i + 1));
                                const t = _state.order[i];
                                _state.order[i] = _state.order[j];
                                _state.order[j] = t;
                            }
                        } else {
                            _state.order = null;
                        }
                    } catch (_) {
                        /* noop */
                    }
                    // Ensure visibility now and on interval in case config changes async
                    api.ensureVisibility();
                    if (_state.ensureTimer) clearInterval(_state.ensureTimer);
                    _state.ensureTimer = setInterval(() => {
                        try {
                            api.ensureVisibility();
                        } catch (_) {
                            /* noop */
                        }
                    }, 4000);
                    // Reinitialize background layers once on start
                    setTimeout(() => {
                        try {
                            api.reinitBackground();
                            api.startCycler();
                        } catch (_) {
                            /* noop */
                        }
                    }, 50);
                    // Controls: wire buttons and transient visibility on user interaction
                    try {
                        const container = document.getElementById('controls-container');
                        const prevBtn = document.getElementById('prev-button');
                        const nextBtn = document.getElementById('next-button');
                        const pauseBtn = document.getElementById('pause-button');
                        let hideTimer = null;
                        const showControls = () => {
                            if (!container) return;
                            container.classList.add('visible');
                            try {
                                document.body.style.cursor = 'default';
                            } catch (_) {
                                /* noop */
                            }
                            if (hideTimer) clearTimeout(hideTimer);
                            hideTimer = setTimeout(() => {
                                try {
                                    container.classList.remove('visible');
                                    document.body.style.cursor = 'none';
                                } catch (_) {
                                    /* noop */
                                }
                            }, 2500);
                        };
                        const onInteract = () => showControls();
                        // Bind to body for faster response similar to legacy behavior
                        if (document && document.body) {
                            document.body.addEventListener('mousemove', onInteract, {
                                passive: true,
                            });
                            document.body.addEventListener('touchstart', onInteract, {
                                passive: true,
                            });
                        } else {
                            ['mousemove', 'touchstart'].forEach(evt => {
                                window.addEventListener(evt, onInteract, { passive: true });
                            });
                        }
                        if (prevBtn)
                            prevBtn.onclick = () => {
                                try {
                                    window.__posterramaPlayback &&
                                        window.__posterramaPlayback.prev &&
                                        window.__posterramaPlayback.prev();
                                } catch (_) {
                                    /* noop */
                                }
                                showControls();
                            };
                        if (nextBtn)
                            nextBtn.onclick = () => {
                                try {
                                    window.__posterramaPlayback &&
                                        window.__posterramaPlayback.next &&
                                        window.__posterramaPlayback.next();
                                } catch (_) {
                                    /* noop */
                                }
                                // Note: triggerLiveBeat() removed - playback hooks already send it
                                showControls();
                            };
                        if (pauseBtn)
                            pauseBtn.onclick = () => {
                                try {
                                    if (_state.paused) {
                                        window.__posterramaPlayback &&
                                            window.__posterramaPlayback.resume &&
                                            window.__posterramaPlayback.resume();
                                    } else {
                                        window.__posterramaPlayback &&
                                            window.__posterramaPlayback.pause &&
                                            window.__posterramaPlayback.pause();
                                    }
                                } catch (_) {
                                    /* noop */
                                }
                                // Prompt a fast live update after pause toggle
                                try {
                                    triggerLiveBeat();
                                } catch (_) {
                                    /* noop */
                                }
                                showControls();
                            };
                        // Keyboard, D-pad and remote control
                        const onKeydown = e => {
                            const tag = e.target && e.target.tagName;
                            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
                            showControls();
                            const playback = window.__posterramaPlayback;
                            if (!playback) return;

                            switch (e.key) {
                                case 'ArrowRight':
                                    e.preventDefault();
                                    playback.next();
                                    break;
                                case 'ArrowLeft':
                                    e.preventDefault();
                                    playback.prev();
                                    break;
                                case ' ':
                                case 'Enter':
                                case 'MediaPlayPause':
                                    e.preventDefault();
                                    if (e.repeat) break;
                                    if (_state.paused) playback.resume();
                                    else playback.pause();
                                    break;
                                case 'MediaPause':
                                    e.preventDefault();
                                    if (!_state.paused) playback.pause();
                                    break;
                                case 'MediaPlay':
                                    e.preventDefault();
                                    if (_state.paused) playback.resume();
                                    break;
                            }
                        };
                        if (!_state.keysBound) {
                            _state.keysBound = true;
                            document.addEventListener('keydown', onKeydown);
                        }
                    } catch (_) {
                        /* noop */
                    }

                    // === Pause Indicator ===
                    let pauseIndicatorEl = null;

                    const createPauseIndicator = () => {
                        if (pauseIndicatorEl) return;
                        pauseIndicatorEl = document.createElement('div');
                        pauseIndicatorEl.className = 'screensaver-pause-indicator';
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
                            z-index: 9999;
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
                        if (cfg?.pauseIndicator?.enabled === false) return hidePauseIndicator();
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

                    // The setting can change while the screen is paused
                    window.removeEventListener('settingsUpdated', _state.onPauseSetting);
                    _state.onPauseSetting = () => {
                        if (_state.paused) showPauseIndicator();
                    };
                    window.addEventListener('settingsUpdated', _state.onPauseSetting);

                    const setPaused = paused => {
                        _state.paused = paused;
                        window.__posterramaPaused = paused;
                        const pauseBtn = document.getElementById('pause-button');
                        if (pauseBtn) pauseBtn.classList.toggle('is-paused', paused);
                        if (paused) {
                            showPauseIndicator();
                        } else {
                            setPinned(false);
                            hidePauseIndicator();
                        }
                    };

                    // A pinned item stays on screen until it is unpinned or someone moves on. The
                    // globals are reported to the server in the heartbeat.
                    const setPinned = pinned => {
                        _state.isPinned = pinned;
                        _state.pinnedMediaId = pinned
                            ? window.__posterramaCurrentMediaId || null
                            : null;
                        window.__posterramaPinned = pinned;
                        window.__posterramaPinnedMediaId = _state.pinnedMediaId;
                    };

                    // Playback exposure for device mgmt
                    try {
                        window.__posterramaPlayback = {
                            next: () => {
                                try {
                                    setPaused(false);
                                    api.showNextBackground({ forceNext: true });
                                } catch (_) {
                                    /* noop */
                                }
                            },
                            prev: () => {
                                try {
                                    setPaused(false);
                                    api.showNextBackground({ forceNext: true, step: -1 });
                                } catch (_) {
                                    /* noop */
                                }
                            },
                            // One particular film, for the preview in the admin
                            show: film => {
                                const name = item => item?.key ?? item?.id ?? item?.posterUrl;
                                if (!name(film)) return;
                                const items = window.mediaQueue || [];
                                const order =
                                    _state.order?.length === items.length
                                        ? [..._state.order]
                                        : items.map((_, i) => i);
                                let at = order.findIndex(
                                    index => name(items[index]) === name(film)
                                );
                                // Only some titles of a large library are here
                                if (at < 0) {
                                    window.mediaQueue = [...items, film];
                                    at = _state.idx + 1;
                                    order.splice(at, 0, items.length);
                                }
                                _state.order = order;
                                setPaused(false);
                                _state.idx = at;
                                api.showNextBackground({ keepIndex: true, forceNext: true });
                            },
                            pause: () => {
                                setPaused(true);
                                _guess?.pause();
                                try {
                                    triggerLiveBeat();
                                } catch (_) {
                                    /* noop */
                                }
                            },
                            resume: () => {
                                setPaused(false);
                                // Time to think: the same title goes on, up to its answer
                                if (_guess?.resume()) {
                                    api.startCycler();
                                    triggerLiveBeat();
                                    return;
                                }
                                // Note: triggerLiveBeat() removed - showNextBackground sends it
                                api.showNextBackground({ forceNext: true });
                            },
                            pin: () => {
                                // Nothing to hold on to yet
                                if (!window.__posterramaCurrentMedia) return;
                                setPinned(true);
                                triggerLiveBeat();
                            },
                            unpin: () => {
                                setPinned(false);
                                triggerLiveBeat();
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
                                    /* noop */
                                }
                            },
                        };
                    } catch (_) {
                        /* noop */
                    }
                } catch (_) {
                    /* noop */
                }
            },
            // Lifecycle: stop screensaver helpers
            stop() {
                try {
                    if (_state.ensureTimer) {
                        clearInterval(_state.ensureTimer);
                        _state.ensureTimer = null;
                    }
                    if (_state.cycleTimer) {
                        clearInterval(_state.cycleTimer);
                        _state.cycleTimer = null;
                    }
                    if (_state.clockTimer) {
                        clearInterval(_state.clockTimer);
                        _state.clockTimer = null;
                    }
                    clearTimeout(_state.syncTimer);
                    _guess?.end();
                    _guess = null;
                    _state.started = false;
                } catch (_) {
                    /* noop */
                }
            },
            // Start background cycling using appConfig.transitionEffect/transitionIntervalSeconds
            startCycler() {
                try {
                    if (_state.cycleTimer) {
                        clearInterval(_state.cycleTimer);
                        _state.cycleTimer = null;
                    }
                    // Determine interval and effect
                    const intervalMs = getIntervalMs();
                    _state.cycleTimer = setInterval(() => {
                        try {
                            if (_state.paused || _state.isPinned || window.__posterramaPoweredOff)
                                return;
                            api.showNextBackground();
                        } catch (_) {
                            /* noop */
                        }
                    }, intervalMs);

                    // Only advance immediately if no background is currently shown
                    // (prevents skipping the first media item on fresh load)
                    const layerA = document.getElementById('layer-a');
                    const layerB = document.getElementById('layer-b');
                    const hasBackground =
                        (layerA &&
                            layerA.style.backgroundImage &&
                            layerA.style.backgroundImage !== 'none') ||
                        (layerB &&
                            layerB.style.backgroundImage &&
                            layerB.style.backgroundImage !== 'none');

                    if (!hasBackground) {
                        // No background yet, show first one immediately
                        setTimeout(() => {
                            try {
                                api.showNextBackground({ immediate: true });
                            } catch (_) {
                                /* noop: startCycler best-effort */
                            }
                        }, 10);
                    }
                } catch (_) {
                    /* noop */
                }
            },
            // The server announces every change shortly in advance (Device Sync). All screens then
            // change at that moment, to the same item.
            onSyncTick(tick) {
                const config = window.appConfig || {};
                const periodMs = Number(tick?.periodMs);
                const nextAt = Number(tick?.nextAt);
                if (!_state.started || !(periodMs > 0) || !(nextAt > 0)) return;
                if (config.syncEnabled === false || config.syncEnabled === 'different') return;
                if (_state.paused || _state.isPinned || window.__posterramaPoweredOff) return;
                // A screen with an interval of its own (device profile) keeps its own pace
                if (periodMs !== getIntervalMs()) return;
                // Somebody took the time to think about this title: first its answer
                if (_guess?.wasPaused) return;

                // Measured on the server's clock, as the clock of a display can be off
                const delay = Math.max(0, nextAt - Number(tick.serverTime || Date.now()));

                const slot = Math.round(nextAt / periodMs);
                if (slot === _state.syncedSlot) return;
                const position = syncedPosition(slot);
                if (position === -1) return;
                const own = window.PosterramaCore.ownPosterAt?.(slot);

                // Load the image now, so it is there on time
                const item = own || window.mediaQueue[_state.order[position]];
                const url = [item.backgroundUrl, item.posterUrl].find(isUsableUrl);
                if (url) new Image().src = screenImage(url);

                // This change replaces the one of our own timer
                clearInterval(_state.cycleTimer);
                clearTimeout(_state.syncTimer);
                _state.syncTimer = setTimeout(() => {
                    _state.syncedSlot = slot;
                    _state.syncedAt = Date.now();
                    if (!_state.started) return;
                    api.startCycler();
                    if (_state.paused || _state.isPinned || window.__posterramaPoweredOff) return;
                    if (own) return showOwn(own, () => api.showNextBackground({ forceNext: true }));
                    // The list can have been replaced in the meantime
                    const target = syncedPosition(slot);
                    if (target === -1) return;
                    _state.idx = target;
                    if (isAlreadyShown(window.mediaQueue[_state.order[target]])) return;
                    api.showNextBackground({ keepIndex: true, forceNext: true, slot });
                }, delay);
            },
            // Advance to next media item and transition layers
            showNextBackground(opts = {}) {
                try {
                    if (_state.isTransitioning && !opts.forceNext && !opts.immediate) {
                        return;
                    }

                    // Don't rotate if poster is pinned
                    if (_state.isPinned && !opts.forceNext) {
                        return;
                    }

                    // Let a slow image finish loading instead of replacing it on every tick
                    if (
                        !opts.forceNext &&
                        !opts.retry &&
                        _state.loadingSince &&
                        Date.now() - _state.loadingSince < 30000
                    ) {
                        return;
                    }

                    const la = document.getElementById('layer-a');
                    const lb = document.getElementById('layer-b');
                    if (!la || !lb) return;

                    const items = Array.isArray(window.mediaQueue) ? window.mediaQueue : [];
                    // Ensure shuffled order is aligned with current list size
                    if (!_state.order || _state.order.length !== items.length) {
                        const n = items.length;
                        if (n > 0) {
                            _state.order = Array.from({ length: n }, (_, i) => i);
                            for (let i = n - 1; i > 0; i--) {
                                const j = Math.floor(Math.random() * (i + 1));
                                const t = _state.order[i];
                                _state.order[i] = _state.order[j];
                                _state.order[j] = t;
                            }
                        } else {
                            _state.order = null;
                        }
                    }
                    const total = items.length;
                    if (total === 0) return; // nothing to do

                    // Once every so many titles a picture of the owner. When it cannot be loaded
                    // the next title comes instead.
                    const forward = !opts.keepIndex && !opts.retry && (opts.step || 1) > 0;
                    const own = forward && window.PosterramaCore.nextOwnPoster?.();
                    if (own) {
                        showOwn(own, () => api.showNextBackground(opts));
                        return;
                    }

                    // Pick the item to show, skipping items without a background image
                    const step = opts.step || (opts.keepIndex ? 0 : 1);
                    const itemAt = i =>
                        items[_state.order && _state.order.length === total ? _state.order[i] : i];
                    const wrap = i => ((i % total) + total) % total;
                    // This title, or the nearest one that no other screen shows
                    const notElsewhere = (index, by) => {
                        const { apart } = window.PosterramaCore;
                        if (!apart) return index;
                        const field = items.some(item => isUsableUrl(item?.backgroundUrl))
                            ? 'backgroundUrl'
                            : 'posterUrl';
                        const all = items.map((_, i) => itemAt(i));
                        return apart.pick(all, index, by, item => isUsableUrl(item[field]));
                    };
                    // The title before an own poster is still the current one
                    const back = step < 0 && window.PosterramaCore.isOwnPosterShown?.();
                    const startIdx = step
                        ? notElsewhere(wrap(_state.idx + (back ? 0 : step)), step)
                        : Math.max(0, Math.min(_state.idx, total - 1));
                    let nextUrl = null;
                    for (const field of ['backgroundUrl', 'posterUrl']) {
                        for (let i = 0; i < total && !nextUrl; i++) {
                            const candidate = wrap(startIdx + i * (step || 1));
                            const url = itemAt(candidate)?.[field];
                            if (isUsableUrl(url)) {
                                _state.idx = candidate;
                                nextUrl = url;
                            }
                        }
                    }
                    if (!nextUrl) return;
                    const nextItem = itemAt(_state.idx);
                    const isTick = !opts.forceNext && !opts.immediate && !opts.keepIndex;
                    if (isTick && isAlreadyShown(nextItem)) return;
                    window.PosterramaCore.apart?.claim(nextItem);

                    // Expose current media EARLY (before image load) for accurate initial heartbeat
                    try {
                        window.__posterramaCurrentMedia = nextItem;
                        window.__posterramaCurrentMediaId =
                            nextItem?.key ||
                            nextItem?.id ||
                            nextItem?.title ||
                            nextItem?.posterUrl ||
                            null;
                        window.__posterramaPaused = !!_state.paused;

                        // Track display for KPI dashboard (fire-and-forget)
                        if (nextItem?.key && nextItem?.title && !window.appConfig?.isPublicSite) {
                            fetch('/api/v1/metrics/track-display', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    mediaId: nextItem.key,
                                    title: nextItem.title,
                                }),
                            }).catch(() => {
                                /* ignore */
                            });
                        }
                    } catch (_) {
                        /* noop */
                    }

                    // Send early heartbeat so admin sees correct initial media
                    // (before waiting for image preload)
                    if (opts.sendEarlyBeat !== false) {
                        try {
                            triggerLiveBeat();
                        } catch (_) {
                            /* noop */
                        }
                    }

                    const resetLayer = layer => {
                        try {
                            layer.style.animation = 'none';
                            layer.classList.remove('is-travelling');
                            layer.removeAttribute('data-ken-burns');
                            layer.removeAttribute('data-ss-kenburns');
                            layer.style.transition = 'none';
                            layer.style.transform = 'translate3d(0,0,0)';
                        } catch (_) {
                            /* noop */
                        }
                    };

                    const setSceneVars = vars => {
                        try {
                            const b = document.body;
                            if (!b) return;
                            if (typeof vars.ms === 'number') {
                                b.style.setProperty('--ss-scene-ms', `${Math.max(0, vars.ms)}ms`);
                            }
                            if (typeof vars.xPx === 'number') {
                                b.style.setProperty('--ss-scene-x', `${Math.round(vars.xPx)}px`);
                            }
                            if (typeof vars.opacity === 'number') {
                                b.style.setProperty(
                                    '--ss-scene-opacity',
                                    String(Math.max(0, Math.min(1, vars.opacity)))
                                );
                            }
                        } catch (_) {
                            /* noop */
                        }
                    };

                    const getTimings = () => {
                        const intervalMs = getIntervalMs();
                        // Reduced motion: keep rotating, but only cross-fade
                        const effect = prefersReducedMotion()
                            ? 'fade'
                            : String(window.appConfig?.transitionEffect || 'slide').toLowerCase();

                        // Keep non-KenBurns transitions short so the image is mostly static.
                        // Ken Burns animates continuously for the full interval.
                        const transitionMs = Math.max(
                            320,
                            Math.min(1400, Math.round(intervalMs * 0.22))
                        );

                        return {
                            effect,
                            intervalMs,
                            transitionMs,
                        };
                    };

                    const slideOffsetPx = (() => {
                        try {
                            const vw = window.innerWidth || 1920;
                            // ~12% of viewport width, clamped.
                            return Math.max(80, Math.min(320, Math.round(vw * 0.12)));
                        } catch (_) {
                            return 160;
                        }
                    })();

                    // Preload next image before switching
                    const loadToken = ++_state.loadToken;
                    _state.loadingSince = Date.now();
                    const skip = () => {
                        if (loadToken !== _state.loadToken) return;
                        _state.loadingSince = 0;
                        // Broken image: move on to the next item, but do not loop endlessly
                        const retry = (opts.retry || 0) + 1;
                        if (retry <= Math.min(3, total - 1)) {
                            api.showNextBackground({
                                ...opts,
                                keepIndex: false,
                                step: opts.step || 1,
                                retry,
                            });
                        } else if (!la.style.backgroundImage && !lb.style.backgroundImage) {
                            show(); // Better its text and poster than an empty screen
                        }
                    };
                    // Without its own artwork a title gets its poster as background
                    const isTravel = getTimings().effect === 'travel';
                    const backgroundImage = isTravel ? travelImage : screenImage;
                    const loadBackground = async () => {
                        const urls = [nextUrl, nextItem?.posterUrl].filter(isUsableUrl);
                        for (const url of new Set(urls)) {
                            if (await window.PosterramaCore.loadImage(backgroundImage(url)))
                                return url;
                            if (loadToken !== _state.loadToken) return null;
                        }
                        return null;
                    };
                    const show = (startTravel, game = null) => {
                        // A newer request has replaced this one
                        if (loadToken !== _state.loadToken) return;
                        _state.loadingSince = 0;
                        _state.shownItem = nextItem;
                        window.PosterramaCore.hideOwnPoster?.();
                        const transitionToken = ++_state.transitionToken;
                        const isCurrent = () => transitionToken === _state.transitionToken;
                        // From here on the answer of the title before does not come any more
                        _guess?.stop();
                        const until = Date.now() + timeLeft();
                        const putTexts = () => {
                            _guess?.end();
                            _guess = game;
                            _titlesSinceGuess = game ? 0 : _titlesSinceGuess + 1;
                            if (!game) return updateInfo(nextItem);
                            updateDesign(nextItem); // Not over a game
                            game.start({
                                ms: until - Date.now(),
                                onAnswer: () => {
                                    setSceneVars({ ms: 900, xPx: 0, opacity: 1 });
                                    updateInfo(nextItem);
                                    api.ensureVisibility();
                                },
                            });
                            if (_state.paused) game.pause();
                        };
                        // Choose inactive/active layers from globals if present
                        const active = window.activeLayer || la;
                        const inactive = window.inactiveLayer || lb;
                        try {
                            const { effect, intervalMs, transitionMs } = getTimings();

                            const bgEffect = ['kenburns', 'travel', 'fade', 'slide'].includes(
                                effect
                            )
                                ? effect
                                : 'fade';

                            // These go on for as long as the picture is there
                            const isMoving = ['kenburns', 'travel'].includes(bgEffect);
                            const effectMs = isMoving ? intervalMs : transitionMs;
                            // Then only what belongs to the film changes, and the clock stays
                            document.body.classList.toggle('ss-clock-stays', isMoving);

                            // Mark transitioning to avoid overlap
                            _state.isTransitioning = !opts.immediate;

                            // Reset layers
                            // Important: for Ken Burns we must NOT reset the outgoing (active) layer,
                            // otherwise it snaps back to the default transform/scale during the fade.
                            // Keep its animation running and only fade its opacity.
                            if (!isMoving) {
                                resetLayer(active);
                            }
                            resetLayer(inactive);

                            // Prepare inactive background
                            inactive.style.backgroundImage = cssUrl(backgroundImage(nextUrl));
                            startTravel?.();
                            clearGuessScene(inactive);
                            if (game) {
                                game.cover(inactive);
                                // It has its whole time, also when somebody asked for this title
                                api.startCycler();
                            }

                            active.style.zIndex = '0';
                            inactive.style.zIndex = '1';

                            // Fast path: first paint or forced immediate
                            if (opts.immediate) {
                                active.style.opacity = '0';
                                inactive.style.opacity = '1';
                                try {
                                    window.activeLayer = inactive;
                                    window.inactiveLayer = active;
                                } catch (_) {
                                    /* noop */
                                }
                                putTexts();
                                try {
                                    api.ensureVisibility();
                                } catch (_) {
                                    /* noop */
                                }
                                try {
                                    setSceneVars({ ms: 0, xPx: 0, opacity: 1 });
                                } catch (_) {
                                    /* noop */
                                }
                                _state.isTransitioning = false;
                                return;
                            }

                            // Scene (foreground + widgets) uses CSS variables
                            const halfOutMs = Math.max(160, Math.floor(effectMs / 2));
                            const halfInMs = Math.max(160, effectMs - halfOutMs);

                            // The text and the small poster go, and those of the next film come
                            const fadeForeground = (outMs, inMs) => {
                                setSceneVars({ ms: outMs, xPx: 0, opacity: 0 });
                                setTimeout(() => {
                                    if (!isCurrent()) return;
                                    try {
                                        putTexts();
                                        api.ensureVisibility();
                                    } catch (_) {
                                        /* noop */
                                    }
                                    setSceneVars({ ms: inMs, xPx: 0, opacity: 1 });
                                }, outMs);
                            };

                            // Background transition: the new one appears over the old one, which stays
                            // as it is until it is covered. Fading both lets the dark page through.
                            active.style.transition = 'none';
                            active.style.opacity = '1';
                            if (bgEffect === 'fade' || bgEffect === 'none') {
                                inactive.style.opacity = '0';
                                inactive.style.transition = `opacity ${effectMs}ms ease-in-out`;
                                requestAnimationFrame(() => {
                                    inactive.style.opacity = '1';
                                });

                                fadeForeground(halfOutMs, halfInMs);

                                setTimeout(() => {
                                    if (!isCurrent()) return;
                                    try {
                                        window.activeLayer = inactive;
                                        window.inactiveLayer = active;
                                        resetLayer(active);
                                        clearGuessScene(active);
                                        active.style.opacity = '0';
                                        inactive.style.opacity = '1';
                                    } catch (_) {
                                        /* noop */
                                    }
                                    _state.isTransitioning = false;
                                }, effectMs + 50);
                            } else if (bgEffect === 'slide') {
                                // Background: the new one slides in from the right over the old one.
                                // As much larger as it is shifted, so its own edge never shows.
                                inactive.style.opacity = '0';
                                inactive.style.transform = 'translate3d(4%,0,0) scale(1.08)';
                                void inactive.offsetWidth; // Start from there
                                inactive.style.transition = `transform ${effectMs}ms ease-in-out, opacity ${effectMs}ms ease-in-out`;
                                requestAnimationFrame(() => {
                                    inactive.style.transform = 'translate3d(0,0,0) scale(1)';
                                    inactive.style.opacity = '1';
                                });

                                // Foreground: slide-out left, jump right, slide-in
                                setSceneVars({ ms: halfOutMs, xPx: -slideOffsetPx, opacity: 0 });
                                setTimeout(() => {
                                    if (!isCurrent()) return;
                                    try {
                                        putTexts();
                                        api.ensureVisibility();
                                    } catch (_) {
                                        /* noop */
                                    }
                                    // Jump to the right off-screen before sliding in
                                    setSceneVars({ ms: 0, xPx: slideOffsetPx, opacity: 0 });
                                    requestAnimationFrame(() => {
                                        setSceneVars({ ms: halfInMs, xPx: 0, opacity: 1 });
                                    });
                                }, halfOutMs);

                                setTimeout(() => {
                                    if (!isCurrent()) return;
                                    try {
                                        window.activeLayer = inactive;
                                        window.inactiveLayer = active;
                                        resetLayer(active);
                                        clearGuessScene(active);
                                        active.style.opacity = '0';
                                        inactive.style.opacity = '1';
                                        inactive.style.transform = 'translate3d(0,0,0)';
                                    } catch (_) {
                                        /* noop */
                                    }
                                    _state.isTransitioning = false;
                                }, effectMs + 50);
                            } else {
                                // Classic Ken Burns: slow pan + zoom with a gentle crossfade.
                                // (No effectPauseTime; the animation itself is the whole interval.)
                                const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
                                const rand = (min, max) => min + Math.random() * (max - min);

                                const crossfadeMs = clamp(Math.round(intervalMs * 0.16), 650, 1600);
                                const safeCrossfadeMs = clamp(crossfadeMs, 350, intervalMs - 400);

                                if (bgEffect === 'kenburns') {
                                    // Pan as far as the scale leaves room, so no edge comes into view
                                    const zoomIn = Math.random() < 0.75;
                                    const fromScale = zoomIn ? rand(1.03, 1.08) : rand(1.1, 1.17);
                                    const toScale = zoomIn ? rand(1.1, 1.17) : rand(1.03, 1.08);

                                    const room = scale => (scale - 1) * 50 - 0.1;
                                    const pan = (most, scale) =>
                                        rand(-1, 1) * Math.min(most, room(scale));
                                    const fromX = pan(4, fromScale);
                                    const fromY = pan(3, fromScale);
                                    const toX = pan(4, toScale);
                                    const toY = pan(3, toScale);

                                    inactive.setAttribute('data-ss-kenburns', 'true');
                                    inactive.style.setProperty(
                                        '--ss-kb-from-x',
                                        `${fromX.toFixed(2)}%`
                                    );
                                    inactive.style.setProperty(
                                        '--ss-kb-from-y',
                                        `${fromY.toFixed(2)}%`
                                    );
                                    inactive.style.setProperty(
                                        '--ss-kb-to-x',
                                        `${toX.toFixed(2)}%`
                                    );
                                    inactive.style.setProperty(
                                        '--ss-kb-to-y',
                                        `${toY.toFixed(2)}%`
                                    );
                                    inactive.style.setProperty(
                                        '--ss-kb-from-scale',
                                        String(fromScale.toFixed(3))
                                    );
                                    inactive.style.setProperty(
                                        '--ss-kb-to-scale',
                                        String(toScale.toFixed(3))
                                    );
                                    inactive.style.animation = `ss-kenburns ${intervalMs}ms ease-in-out forwards`;
                                }

                                inactive.style.opacity = '0';
                                inactive.style.transition = `opacity ${crossfadeMs}ms ease-in-out`;
                                requestAnimationFrame(() => {
                                    inactive.style.opacity = '1';
                                });

                                fadeForeground(
                                    Math.round(safeCrossfadeMs * 0.45),
                                    Math.round(safeCrossfadeMs * 0.9)
                                );

                                setTimeout(() => {
                                    if (!isCurrent()) return;
                                    try {
                                        window.activeLayer = inactive;
                                        window.inactiveLayer = active;
                                        // Keep old active clean; KB must remain on active layer
                                        resetLayer(active);
                                        clearGuessScene(active);
                                        active.style.opacity = '0';
                                    } catch (_) {
                                        /* noop */
                                    }
                                    _state.isTransitioning = false;
                                }, safeCrossfadeMs + 50);
                            }

                            // Ensure visibility immediately after updating info to prevent flash
                            // of disabled elements (e.g., clearlogo showing briefly when disabled)
                            try {
                                api.ensureVisibility();
                            } catch (_) {
                                /* noop */
                            }

                            // Update globals (already done early, but keep for safety)
                            try {
                                window.__posterramaCurrentMedia = nextItem;
                                window.__posterramaCurrentMediaId =
                                    nextItem?.key ||
                                    nextItem?.id ||
                                    nextItem?.title ||
                                    nextItem?.posterUrl ||
                                    null;
                                window.__posterramaPaused = !!_state.paused;
                            } catch (_) {
                                /* noop */
                            }
                            // Note: triggerLiveBeat() removed here - now sent early (before image load)
                        } catch (_) {
                            /* noop */
                        }
                    };
                    loadBackground().then(async background => {
                        if (loadToken !== _state.loadToken) return;
                        if (!background) return skip();
                        nextUrl = background;
                        const game =
                            isGuessOn() &&
                            background === nextItem?.backgroundUrl &&
                            (await guessFor(
                                nextItem,
                                backgroundImage(background),
                                { ...opts, isTravel },
                                () => loadToken === _state.loadToken
                            ));
                        if (loadToken !== _state.loadToken) return;
                        // The small poster changes at the same moment, so it has to be there too.
                        // The first time it may follow later: there is nothing on screen yet.
                        const url =
                            window.appConfig?.showPoster !== false && nextItem?.posterUrl
                                ? smallPoster(nextItem.posterUrl)
                                : null;
                        if (url && (game || $('poster')?.style.backgroundImage)) {
                            const stop = new AbortController();
                            const timer = setTimeout(() => stop.abort(), 15000);
                            const loaded = await window.PosterramaCore.loadImage(url, stop.signal);
                            clearTimeout(timer);
                            if (loadToken !== _state.loadToken) return;
                            if (!loaded) return skip();
                            _state.loadedPoster = url;
                            _state.loadedPosterSize = [loaded.naturalWidth, loaded.naturalHeight];
                        }
                        if (designOf() && !game) {
                            const ready = loadDesigns().then(all =>
                                all?.prepare(designOf(), nextItem)
                            );
                            // Without its logo rather than late
                            await Promise.race([ready, new Promise(go => setTimeout(go, 4000))]);
                            if (loadToken !== _state.loadToken) return;
                        }
                        const { intervalMs } = getTimings();
                        const target = window.inactiveLayer || lb;
                        // A little longer than it stays, so it still moves while it goes
                        const startTravel =
                            isTravel &&
                            (await travel(
                                target,
                                backgroundImage(background),
                                Math.min(120, intervalMs / 1000 + 2)
                            ));
                        show(startTravel || undefined, game || null);
                    });
                } catch (_) {
                    /* noop */
                }
            },
            // Helper: in screensaver mode, re-assert visibility of poster/metadata/info container
            ensureVisibility() {
                try {
                    const isScreensaver =
                        !window.appConfig?.cinemaMode && !window.appConfig?.wallartMode?.enabled;
                    if (!isScreensaver) return;

                    const posterVisible = window.appConfig?.showPoster !== false;
                    const metaVisible = window.appConfig?.showMetadata !== false;
                    const clockVisible = window.appConfig?.clockWidget !== false;
                    const clearlogoVisible =
                        window.appConfig?.showClearlogo !== false &&
                        window.appConfig?.showClearLogo !== false; // Handle both spellings

                    const infoContainer = document.getElementById('info-container');
                    const posterWrapper = document.getElementById('poster-wrapper');
                    const textWrapper = document.getElementById('text-wrapper');
                    const clockContainer = document.getElementById('clock-widget-container');
                    const clearlogoEl = document.getElementById('clearlogo');

                    // Toggle poster and metadata wrappers
                    if (posterWrapper) posterWrapper.classList.toggle('is-hidden', !posterVisible);
                    if (textWrapper) textWrapper.classList.toggle('is-hidden', !metaVisible);

                    // Toggle clock widget
                    if (clockContainer) {
                        clockContainer.classList.toggle('is-hidden', !clockVisible);
                        if (clockVisible) {
                            clockContainer.style.display = 'flex';
                            // Update clock immediately when shown or settings changed
                            if (_clockUpdateFn) _clockUpdateFn();
                        } else {
                            clockContainer.style.display = 'none';
                        }
                    }

                    // Apply UI scaling via CSS custom properties
                    try {
                        const uiScaling = window.appConfig?.uiScaling || {};
                        // The poster and the texts take the same part of every screen, a TV of 960
                        // pixels wide or a monitor of 4K, and a larger part of an upright one.
                        // The global scale multiplies the one of each element.
                        const { innerWidth: w, innerHeight: h } = window;
                        const screenScale = Math.max(
                            0.62,
                            h > w
                                ? 1.6 * Math.min(w / 1080, h / 1920)
                                : 1.5 * Math.min(w / 1920, h / 1080)
                        );
                        const scaleOf = key =>
                            screenScale *
                            ((uiScaling[key] || 100) / 100) *
                            ((uiScaling.global || 100) / 100);
                        const contentScale = scaleOf('content');
                        const clearlogoScale = scaleOf('clearlogo');
                        const clockScale = scaleOf('clock');

                        const root = document.documentElement;
                        root.style.setProperty('--screen-scale', String(screenScale));

                        // Apply content scale via CSS variable (used by #info-container and #poster-wrapper)
                        root.style.setProperty('--content-scale', String(contentScale));

                        // Apply clearlogo scale via CSS variable (used by #clearlogo-container)
                        root.style.setProperty('--clearlogo-scale', String(clearlogoScale));

                        // Apply clock scale via CSS variable (used by #time-widget)
                        root.style.setProperty('--clock-scale', String(clockScale));
                    } catch (e) {
                        console.error('[Screensaver.ensureVisibility] UI scaling error:', e);
                    }

                    fitTitle();

                    // Toggle clearlogo - respect both setting and URL availability
                    if (clearlogoEl) {
                        clearlogoEl.style.opacity =
                            clearlogoVisible && clearlogoEl.classList.contains('loaded')
                                ? '1'
                                : '0';
                    }

                    // If any is visible, ensure the container is shown
                    if (posterVisible || metaVisible) {
                        if (infoContainer) {
                            infoContainer.classList.add('visible');
                            // Also guard against inline display:none from previous modes
                            if (infoContainer.style.display === 'none') {
                                infoContainer.style.display = 'flex';
                            }
                        }
                    } else if (infoContainer) {
                        // Hide the container when nothing should be shown
                        infoContainer.classList.remove('visible');
                    }
                } catch (e) {
                    console.error('[Screensaver.ensureVisibility] Error:', e);
                }
            },

            // Helper: detect if a Ken Burns animation is currently active on either layer
            isKenBurnsActive() {
                try {
                    // In admin live preview, pretend no Ken Burns is active
                    if (window.IS_PREVIEW) return false;
                    const la = document.getElementById('layer-a');
                    const lb = document.getElementById('layer-b');
                    if (!la || !lb) return false;
                    return (
                        (la.hasAttribute('data-ss-kenburns') &&
                            la.getAttribute('data-ss-kenburns') !== 'false') ||
                        (lb.hasAttribute('data-ss-kenburns') &&
                            lb.getAttribute('data-ss-kenburns') !== 'false')
                    );
                } catch (_) {
                    return false; // Return false if an error occurs
                }
            },

            // Helper: force-initialize background layers when returning to screensaver mode
            // NOTE: If Ken Burns is active, defer reinit to avoid visible transform snaps.
            reinitBackground() {
                try {
                    const isScreensaver =
                        !window.appConfig?.cinemaMode && !window.appConfig?.wallartMode?.enabled;
                    if (!isScreensaver) return;

                    // If Ken Burns is currently active on any layer, postpone reinit slightly.
                    if (api.isKenBurnsActive()) {
                        // Debounced retry to avoid stacking timers
                        if (window._reinitRetryTimer) {
                            clearTimeout(window._reinitRetryTimer);
                            window._reinitRetryTimer = null;
                        }
                        window._reinitRetryTimer = setTimeout(() => {
                            window._reinitRetryTimer = null;
                            try {
                                if (
                                    !api.isKenBurnsActive() &&
                                    !window.appConfig?.cinemaMode &&
                                    !window.appConfig?.wallartMode?.enabled
                                ) {
                                    api.reinitBackground();
                                }
                            } catch (_) {
                                /* noop: best-effort retry */
                            }
                        }, 650);
                        return; // Don't reset transforms mid-KB
                    }

                    const la = document.getElementById('layer-a');
                    const lb = document.getElementById('layer-b');
                    if (!la || !lb) return;

                    // Reset styles (safe now because no active Ken Burns)
                    [la, lb].forEach(el => {
                        el.style.animation = 'none';
                        el.classList.remove('is-travelling');
                        el.style.transition = 'none';
                        el.style.transform = 'none';
                    });

                    // Reset background layers to empty state
                    // showNextBackground() will handle setting the first image
                    la.style.backgroundImage = '';
                    lb.style.backgroundImage = '';

                    // Make sure the visible layer shows immediately
                    la.style.transition = 'none';
                    lb.style.transition = 'none';
                    la.style.opacity = '1';
                    lb.style.opacity = '0';

                    // Reset references to a known state
                    window.activeLayer = la;
                    window.inactiveLayer = lb;

                    // Don't update metadata here - showNextBackground() will handle it
                    // Just ensure _state.idx is valid
                    try {
                        const items = Array.isArray(window.mediaQueue) ? window.mediaQueue : [];
                        if (items.length > 0) {
                            // Use the ALREADY SEEDED random index from start(), don't override it!
                            // Only initialize to 0 if completely unset (edge case)
                            if (!Number.isFinite(_state.idx) || _state.idx < -1) {
                                _state.idx = 0;
                            }
                        }
                    } catch (_) {
                        /* noop: set initial index */
                    }
                } catch (_) {
                    /* noop: reinit is best-effort */
                }
            },
            // Live settings apply (from preview mode, WebSocket, etc.)
            applySettings(patch = {}) {
                try {
                    // Preview orientation (admin preview only)
                    if (patch.previewOrientation) {
                        const isPortrait = patch.previewOrientation === 'portrait';
                        document.body.classList.toggle('preview-portrait', isPortrait);
                        document.body.classList.toggle('preview-landscape', !isPortrait);
                    }

                    // Special handling for showClearLogo vs showClearlogo mismatch
                    if (
                        'showClearLogo' in patch &&
                        !('showClearlogo' in patch) &&
                        window.appConfig
                    ) {
                        window.appConfig.showClearlogo = patch.showClearLogo;
                    }

                    // window.appConfig is already updated by core.js: compare it with what this
                    // display last applied
                    const before = _state.appliedSettings;
                    const after = snapshotSettings(window.appConfig || patch);
                    _state.appliedSettings = after;
                    // Not started yet: start() will use the current config
                    if (!before) return;

                    const changed = key => before[key] !== after[key];
                    const needsRestart = RESTART_SETTINGS.some(changed);
                    const hasVisualChanges = VISUAL_SETTINGS.some(changed);

                    // Screensaver orientation (auto/portrait/landscape/flipped variants)
                    if (changed('orientation')) applyOrientation(after.orientation);

                    if (!needsRestart && !hasVisualChanges && !changed('design')) {
                        return;
                    }

                    // Always update visibility for visual elements (also refreshes the clock)
                    api.ensureVisibility();

                    // Poster and badge content is only filled in when a new item is shown
                    if (
                        changed('showPoster') ||
                        changed('showRottenTomatoes') ||
                        changed('rottenTomatoesMinimumScore')
                    ) {
                        const current = window.__posterramaCurrentMedia;
                        if (current && !_state.isTransitioning && !isGuessing()) {
                            updateInfo(current);
                            api.ensureVisibility();
                        }
                    }

                    const isOfDesign = ['design', 'showMetadata', 'clockWidget'].some(changed);
                    if (isOfDesign && _state.shownItem) updateDesign(_state.shownItem);

                    // At once, as somebody wants to see what it does; or the answer when it is off
                    if (changed('guessTheFilm')) {
                        const stays =
                            _state.paused || _state.isPinned || window.__posterramaPoweredOff;
                        if (!isGuessOn()) _guess?.answer();
                        else if (!isGuessing() && !stays) {
                            api.startCycler();
                            api.showNextBackground({ forceNext: true, guess: true });
                            return;
                        }
                    }

                    // Only restart cycler if timing/effect changed
                    if (needsRestart) {
                        api.startCycler();

                        // Make the new effect visible immediately (don’t wait for the next interval).
                        // Prefer not to advance to the next item; re-run a transition on the current.
                        const maxAttempts = 10;
                        let attempts = 0;
                        const tryApplyNow = () => {
                            attempts++;
                            try {
                                if (_state.isTransitioning) {
                                    if (attempts < maxAttempts) setTimeout(tryApplyNow, 120);
                                    return;
                                }
                                api.showNextBackground({ keepIndex: true });
                            } catch (_) {
                                /* noop */
                            }
                        };
                        setTimeout(tryApplyNow, 60);
                    }
                } catch (e) {
                    console.error('[Screensaver.applySettings] Error:', e);
                }
            },
            applyOrientation,
            // Replace the media list without changing what is on screen
            updateMediaQueue(items) {
                if (!Array.isArray(items) || items.length === 0) return;
                const old = Array.isArray(window.mediaQueue) ? window.mediaQueue : [];
                const inOrder =
                    _state.order && _state.order.length === old.length
                        ? _state.order.map(i => old[i])
                        : old;
                const merged = window.PosterramaCore.mergeMediaQueue(inOrder, _state.idx, items);
                window.mediaQueue = merged.items;
                _state.order = merged.items.map((_, i) => i);
                _state.idx = merged.index;
            },
        };

        // The only title in the library stays, instead of leaving and coming in again
        function isAlreadyShown(item) {
            return (
                !!item &&
                !window.PosterramaCore.isOwnPosterShown?.() &&
                JSON.stringify(item) === JSON.stringify(_state.shownItem)
            );
        }

        // A picture of the owner between the titles; what is behind it stays as it was
        async function showOwn(item, otherwise) {
            const token = ++_state.loadToken;
            const wanted = () => token === _state.loadToken;
            _state.loadingSince = Date.now();
            window.PosterramaCore.apart?.claim(item);
            const shown = await window.PosterramaCore.showOwnPoster(item, wanted);
            if (!wanted()) return;
            _state.loadingSince = 0;
            if (!shown) return otherwise?.();
            _guess?.stop();
            window.__posterramaCurrentMedia = item;
            window.__posterramaCurrentMediaId = item.id;
            window.__posterramaPaused = !!_state.paused;
            triggerLiveBeat();
        }

        function getIntervalMs() {
            return Math.max(
                5000,
                Math.floor((window.appConfig?.transitionIntervalSeconds || 10) * 1000)
            );
        }

        // Position (in _state.order) of the item every synced screen shows in a time slot. Each
        // round goes through the whole list, in an order that follows from the items themselves.
        function syncedPosition(slot) {
            const items = Array.isArray(window.mediaQueue) ? window.mediaQueue : [];
            const total = items.length;
            if (total === 0 || !_state.order || _state.order.length !== total) return -1;
            const round = Math.floor(slot / total);
            if (_state.syncRound !== round || _state.syncItems !== items) {
                _state.syncRound = round;
                _state.syncItems = items;
                _state.syncOrder = items
                    .map((item, i) => {
                        const key = String(item?.key || item?.id || item?.posterUrl || '');
                        return { i, key, rank: window.PosterramaCore.hashOf(`${round}:${key}`) };
                    })
                    .sort((a, b) => a.rank - b.rank || (a.key < b.key ? -1 : 1))
                    .map(entry => entry.i);
            }
            return _state.order.indexOf(_state.syncOrder[slot % total]);
        }

        window.__posterramaOnSyncTick = tick => api.onSyncTick(tick);

        // Apply orientation with auto detection and flipped support
        function applyOrientation(orientation) {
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
        }

        // Attach to window; only on the screensaver page we actually use it, on others wrappers will no-op
        window.PosterramaScreensaver = api;
        window.addEventListener('resize', () => _state.started && api.ensureVisibility());

        // Listen for settingsUpdated event from core.js (preview mode, WebSocket, BroadcastChannel, etc.)
        try {
            if (document.body && document.body.dataset.mode === 'screensaver') {
                window.addEventListener('settingsUpdated', event => {
                    try {
                        const settings = event.detail?.settings;
                        if (settings) {
                            api.applySettings(settings);
                        }
                    } catch (e) {
                        console.error('[Screensaver] Failed to handle settingsUpdated:', e);
                    }
                });
            }
        } catch (_) {
            /* noop */
        }

        try {
            const debugOn =
                (window.logger &&
                    typeof window.logger.isDebug === 'function' &&
                    window.logger.isDebug()) ||
                window.POSTERRAMA_DEBUG;
            if (document.body && document.body.dataset.mode === 'screensaver' && debugOn) {
                (window.logger && window.logger.debug ? window.logger.debug : console.log)(
                    '[Screensaver] module loaded'
                );
            }
        } catch (_) {
            /* ignore debug log */
        }
    } catch (e) {
        if (window && window.console) console.debug('[Screensaver] module init error');
    }
})();
