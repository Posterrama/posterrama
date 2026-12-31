'use strict';
/**
 * Cinema Display Mode
 * Author: Posterrama Team
 * Last Modified: 2025-12-01
 * License: GPL-3.0-or-later
 *
 * This module handles cinema-specific display functionality:
 * - Portrait/landscape orientation management
 * - Header/footer overlays with marquee and specs
 * - Ambilight effects
 * - Cinema-specific poster display and transitions
 */

(function () {
    // Reset pause state on page load (fresh start = not paused)
    // This ensures admin UI is updated correctly when display refreshes
    try {
        window.__posterramaPaused = false;
    } catch (_) {
        /* ignore */
    }

    // (debug logging available via window.logger)

    function isPreviewMode() {
        try {
            const params = new URLSearchParams(window.location.search || '');
            return (
                params.get('preview') === '1' ||
                (window.self !== window.top && !window.PosterramaTurn?.inside) ||
                window.Core?.isPreviewMode?.() ||
                window.PosterramaCore?.isPreviewMode?.()
            );
        } catch (_) {
            return false;
        }
    }

    const IS_PREVIEW_MODE = isPreviewMode();
    let cinemaModeInitialized = false;

    // Track effective background color for ton-sur-ton calculation
    let effectiveBgColor = '#000000';

    // Track if cinema mode has completed initialization (prevents duplicate poster displays)
    let cinemaInitialized = false;

    // ===== Cinema Mode Configuration =====
    const cinemaConfig = {
        orientation: 'auto', // auto, portrait, portrait-flipped
        rotationIntervalMinutes: 5, // 0 = disabled, supports decimals (0.5 = 30 seconds)
        header: {
            enabled: true,
            text: 'Now Playing',
            typography: {
                fontFamily: 'cinematic',
                fontSize: 100,
                color: '#ffffff',
                shadow: 'subtle',
                animation: 'none',
            },
        },
        footer: {
            enabled: true,
            type: 'metadata', // marquee, metadata, tagline
            marqueeText: 'Feature Presentation',
            typography: {
                fontFamily: 'system',
                fontSize: 100,
                color: '#cccccc',
                shadow: 'none',
            },
        },
        ambilight: {
            enabled: true,
            strength: 60, // 0-100
        },
        // === Poster presentation ===
        poster: {
            style: 'floating', // fullBleed, framed, floating, perspective
            transitionDuration: 1.5, // seconds
            frameColor: '#333333',
            frameColorMode: 'custom', // custom, tonSurTonLight, tonSurTonDark
            frameWidth: 8, // pixels
            cinematicTransitions: {
                enabledTransitions: [
                    'fade',
                    'slideUp',
                    'cinematic',
                    'lightFlare',
                    'shatter',
                    'unfold',
                    'swing',
                    'ripple',
                    'curtainReveal',
                    'filmGate',
                    'projectorFlicker',
                    'parallaxFloat',
                    'dollyIn',
                    'splitFlap',
                    'lensIris',
                ],
                selectionMode: 'random', // random, sequential, smart, single
                singleTransition: 'fade',
            },
        },
        // === NEW: Background settings ===
        background: {
            mode: 'solid', // solid, blurred, gradient, ambient
            solidColor: '#000000',
            blurAmount: 20, // pixels
            vignette: 'subtle', // none, subtle, dramatic
        },
        // === NEW: Metadata display ===
        metadata: {
            layout: 'comfortable', // compact, comfortable, spacious
            showYear: true,
            showRuntime: true,
            showRating: true,
            showCertification: false,
            showGenre: false,
            showDirector: false,
            showStudioLogo: false,
            showCast: false,
            showPlot: false,
            specs: {
                showResolution: true,
                showAudio: true,
                showHDR: true,
                showAspectRatio: false,
                style: 'badges', // subtle, badges, icons
                iconSet: 'tabler', // tabler, mediaflags
            },
        },
        // === NEW: Promotional features ===
        promotional: {
            showRating: false,
            showAwardsBadge: false,
            trailer: {
                enabled: false,
                muted: true,
                loop: true,
            },
            qrCode: {
                enabled: false,
                url: '',
                position: 'smart',
                size: 100,
            },
        },
        // === NEW: Global effects ===
        globalEffects: {
            colorFilter: 'none', // none, sepia, cool, warm, tint
            tintColor: '#ff6b00', // Custom tint color when colorFilter='tint'
            contrast: 100, // 50-150
            brightness: 100, // 50-150
            hideAllUI: false, // only the poster, without text and badges
        },
        // === More to see of a film than its poster, see scenes.js ===
        scenes: {
            teaser: 'never', // never, turns, always
            cast: false,
            anniversary: false,
        },
    };

    // ===== State =====
    let currentMedia = null; // Track current media for live updates
    let isPinned = false; // Track if current poster is pinned
    let pinnedMediaId = null; // Store pinned media ID
    let pinnedByConfig = false; // True when pinned via settings override (not user controls)
    let rotationTimer = null; // Timer for automatic poster rotation
    let mediaQueue = []; // Queue of media items for rotation
    let nowPlayingTimer = null; // Timer for Now Playing session polling
    let lastSessionId = null; // Track last active session to detect changes
    let nowPlayingActive = false; // Track if currently showing Now Playing poster
    let sequentialTransitionIndex = 0; // Index for sequential transition mode
    let isUpdateInProgress = false; // Lock to prevent concurrent updates
    let pendingUpdate = null; // Store pending update if one is in progress
    const NOTHING = {}; // As an update: take away what is on screen
    let lastUpdateTime = 0; // Track last update timestamp for debugging
    let updateCounter = 0; // Counter for tracking update sequence

    // ===== DOM Element References =====
    let headerEl = null;
    let shownHeaderText = ''; // What the header says, also while it is still being typed
    let headerFitText = '';
    let footerEl = null;
    let ambilightEl = null;
    let vignetteEl = null;

    let footerGrowth = 1; // Higher than 1 when the text needs more room than the usual bar

    // Dynamically size poster area with perfectly symmetric top/bottom bars
    function updatePosterLayout() {
        try {
            const vw = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0);
            const vh = Math.max(
                document.documentElement.clientHeight || 0,
                window.innerHeight || 0
            );
            // On a screen that is wider than 2:3 there are no natural bars above and below the
            // poster: make room for the header and footer
            const minBar = Math.round(Math.min(vw, vh) * 0.11);
            const minTop = headerShown() ? minBar : 0;
            const minBottom = footerShown() ? Math.round(minBar * footerGrowth) : 0;
            // Poster native aspect ratio is 2:3 (width:height)
            const posterHeightByWidth = Math.round(vw * 1.5);
            const posterHeight = Math.min(vh - minTop - minBottom, posterHeightByWidth);
            const posterWidth = Math.round(posterHeight / 1.5); // width = height / 1.5
            const free = vh - posterHeight;
            const top = Math.min(Math.max(Math.round(free / 2), minTop), free - minBottom);
            document.documentElement.style.setProperty('--poster-top', top + 'px');
            document.documentElement.style.setProperty('--poster-bottom', free - top + 'px');
            document.documentElement.style.setProperty('--poster-width', posterWidth + 'px');
            document.documentElement.style.setProperty('--poster-height', posterHeight + 'px');
        } catch (e) {
            if (window.logger && window.logger.warn) {
                window.logger.warn('[Cinema Display] updatePosterLayout error', {
                    message: e?.message,
                });
            }
        }
    }

    // Measured text that is still in other letters is measured again in its own. Only then: it takes a
    // TV a tenth of a second, in which the new poster is already moving.
    function whenLettersCome(fit) {
        if (document.fonts?.status === 'loading') document.fonts.ready.then(fit);
    }

    // Shrink the header text only as far as needed to keep it on one line inside the header bar.
    // Measured on a hidden copy, because the header itself can be in the middle of an animation.
    function fitHeader(text) {
        if (!headerEl) return;
        if (text !== undefined) headerFitText = text;
        const probe = document.createElement('div');
        probe.className = headerEl.className.replace(/\b(entrance|anim|text-effect)-\S+/g, '');
        probe.style.cssText = headerEl.style.cssText;
        probe.style.setProperty('--header-fit', '1');
        probe.style.setProperty('visibility', 'hidden', 'important');
        probe.innerHTML =
            '<span class="cinema-header-text"></span><i style="position:absolute;height:var(--header-room)"></i>';
        probe.firstChild.textContent = headerFitText;
        document.body.appendChild(probe);
        const width = probe.firstChild.offsetWidth;
        const fontSize = parseFloat(window.getComputedStyle(probe).fontSize) || 0;
        const room = probe.lastChild.offsetHeight;
        probe.remove();
        // A frame or underline needs more height than the text alone
        // and letters that touch the edge of the screen look like a mistake
        const lines = /decoration-/.test(headerEl.className) ? 1.65 : 1.45;
        const fit = Math.min(
            1,
            width > 0 ? (window.innerWidth * 0.94) / width : 1,
            fontSize > 0 && room > 0 ? room / (fontSize * lines) : 1
        );
        headerEl.style.setProperty('--header-fit', fit.toFixed(3));
    }

    // Size the footer text for reading at a distance, and shrink it only as far as needed to keep
    // long titles, genres and names inside the footer
    function fitFooter() {
        if (!footerEl || !footerEl.querySelector) return;
        const content = Array.from(
            footerEl.querySelectorAll(
                '.cinema-footer-movie-info, .cinema-footer-specs, .cinema-footer-tagline'
            )
        );
        if (content.length === 0) return;

        const target = Math.min(window.innerWidth, window.innerHeight) * 0.033;
        const fits = () => {
            const area = footerEl.getBoundingClientRect();
            const margin = area.height * 0.06;
            const rects = content.map(el => el.getBoundingClientRect());
            return (
                Math.min(...rects.map(r => r.top)) >= area.top + margin &&
                Math.max(...rects.map(r => r.bottom)) <= area.bottom - margin &&
                Math.min(...rects.map(r => r.left)) >= area.left &&
                Math.max(...rects.map(r => r.right)) <= area.right &&
                content.every(el => el.scrollWidth <= el.clientWidth + 1)
            );
        };
        // Every try makes the browser lay out the page, which a TV needs milliseconds for: look for
        // the largest size that fits by halving, not one by one
        const shrink = smallest => {
            const sizes = [];
            for (let unit = target; unit >= target * smallest; unit *= 0.94) sizes.push(unit);
            const use = index =>
                footerEl.style.setProperty('--footer-unit', `${sizes[index].toFixed(2)}px`);
            const isFine = index => {
                use(index);
                return fits();
            };
            let fine = sizes.length - 1;
            if (!isFine(fine)) return false;
            if (isFine(0)) return true;
            for (let tooLarge = 0; fine - tooLarge > 1;) {
                const half = (fine + tooLarge) >> 1;
                if (isFine(half)) fine = half;
                else tooLarge = half;
            }
            use(fine);
            return true;
        };
        const growTo = growth => {
            if (growth === footerGrowth) return;
            footerGrowth = growth;
            updatePosterLayout();
        };
        const plot = footerEl.querySelector('.cinema-movie-plot');
        const clampPlot = lines => {
            if (plot) plot.style.cssText = lines ? `--plot-lines:${lines}` : '';
            if (plot) plot.classList.toggle('clamped', lines > 0);
        };

        const makeFit = () => {
            clampPlot(0);
            growTo(1);
            // What reads well from across a room, also when the text was set to be larger
            const chosen = parseFloat(footerEl.style.getPropertyValue('--footer-font-size'));
            const readable = Math.min(0.6, 0.9 / (chosen || 1));
            if (shrink(readable)) return;
            // Too much text for the bar. The poster gives some room, so that the text stays
            // readable; after that the plot gets shorter.
            for (const [smallest, ...plots] of [
                [readable, 0, 2, 1],
                [readable * 0.8, 1],
                [readable * 0.6, 1],
            ]) {
                for (const lines of plot ? plots : [0]) {
                    clampPlot(lines);
                    growTo(2);
                    if (!shrink(smallest)) continue;
                    for (const growth of [1.25, 1.5, 1.75, 2]) {
                        growTo(growth);
                        if (shrink(smallest)) return;
                    }
                }
            }
            shrink(0.2);
        };
        const before = footerGrowth;
        makeFit();
        if (footerGrowth !== before) fitHeader(); // Its bar has another height
    }

    // Material icons are only shown once their font works
    function loadMaterialIcons() {
        const root = document.documentElement;
        if (!document.fonts || root.classList.contains('has-material-icons')) return;
        document.fonts
            .load('24px "Material Symbols Rounded"')
            .then(faces => {
                if (faces.length === 0) return; // The stylesheet is not there yet
                root.classList.add('has-material-icons');
                fitFooter();
            })
            .catch(() => {
                /* keep the own icons */
            });
    }

    // Web fonts can arrive long after the text was measured
    if (document.fonts && document.fonts.addEventListener) {
        document.fonts.addEventListener('loadingdone', () => {
            fitHeader();
            fitFooter();
        });
        document.getElementById('material-icons')?.addEventListener('load', () => {
            if (document.querySelector('.cinema-footer .material-symbols-rounded'))
                loadMaterialIcons();
        });
    }

    // "Poster only" leaves the space of the header and footer to the poster
    function posterOnly() {
        return cinemaConfig.globalEffects?.hideAllUI === true;
    }
    function headerShown() {
        return !!cinemaConfig.header?.enabled && !posterOnly();
    }
    function footerShown() {
        return !!cinemaConfig.footer?.enabled && !posterOnly();
    }

    // ===== Utility Functions =====
    function log(message, data) {
        if (window.logger && window.logger.info) {
            window.logger.info(`[Cinema Display] ${message}`, data);
        }
    }

    function debug(message, data) {
        if (window.logger && window.logger.debug) {
            window.logger.debug(`[Cinema Display] ${message}`, data);
        }
    }

    function warn(message, data) {
        if (window.logger && window.logger.warn) {
            window.logger.warn(`[Cinema Display] ${message}`, data);
        } else if (window.logger && window.logger.info) {
            window.logger.info(`[Cinema Display] WARN: ${message}`, data);
        }
    }

    function escapeHtml(value) {
        const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
        return String(value ?? '').replace(/[&<>"']/g, c => entities[c]);
    }

    // Quote a URL for use in a CSS url() value
    function cssUrl(url) {
        return `url("${String(url).replace(/["\\\n\r]/g, c => encodeURIComponent(c))}")`;
    }

    function prefersReducedMotion() {
        try {
            return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch (_) {
            return false;
        }
    }

    function restartCssClassAnimation(el, className) {
        if (!el || !className) return;
        if (!el.classList.contains(className)) return;
        el.classList.remove(className);
        // Force reflow to restart the CSS animation
        void el.offsetWidth;
        el.classList.add(className);
    }

    // Debug overlay removed for production

    function error(message, data) {
        if (window.logger && window.logger.error) {
            window.logger.error(`[Cinema] ${message}`, data);
        }
    }

    // ===== Cinema Orientation Management =====
    function applyCinemaOrientation(orientation) {
        const body = document.body;

        // Remove existing orientation classes
        body.classList.remove(
            'cinema-auto',
            'cinema-portrait',
            'cinema-landscape',
            'cinema-portrait-flipped',
            'cinema-landscape-flipped'
        );

        // Handle auto orientation: use sensor if available, otherwise aspect ratio
        let resolvedOrientation = orientation;
        if (orientation === 'auto') {
            // Try screen orientation API first
            if (window.screen?.orientation?.type) {
                const type = window.screen.orientation.type;
                if (type.includes('portrait')) {
                    resolvedOrientation = 'portrait';
                } else {
                    resolvedOrientation = 'landscape';
                }
            } else {
                // Fallback: use aspect ratio (width > height = landscape)
                resolvedOrientation =
                    window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
            }
            log(`Auto-detected orientation: ${resolvedOrientation}`);
        }

        // Add new orientation class
        body.classList.add(`cinema-${resolvedOrientation}`);

        log(`Applied cinema orientation: ${orientation} (resolved: ${resolvedOrientation})`);
    }

    // For a title of Radarr or Sonarr: "Coming soon" and the date
    function comingSoonText(media) {
        return window.PosterramaCore?.comingSoonText?.(media) || '';
    }

    const twoDigits = number => String(number).padStart(2, '0');
    /** Month and day, such as "12-31", as in a release date */
    function dayOfToday(now = new Date()) {
        return `${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())}`;
    }

    /** How many years ago this came out, when that was on this very day. Otherwise 0. */
    function yearsToday(media) {
        const [, year, day] = /^(\d{4})-(\d\d-\d\d)/.exec(media?.releaseDate || '') || [];
        // The first of January is what the media servers say when they only know the year
        if (!day || day === '01-01' || day !== dayOfToday()) return 0;
        return Math.max(0, new Date().getFullYear() - Number(year));
    }

    // ===== Context-Aware Header Text Selection =====
    /**
     * Determines the appropriate header text based on current context.
     * Priority order is configurable via ctx.priorityOrder array.
     * Default priority (highest to lowest):
     * 1. Now Playing (if currently playing media)
     * 2. 4K Ultra HD (if media is 4K)
     * 3. Highly Rated (if RT score is 90% or more)
     * 4. Coming Soon (if unreleased)
     * 5. New Arrival (if added < 14 days ago)
     * 6. Late Night (23:00-06:00)
     * 7. Weekend (Saturday/Sunday daytime)
     * 8. Default
     */
    function getContextAwareHeaderText() {
        const ctx = cinemaConfig.header?.contextHeaders;

        const coming = comingSoonText(currentMedia);
        // The owner can have own words for it
        const words = (ctx?.enabled && ctx.comingSoon) || 'Coming soon';
        if (coming) return coming.replace('Coming soon', () => words);

        const years =
            !nowPlayingActive && cinemaConfig.scenes?.anniversary && yearsToday(currentMedia);
        if (years) return `${years} ${years === 1 ? 'year' : 'years'} ago today`;

        // If context headers not enabled, use static header text
        if (!ctx?.enabled) {
            // Emptied on purpose: no text
            return cinemaConfig.header?.text ?? 'Now Playing';
        }

        const defaultText = ctx.default ?? cinemaConfig.header?.text ?? 'Now Playing';
        const media = currentMedia;
        const now = new Date();
        const hour = now.getHours();
        const dayOfWeek = now.getDay(); // 0 = Sunday, 6 = Saturday

        // Debug info (kept behind logger.debug)
        debug('Context header detection', {
            now: now.toISOString(),
            hour,
            dayOfWeek,
            nowPlayingActive,
            priorityOrder: ctx.priorityOrder || 'default',
            contextConfig: ctx,
            mediaPresent: !!media,
        });

        // Helper to get context text or inherit from default
        const getText = key => {
            const val = ctx[key];
            return val === null || val === undefined ? null : val;
        };

        // Context detection functions
        const contextDetectors = {
            nowPlaying: () => {
                if (nowPlayingActive && getText('nowPlaying')) {
                    log('Context header: Now Playing');
                    return getText('nowPlaying');
                }
                return null;
            },
            ultra4k: () => {
                if (media && getText('ultra4k')) {
                    const resolution =
                        media.videoResolution ||
                        media.resolution ||
                        media.qualityLabel ||
                        media.quality ||
                        '';
                    const is4K =
                        resolution === '4k' ||
                        resolution === '4K' ||
                        resolution === '2160' ||
                        resolution === '2160p' ||
                        (media.width && media.width >= 3840) ||
                        media.Media?.[0]?.videoResolution === '4k';
                    if (is4K) {
                        log('Context header: 4K Ultra HD');
                        return getText('ultra4k');
                    }
                }
                return null;
            },
            certifiedFresh: () => {
                if (media && getText('certifiedFresh')) {
                    const rtScore = getRtScore(media);
                    if (rtScore >= 90) {
                        log('Context header: Highly Rated', { rtScore });
                        // The text of older versions, which only Rotten Tomatoes can say
                        const text = getText('certifiedFresh');
                        return text === 'Certified Fresh' ? 'Highly Rated' : text;
                    }
                }
                return null;
            },
            comingSoon: () => {
                if (media && getText('comingSoon')) {
                    const releaseDate = media.releaseDate || media.originallyAvailableAt;
                    if (releaseDate) {
                        const release = new Date(releaseDate);
                        if (release > now) {
                            log('Context header: Coming Soon', { releaseDate });
                            return getText('comingSoon');
                        }
                    }
                }
                return null;
            },
            newArrival: () => {
                if (media && getText('newArrival')) {
                    const addedAt = media.addedAt || media.addedAtMs || media.dateAdded;
                    if (addedAt) {
                        // Handle both timestamps (ms) and ISO strings
                        const added =
                            typeof addedAt === 'number' ? new Date(addedAt) : new Date(addedAt);
                        const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
                        if (added > fourteenDaysAgo) {
                            log('Context header: New Arrival', { addedAt });
                            return getText('newArrival');
                        }
                    }
                }
                return null;
            },
            lateNight: () => {
                if (getText('lateNight') && (hour >= 23 || hour < 6)) {
                    log('Context header: Late Night', { hour });
                    return getText('lateNight');
                }
                return null;
            },
            weekend: () => {
                if (
                    getText('weekend') &&
                    (dayOfWeek === 0 || dayOfWeek === 6) &&
                    hour >= 6 &&
                    hour < 23
                ) {
                    log('Context header: Weekend', { dayOfWeek });
                    return getText('weekend');
                }
                return null;
            },
        };

        // Default priority order
        const defaultPriorityOrder = [
            'nowPlaying',
            'ultra4k',
            'certifiedFresh',
            'comingSoon',
            'newArrival',
            'lateNight',
            'weekend',
        ];

        // Use configured priority order or fallback to default
        const priorityOrder =
            Array.isArray(ctx.priorityOrder) &&
            ctx.priorityOrder.length === defaultPriorityOrder.length
                ? ctx.priorityOrder
                : defaultPriorityOrder;

        // Check contexts in priority order
        for (const key of priorityOrder) {
            const detector = contextDetectors[key];
            if (detector) {
                const result = detector();
                if (result) return result;
            }
        }

        // Fallback to default
        log('Context header: Default');
        return defaultText;
    }

    // ===== Cinema Header =====
    function createHeader(options = {}) {
        const { restartEntranceAnimation = false } = options;
        if (!headerShown()) {
            if (headerEl) {
                headerEl.remove();
                headerEl = null;
            }
            document.body.classList.remove('cinema-header-active');
            return;
        }

        const typo = cinemaConfig.header.typography || {};

        // Create or update header element
        if (!headerEl) {
            headerEl = document.createElement('div');
            headerEl.className = 'cinema-header';
            // Hide initially to prevent flash of unstyled content
            headerEl.style.visibility = 'hidden';
            document.body.appendChild(headerEl);
        }

        // Apply header typography classes
        const fontClass = `font-${typo.fontFamily || 'cinematic'}`;
        const shadowClass = `shadow-${typo.shadow || 'subtle'}`;
        // Animation effects that need anim- prefix (pulse, marquee are in textEffect now)
        const animationEffects = ['pulse', 'marquee'];
        const isAnimationEffect = animationEffects.includes(typo.textEffect);
        const animClass = isAnimationEffect ? `anim-${typo.textEffect}` : '';

        // Text Reveal entrance animations don't work with decorations
        const textRevealEntrances = ['typewriter', 'fade-words', 'letter-spread'];
        const isTextRevealEntrance = textRevealEntrances.includes(typo.entranceAnimation);

        // Decoration only applies when no animation effect and no text reveal entrance is selected
        const decorationClass =
            !isAnimationEffect &&
            !isTextRevealEntrance &&
            typo.decoration &&
            typo.decoration !== 'none'
                ? `decoration-${typo.decoration}`
                : '';
        // Text effect class (gradient, metallic, outline, neon, etc.) - Issue #126
        // Skip anim- prefix effects as they use different class naming
        const textEffectClass =
            typo.textEffect && typo.textEffect !== 'none' && !isAnimationEffect
                ? `text-effect-${typo.textEffect}`
                : '';
        // Entrance animation class (typewriter, slide-in, zoom, etc.) - Issue #126
        const entranceClass =
            typo.entranceAnimation && typo.entranceAnimation !== 'none'
                ? `entrance-${typo.entranceAnimation}`
                : '';
        headerEl.className =
            `cinema-header ${fontClass} ${shadowClass} ${animClass} ${decorationClass} ${textEffectClass} ${entranceClass}`
                .trim()
                .replace(/\s+/g, ' ');

        if (restartEntranceAnimation && entranceClass) {
            restartCssClassAnimation(headerEl, entranceClass);
        }

        // Apply inline styles for size and color
        headerEl.style.setProperty('--header-font-size', `${(typo.fontSize || 100) / 100}`);

        // Calculate color: use ton-sur-ton if enabled, otherwise use configured color
        let headerColor = typo.color || '#ffffff';
        if (typo.tonSurTon && effectiveBgColor) {
            const intensity = typo.tonSurTonIntensity || 45;
            headerColor = calculateTonSurTon(effectiveBgColor, intensity);
        }
        headerEl.style.setProperty('--header-color', headerColor);
        headerEl.style.color = headerColor; // Direct color application for reliability
        headerEl.style.backgroundColor = ''; // Reset any previous background

        // Set header text - use context-aware text if enabled
        const headerText = getContextAwareHeaderText();
        shownHeaderText = headerText;

        // The text gets its own element, so that text effects cover the text and not the whole bar
        const inner = document.createElement('span');
        inner.className = `cinema-header-text ${textEffectClass}`.trim();
        headerEl.innerHTML = '';
        headerEl.appendChild(inner);

        // For typewriter entrance animation - type character by character
        if (typo.entranceAnimation === 'typewriter') {
            inner.classList.add('typewriter-inner');

            const chars = headerText.split('');
            let currentIndex = 0;
            const msPerChar = 70; // Speed per character

            // Type one character at a time
            const typeInterval = setInterval(() => {
                if (currentIndex < chars.length) {
                    inner.textContent += chars[currentIndex];
                    currentIndex++;
                } else {
                    clearInterval(typeInterval);
                    // Hide cursor after typing is done
                    setTimeout(() => {
                        inner.classList.add('typing-done');
                    }, 200);
                }
            }, msPerChar);
        }
        // For fade-words entrance animation, wrap each word in a span with staggered delay
        else if (typo.entranceAnimation === 'fade-words') {
            const words = headerText.split(' ').filter(w => w.length > 0);
            // Words are positioned separately: each one needs the text effect itself
            const wordClass = `word cinema-header-text ${textEffectClass}`.trim();
            inner.className = 'cinema-header-text';
            inner.innerHTML = words
                .map(
                    (word, i) =>
                        `<span class="${wordClass}" style="display: inline-block; opacity: 0; animation: fadeInWord 0.5s ease forwards; animation-delay: ${0.2 + i * 0.15}s">${escapeHtml(word)}</span>`
                )
                .join(' ');
        } else {
            inner.textContent = headerText;
        }

        // Show header now that styling is complete (was hidden to prevent FOUC)
        headerEl.style.visibility = 'visible';

        // Add body class to adjust info-container padding
        document.body.classList.add('cinema-header-active');

        // Update poster layout after header changes
        updatePosterLayout();
        fitHeader(headerText);
        // Measure again once the web font has replaced the fallback font
        whenLettersCome(() => fitHeader(headerText));

        log('Cinema header created/updated', {
            text: headerText,
            contextEnabled: cinemaConfig.header?.contextHeaders?.enabled,
            typography: typo,
        });
    }

    // Some texts depend on the time, such as late at night or how long a film still takes to come,
    // and the same film can stay for hours
    setInterval(() => {
        if (headerEl && headerShown() && getContextAwareHeaderText() !== shownHeaderText)
            createHeader({ restartEntranceAnimation: true });
    }, 60000);

    // ===== Cinema Footer =====
    // The first actors. Sources give names, or objects with a name.
    function castNames(media) {
        return (Array.isArray(media.cast) ? media.cast : [])
            .map(person => (typeof person === 'string' ? person : person?.name))
            .filter(Boolean)
            .slice(0, 3);
    }

    // Rotten Tomatoes percentage (0-100), or null. The audience rating of a media server is
    // something else, and goes from 0 to 10.
    function getRtScore(media) {
        const { score, rating } = media.rottenTomatoes || {};
        const value = media.rottenTomatoesScore ?? score ?? rating ?? media.rtScore;
        return Math.round(parseFloat(value)) || null;
    }

    // The first two sentences of the plot
    function shortPlot(media) {
        const text = String(media.overview || media.summary || '').trim();
        const sentences = text.match(/[^.!?]+[.!?]+(?=\s|$)/g);
        return sentences ? sentences.slice(0, 2).join('').trim() : text;
    }

    function createFooter(currentMedia) {
        if (!footerShown()) {
            if (footerEl) {
                footerEl.remove();
                footerEl = null;
            }
            document.body.classList.remove('cinema-footer-active');
            updatePosterLayout();
            return;
        }

        const typo = cinemaConfig.footer.typography || {};

        // Add body class to adjust spacing
        document.body.classList.add('cinema-footer-active');
        // Update poster layout after footer changes
        updatePosterLayout();

        // Create or update footer element
        if (!footerEl) {
            footerEl = document.createElement('div');
            footerEl.className = 'cinema-footer';
            document.body.appendChild(footerEl);
        }

        // Apply footer typography
        const fontClass = `font-${typo.fontFamily || 'system'}`;
        const shadowClass = `shadow-${typo.shadow || 'none'}`;
        const layout = cinemaConfig.metadata?.layout || 'comfortable';
        footerEl.className = `cinema-footer ${fontClass} ${shadowClass} layout-${layout}`;
        footerEl.style.setProperty('--footer-font-size', `${(typo.fontSize || 100) / 100}`);

        // Calculate color: use ton-sur-ton if enabled, otherwise use configured color
        let footerColor = typo.color || '#cccccc';
        if (typo.tonSurTon && effectiveBgColor) {
            const intensity = typo.tonSurTonIntensity || 45;
            footerColor = calculateTonSurTon(effectiveBgColor, intensity);
        }
        footerEl.style.setProperty('--footer-color', footerColor);
        footerEl.style.color = footerColor; // Direct color application for reliability

        // Clear existing content
        footerEl.innerHTML = '';

        // Helper to calculate marquee duration and start animation.
        // Requirement: appears at 5% from the right edge, disappears at 5% from the left edge.
        // Target speed: ~60 pixels/sec for consistent reading speed.
        const startMarquee = (textEl, containerEl = null) => {
            requestAnimationFrame(() => {
                const container = containerEl || textEl.parentElement;
                if (!container) return;

                const textWidth = textEl.scrollWidth;
                const containerWidth = container.clientWidth;

                // Start: left edge at 95% of container width (5% inset from right)
                const startX = containerWidth * 0.95;
                // End: right edge at 5% of container width (5% inset from left)
                const endX = containerWidth * 0.05 - textWidth;

                textEl.style.setProperty('--marquee-start-x', `${startX}px`);
                textEl.style.setProperty('--marquee-end-x', `${endX}px`);

                const totalDistance = Math.abs(startX - endX);
                const duration = Math.max(10, Math.min(40, totalDistance / 60));
                textEl.style.animationDuration = `${duration}s`;

                // Reset animation to start fresh
                textEl.classList.remove('running');
                void textEl.offsetWidth;
                textEl.classList.add('running');
            });
        };

        // The header says it, unless there is none
        const coming = headerShown() ? '' : comingSoonText(currentMedia);

        if (cinemaConfig.footer.type === 'marquee') {
            // Marquee footer
            const marqueeDiv = document.createElement('div');
            marqueeDiv.className = 'cinema-footer-marquee';

            const marqueeText = document.createElement('div');
            marqueeText.className = 'cinema-footer-marquee-content';
            marqueeText.textContent =
                coming || (cinemaConfig.footer.marqueeText ?? 'Feature Presentation');

            marqueeDiv.appendChild(marqueeText);
            footerEl.appendChild(marqueeDiv);

            // Calculate duration and start animation
            startMarquee(marqueeText, marqueeDiv);

            log('Cinema footer marquee created', {
                text: cinemaConfig.footer.marqueeText,
                typography: typo,
            });
        } else if (cinemaConfig.footer.type === 'metadata' && currentMedia) {
            // Metadata footer - show Movie Info + Technical Specs
            const meta = cinemaConfig.metadata || {};
            const specs = meta.specs || {};

            // ===== Movie Info Section =====
            const movieInfoDiv = document.createElement('div');
            movieInfoDiv.className = `cinema-footer-movie-info layout-${layout}`;
            let hasMovieInfo = false;

            // Movie details row (year, runtime, rating, certification)
            const detailsRow = document.createElement('div');
            detailsRow.className = 'cinema-movie-details';

            if (coming) {
                const comingEl = document.createElement('span');
                comingEl.className = 'cinema-detail-item coming-soon';
                comingEl.textContent = coming;
                detailsRow.appendChild(comingEl);
            }

            // Year
            if (!coming && meta.showYear !== false && currentMedia.year) {
                const yearEl = document.createElement('span');
                yearEl.className = 'cinema-detail-item year';
                yearEl.textContent = currentMedia.year;
                detailsRow.appendChild(yearEl);
            }

            // Runtime
            if (meta.showRuntime !== false && currentMedia.runtime) {
                const runtimeEl = document.createElement('span');
                runtimeEl.className = 'cinema-detail-item runtime';
                // Format runtime (minutes to hours:minutes)
                const mins = parseInt(currentMedia.runtime, 10);
                const formatted =
                    mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
                runtimeEl.textContent = formatted;
                detailsRow.appendChild(runtimeEl);
            }

            // Rating (IMDB/user rating, not RT promotional badge)
            const rating = window.PosterramaCore.formatRating(currentMedia.rating);
            if (meta.showRating !== false && rating) {
                const ratingEl = document.createElement('span');
                ratingEl.className = 'cinema-detail-item rating';
                ratingEl.innerHTML = `<i>★</i> ${rating}`;
                detailsRow.appendChild(ratingEl);
            }

            // Certification (content rating like PG-13)
            if (meta.showCertification && currentMedia.contentRating) {
                const certEl = document.createElement('span');
                certEl.className = 'cinema-detail-item certification';
                certEl.textContent = currentMedia.contentRating;
                detailsRow.appendChild(certEl);
            }

            if (detailsRow.children.length > 0) {
                movieInfoDiv.appendChild(detailsRow);
                hasMovieInfo = true;
            }

            // Genre
            if (meta.showGenre && currentMedia.genres && currentMedia.genres.length > 0) {
                const genreEl = document.createElement('div');
                genreEl.className = 'cinema-movie-genres';
                const genreText = Array.isArray(currentMedia.genres)
                    ? currentMedia.genres.slice(0, 3).join(' • ')
                    : currentMedia.genres;
                genreEl.textContent = genreText;
                movieInfoDiv.appendChild(genreEl);
                hasMovieInfo = true;
            }

            // Director
            if (meta.showDirector && currentMedia.director) {
                const dirEl = document.createElement('div');
                dirEl.className = 'cinema-movie-director';
                const dirName =
                    typeof currentMedia.director === 'object'
                        ? currentMedia.director.name
                        : currentMedia.director;
                dirEl.innerHTML = `<span class="label">Director:</span> ${escapeHtml(dirName)}`;
                movieInfoDiv.appendChild(dirEl);
                hasMovieInfo = true;
            }

            // Studio
            if (meta.showStudioLogo && currentMedia.studio) {
                const studioEl = document.createElement('div');
                studioEl.className = 'cinema-movie-studio';
                studioEl.innerHTML = `<span class="label">Studio:</span> ${escapeHtml(currentMedia.studio)}`;
                movieInfoDiv.appendChild(studioEl);
                hasMovieInfo = true;
            }

            // Cast
            const cast = meta.showCast ? castNames(currentMedia) : [];
            if (cast.length > 0) {
                const castEl = document.createElement('div');
                castEl.className = 'cinema-movie-cast';
                castEl.innerHTML = `<span class="label">Cast:</span> ${escapeHtml(cast.join(', '))}`;
                movieInfoDiv.appendChild(castEl);
                hasMovieInfo = true;
            }

            // Plot
            const plot = meta.showPlot ? shortPlot(currentMedia) : '';
            if (plot) {
                const plotEl = document.createElement('div');
                plotEl.className = 'cinema-movie-plot';
                plotEl.textContent = plot;
                movieInfoDiv.appendChild(plotEl);
                hasMovieInfo = true;
            }

            // ===== Technical Specs Section =====
            const specsDiv = document.createElement('div');
            specsDiv.className = `cinema-footer-specs ${specs.style || 'icons-text'} icon-${specs.iconSet || 'tabler'} layout-${layout}`;

            const specsStyle = specs.style || 'icons-text';
            const iconSet = specs.iconSet || 'tabler';
            const isIconsOnly = specsStyle === 'icons-only';

            // Icon helper function - returns specific or generic icons based on style
            const iconFrom = (iconSet, type, value) => {
                // For icons-only mode, we need specific icons that represent the value
                if (isIconsOnly && iconSet === 'material') {
                    // Resolution-specific icons
                    if (type === 'resolution' && value) {
                        const resLower = value.toLowerCase();
                        if (
                            resLower.includes('4k') ||
                            resLower.includes('2160') ||
                            resLower.includes('uhd')
                        ) {
                            return '<span class="material-symbols-rounded">4k</span>';
                        } else if (
                            resLower.includes('1080') ||
                            resLower.includes('fhd') ||
                            resLower.includes('full hd')
                        ) {
                            return '<span class="material-symbols-rounded">full_hd</span>';
                        } else if (resLower.includes('720') || resLower.includes('hd')) {
                            return '<span class="material-symbols-rounded">hd</span>';
                        }
                        return '<span class="material-symbols-rounded">high_quality</span>';
                    }
                    // Audio-specific icons
                    if (type === 'audio' && value) {
                        const audioLower = value.toLowerCase();
                        if (audioLower.includes('atmos')) {
                            return '<span class="material-symbols-rounded">spatial_audio</span>';
                        } else if (audioLower.includes('dts:x') || audioLower.includes('dtsx')) {
                            return '<span class="material-symbols-rounded">spatial_audio_off</span>';
                        } else if (audioLower.includes('dts-hd') || audioLower.includes('dts hd')) {
                            return '<span class="material-symbols-rounded">equalizer</span>';
                        } else if (audioLower.includes('dts')) {
                            return '<span class="material-symbols-rounded">equalizer</span>';
                        } else if (
                            audioLower.includes('truehd') ||
                            audioLower.includes('true hd')
                        ) {
                            return '<span class="material-symbols-rounded">surround_sound</span>';
                        } else if (
                            audioLower.includes('dd+') ||
                            audioLower.includes('ddplus') ||
                            audioLower.includes('eac3')
                        ) {
                            return '<span class="material-symbols-rounded">surround_sound</span>';
                        } else if (
                            audioLower.includes('dolby') ||
                            audioLower.includes('ac3') ||
                            audioLower.includes('dd')
                        ) {
                            return '<span class="material-symbols-rounded">surround_sound</span>';
                        } else if (audioLower.includes('pcm')) {
                            return '<span class="material-symbols-rounded">hearing</span>';
                        } else if (audioLower.includes('stereo') || audioLower.includes('2.0')) {
                            return '<span class="material-symbols-rounded">speaker</span>';
                        } else if (audioLower.includes('mono') || audioLower.includes('1.0')) {
                            return '<span class="material-symbols-rounded">hearing</span>';
                        } else if (
                            audioLower.includes('aac') ||
                            audioLower.includes('flac') ||
                            audioLower.includes('mp3')
                        ) {
                            return '<span class="material-symbols-rounded">music_note</span>';
                        }
                        return '<span class="material-symbols-rounded">surround_sound</span>';
                    }
                    // HDR/Dolby Vision icons
                    if (type === 'hdr') {
                        return '<span class="material-symbols-rounded">hdr_on</span>';
                    }
                    if (type === 'hdr10') {
                        return '<span class="material-symbols-rounded">hdr_on</span>';
                    }
                    if (type === 'hdr10plus') {
                        return '<span class="material-symbols-rounded">hdr_auto</span>';
                    }
                    if (type === 'dolbyVision') {
                        return '<span class="material-symbols-rounded">hdr_auto</span>';
                    }
                    if (type === 'hlg') {
                        return '<span class="material-symbols-rounded">hdr_auto</span>';
                    }
                    if (type === 'aspectRatio') {
                        return '<span class="material-symbols-rounded">aspect_ratio</span>';
                    }
                }

                // For icons-only with Tabler, use similar logic
                if (isIconsOnly && iconSet === 'tabler') {
                    if (type === 'resolution' && value) {
                        const resLower = value.toLowerCase();
                        if (resLower.includes('4k') || resLower.includes('2160')) {
                            return '<i class="ti ti-badge-4k"></i>';
                        } else if (resLower.includes('1080') || resLower.includes('720')) {
                            return '<i class="ti ti-badge-hd"></i>';
                        }
                        return '<i class="ti ti-badge-sd"></i>';
                    }
                    if (type === 'audio' && value) {
                        const audioLower = value.toLowerCase();
                        if (
                            audioLower.includes('atmos') ||
                            audioLower.includes('7.1') ||
                            audioLower.includes('5.1')
                        ) {
                            return '<i class="ti ti-volume"></i>';
                        }
                        return '<i class="ti ti-volume-2"></i>';
                    }
                }

                // Generic icons for icons-text mode or fallback
                if (iconSet === 'tabler') {
                    const tablerIcons = {
                        resolution: '<i class="ti ti-device-tv"></i>',
                        audio: '<i class="ti ti-volume"></i>',
                        hdr: '<i class="ti ti-sun-high"></i>',
                        dolbyVision: '<i class="ti ti-eye"></i>',
                        aspectRatio: '<i class="ti ti-aspect-ratio"></i>',
                    };
                    return tablerIcons[type] || '';
                }

                if (iconSet === 'material') {
                    const materialIcons = {
                        resolution: '<span class="material-symbols-rounded">videocam</span>',
                        audio: '<span class="material-symbols-rounded">volume_up</span>',
                        hdr: '<span class="material-symbols-rounded">hdr_on</span>',
                        dolbyVision: '<span class="material-symbols-rounded">hdr_on</span>',
                        aspectRatio: '<span class="material-symbols-rounded">aspect_ratio</span>',
                    };
                    return materialIcons[type] || '';
                }

                return '';
            };

            // Without its font a Material icon is a word such as "videocam". Until the font is there,
            // and always when it cannot be loaded, the own icon takes its place.
            const getIcon = (type, value) => {
                const icon = iconFrom(iconSet, type, value);
                if (iconSet !== 'material') return icon;
                loadMaterialIcons();
                return (
                    iconFrom('tabler', type, value).replace('class="', 'class="until-font ') + icon
                );
            };

            // Resolution
            if (specs.showResolution !== false && currentMedia.resolution) {
                const item = document.createElement('div');
                item.className = 'cinema-spec-item';
                item.innerHTML = `${getIcon('resolution', currentMedia.resolution)}<span>${escapeHtml(currentMedia.resolution)}</span>`;
                specsDiv.appendChild(item);
            }

            // Audio
            if (specs.showAudio !== false && currentMedia.audioCodec) {
                const item = document.createElement('div');
                item.className = 'cinema-spec-item';
                const audioText = currentMedia.audioChannels
                    ? `${currentMedia.audioCodec} ${currentMedia.audioChannels}`
                    : currentMedia.audioCodec;
                item.innerHTML = `${getIcon('audio', audioText)}<span>${escapeHtml(audioText)}</span>`;
                specsDiv.appendChild(item);
            }

            // HDR
            if (specs.showHDR !== false && (currentMedia.hasHDR || currentMedia.hasDolbyVision)) {
                const item = document.createElement('div');
                item.className = 'cinema-spec-item';
                const isDV = currentMedia.hasDolbyVision;
                const iconType = isDV ? 'dolbyVision' : 'hdr';
                const flagText = isDV ? 'Dolby Vision' : 'HDR';
                item.innerHTML = `${getIcon(iconType)}<span>${flagText}</span>`;
                specsDiv.appendChild(item);
            }

            // Aspect Ratio
            if (specs.showAspectRatio && currentMedia.aspectRatio) {
                const item = document.createElement('div');
                item.className = 'cinema-spec-item';
                item.innerHTML = `${getIcon('aspectRatio', currentMedia.aspectRatio)}<span>${escapeHtml(currentMedia.aspectRatio)}</span>`;
                specsDiv.appendChild(item);
            }

            const hasSpecs = specsDiv.children.length > 0;

            // Determine layout mode: dual-row (both sections) or single-row (one section only)
            const layoutMode = hasMovieInfo && hasSpecs ? 'dual-row' : 'single-row';
            footerEl.classList.add(layoutMode);

            // Add sections to footer
            if (hasMovieInfo) {
                footerEl.appendChild(movieInfoDiv);
            }
            if (hasSpecs) {
                footerEl.appendChild(specsDiv);
            }

            // Debug: Log all available tech specs data (only when logger.debug is enabled)
            debug('TECH SPECS', {
                title: currentMedia.title,
                resolution: currentMedia.resolution,
                audioCodec: currentMedia.audioCodec,
                audioChannels: currentMedia.audioChannels,
                hasHDR: currentMedia.hasHDR,
                hasDolbyVision: currentMedia.hasDolbyVision,
                aspectRatio: currentMedia.aspectRatio,
                videoStreams: currentMedia.videoStreams?.length || 0,
                audioTracks: currentMedia.audioTracks?.length || 0,
                qualityLabel: currentMedia.qualityLabel,
            });

            log('Cinema footer metadata/specs created', {
                style: specs.style,
                iconSet: specs.iconSet,
                layoutMode,
                hasMovieInfo,
                hasSpecs,
                resolution: currentMedia.resolution || 'N/A',
            });
        } else if (cinemaConfig.footer.type === 'tagline' && currentMedia) {
            // Tagline footer - displays the movie/series tagline
            const taglineText =
                coming || currentMedia.tagline || currentMedia.summary?.split('.')[0] || '';
            const displayText = taglineText || currentMedia.title || '';

            if (cinemaConfig.footer.taglineMarquee) {
                // Marquee-style tagline - same structure as marquee type
                const marqueeDiv = document.createElement('div');
                marqueeDiv.className = 'cinema-footer-marquee';

                const marqueeContent = document.createElement('div');
                marqueeContent.className = 'cinema-footer-marquee-content';
                marqueeContent.textContent = displayText;

                marqueeDiv.appendChild(marqueeContent);
                footerEl.appendChild(marqueeDiv);

                // Calculate duration and start animation
                startMarquee(marqueeContent, marqueeDiv);

                log('Cinema footer tagline marquee created', {
                    tagline: displayText,
                    isMarquee: true,
                });
            } else {
                // Static tagline display
                const taglineDiv = document.createElement('div');
                taglineDiv.className = 'cinema-footer-tagline';
                taglineDiv.textContent = displayText;

                if (!taglineText) {
                    taglineDiv.classList.add('fallback-title');
                }

                footerEl.appendChild(taglineDiv);

                log('Cinema footer tagline created', {
                    tagline: displayText,
                });
            }
        }

        fitFooter();
        // Measure again once the web font has replaced the fallback font
        whenLettersCome(fitFooter);
    }

    // ===== Cinema Ambilight =====
    function createAmbilight() {
        if (!cinemaConfig.ambilight.enabled) {
            if (ambilightEl) {
                ambilightEl.remove();
                ambilightEl = null;
            }
            return;
        }

        // Create ambilight element if it doesn't exist
        if (!ambilightEl) {
            ambilightEl = document.createElement('div');
            ambilightEl.className = 'cinema-ambilight';
            document.body.appendChild(ambilightEl);
        }

        // Apply strength via opacity
        const opacity = (cinemaConfig.ambilight.strength / 100).toFixed(2);
        ambilightEl.style.opacity = opacity;
        ambilightEl.classList.add('active');

        log('Cinema ambilight created/updated', { strength: cinemaConfig.ambilight.strength });
    }

    // ===== QR Code (Promotional) =====
    let qrCodeEl = null;
    let qrToken = 0; // Identifies the latest request, so a slow lookup cannot add a second code

    // The trailer that came with a title: on YouTube, or a video from our own server. Null: none.
    function trailerOf(media) {
        const { youtubeTrailerId, trailerUrl } = media || {};
        if (youtubeTrailerId) return { key: youtubeTrailerId, youtube: youtubeTrailerId };
        return trailerUrl ? { key: trailerUrl, url: trailerUrl } : null;
    }

    // The badge in the same corner moves aside for the code. No position: there is no code.
    function makeRoomForQRCode(position, sizeInRem) {
        ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'].forEach(corner =>
            document.body.classList.toggle(`cinema-qr-at-${corner}`, corner === position)
        );
        if (sizeInRem)
            document.documentElement.style.setProperty('--cinema-qr-size', `${sizeInRem}rem`);
    }

    /**
     * How much there is to see in each corner of a poster, as large as the code: lines, faces and
     * letters count, an even sky does not.
     * @returns {Promise<Record<string, number>>}
     */
    async function readCorners(posterUrl) {
        const busy = { bottomRight: 0, bottomLeft: 0, topRight: 0, topLeft: 0 };
        const [w, h] = [60, 90];
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = posterUrl;
        try {
            await Promise.race([
                img.decode(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 10000)),
            ]);
            const canvas = document.createElement('canvas');
            Object.assign(canvas, { width: w, height: h });
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0, w, h);
            const { data } = ctx.getImageData(0, 0, w, h);
            const light = (x, y) => {
                const at = (y * w + x) * 4;
                return data[at] * 0.3 + data[at + 1] * 0.59 + data[at + 2] * 0.11;
            };
            const [cornerWidth, cornerHeight] = [w * 0.3, h * 0.2];
            for (const corner of Object.keys(busy))
                for (let i = 1; i < cornerWidth; i++)
                    for (let j = 1; j < cornerHeight; j++) {
                        const x = corner.endsWith('Left') ? i : w - i - 1;
                        const y = corner.startsWith('top') ? j : h - j - 1;
                        busy[corner] +=
                            Math.abs(light(x, y) - light(x - 1, y)) +
                            Math.abs(light(x, y) - light(x, y - 1));
                    }
        } catch (_) {
            // Then all corners are the same, and the first one is taken
        }
        return busy;
    }

    const posterCorners = new Map(); // The last few, also the one of the poster that comes next
    async function quietCorner(media) {
        if (!media?.posterUrl) return 'bottomRight';
        const url = posterForScreen(media.posterUrl);
        const reading = posterCorners.get(url) || readCorners(url);
        posterCorners.delete(url);
        posterCorners.set(url, reading);
        if (posterCorners.size > 4) posterCorners.delete(posterCorners.keys().next().value);
        const busy = await reading;
        // The trailer plays at the bottom
        const { trailer, showRating, showAwardsBadge } = cinemaConfig.promotional || {};
        const hasTrailer = trailer?.enabled && trailerOf(media);
        const corners = Object.keys(busy).filter(c => !hasTrailer || c.startsWith('top'));
        // The badges have the top corners. With a trailer the code comes under one of them.
        const free = corners.filter(
            c => !(c === 'topLeft' && showRating) && !(c === 'topRight' && showAwardsBadge)
        );
        return (free.length ? free : corners).reduce((best, corner) =>
            busy[corner] < busy[best] * 0.9 ? corner : best
        );
    }

    async function createQRCode(currentMedia) {
        const token = ++qrToken;
        const promo = cinemaConfig.promotional || {};
        const qrConfig = promo.qrCode || {};

        // Remove existing QR code
        if (qrCodeEl) {
            qrCodeEl.remove();
            qrCodeEl = null;
        }

        if (!qrConfig.enabled) {
            makeRoomForQRCode(null);
            return;
        }

        // Determine URL based on urlType setting. A type that is not known counts as the default.
        const urlType = ['imdb', 'custom'].includes(qrConfig.urlType)
            ? qrConfig.urlType
            : 'trailer';
        let targetUrl = null;

        switch (urlType) {
            case 'trailer': {
                // A phone can open a trailer on YouTube, not a video of our own server
                const id = trailerOf(currentMedia)?.youtube;
                if (id) targetUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
                break;
            }
            case 'imdb':
                // Use IMDb URL from media metadata
                if (currentMedia) {
                    targetUrl = currentMedia.imdbUrl || null;
                    // Fallback: construct from imdbId if we have it
                    if (!targetUrl && currentMedia.imdbId) {
                        targetUrl = `https://www.imdb.com/title/${currentMedia.imdbId}`;
                    }
                }
                break;
            case 'custom':
                // Use custom URL from config
                targetUrl = qrConfig.url || null;
                break;
        }

        if (!targetUrl) {
            log('QR Code skipped - no URL available');
            makeRoomForQRCode(null);
            return;
        }
        const isSmart = !['topLeft', 'topRight', 'bottomLeft', 'bottomRight'].includes(
            qrConfig.position
        );
        const position = isSmart ? await quietCorner(currentMedia) : qrConfig.position;
        if (token !== qrToken) return;
        // On a wide screen the smart place is beside the poster, where nothing has to move for it
        const isBeside = isSmart && !!window.matchMedia?.('(min-aspect-ratio: 5/4)').matches;
        // In rem, which grows with the screen. On the poster itself it is a bit smaller.
        const sizeInRem = ((qrConfig.size || 100) / 16) * (isSmart && !isBeside ? 0.8 : 1);
        makeRoomForQRCode(isBeside ? null : position, sizeInRem);

        // Determine QR code colors - always use ton-sur-ton (never plain white/black)
        const footerTypo = cinemaConfig.footer?.typography || {};
        const intensity = footerTypo.tonSurTonIntensity || 45;
        const bgColorForQR = effectiveBgColor || '#1a1a2e';

        // Always calculate ton-sur-ton colors for QR code
        // Use extra light version for background, extra dark for foreground
        const lightTon = calculateTonSurTonLight(bgColorForQR, intensity);
        const darkTon = calculateTonSurTonDark(bgColorForQR, intensity);

        log('QR Code using ton-sur-ton colors', {
            bgColor: bgColorForQR,
            darkTon,
            lightTon,
            intensity,
        });

        // Generated by our own server, in black and white. Without a code nothing is shown.
        let svg = '';
        try {
            const response = await fetch(
                `/api/qr?format=svg&text=${encodeURIComponent(targetUrl)}`
            );
            if (response.ok) svg = await response.text();
        } catch (err) {
            log('Failed to load QR code', { error: err.message });
        }
        // Another poster (or config) took over while waiting
        if (token !== qrToken) return;
        if (!svg.includes('<svg')) return makeRoomForQRCode(null);
        svg = svg.replace(/#ffffff/gi, lightTon).replace(/#000000/g, darkTon);

        const img = new Image();
        const loaded = new Promise(resolve => {
            img.onload = () => resolve(true);
            img.onerror = () => resolve(false);
        });
        img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
        img.alt = 'QR Code';
        img.style.width = `${sizeInRem}rem`;
        img.style.height = `${sizeInRem}rem`;
        const isLoaded = await loaded;
        if (token !== qrToken) return;
        if (!isLoaded) return makeRoomForQRCode(null);

        // Set background color on container to match QR background (light tone as border)
        qrCodeEl = document.createElement('div');
        qrCodeEl.className = `cinema-qr-code position-${position}${isSmart ? ' position-smart' : ''}`;
        qrCodeEl.style.backgroundColor = lightTon;
        qrCodeEl.appendChild(img);
        document.body.appendChild(qrCodeEl);

        log('QR Code created', {
            url: targetUrl,
            urlType: urlType,
            position: qrConfig.position,
        });
    }

    // ===== Trailer Overlay (Promotional) =====
    let trailerEl = null;
    let currentTrailerKey = null; // Track current trailer to avoid reloading
    let trailerPlayer = null; // The player of YouTube, or our own with the same functions
    let ytApiPromise = null; // Pending or finished load of the YouTube API
    let trailerToken = 0; // Identifies the latest trailer request
    let trailerDelayTimer = null; // Timer for delayed trailer start
    let trailerLoopCount = 0; // Count trailer loops for autohide
    let trailerAutohideTimer = null; // Timer for time-based autohide
    let trailerReshowTimer = null; // Timer for re-showing trailer
    let trailerHidden = false; // Track if trailer is hidden (autohide active)

    // Load YouTube IFrame API (once)
    function loadYouTubeAPI() {
        if (window.YT && window.YT.Player) return Promise.resolve();
        if (!ytApiPromise) {
            ytApiPromise = new Promise((resolve, reject) => {
                window.onYouTubeIframeAPIReady = () => resolve();
                const tag = document.createElement('script');
                tag.src = 'https://www.youtube.com/iframe_api';
                tag.onerror = () => {
                    // Offline or blocked: allow a new attempt with the next trailer
                    tag.remove();
                    ytApiPromise = null;
                    reject(new Error('YouTube API could not be loaded'));
                };
                document.head.appendChild(tag);
            });
        }
        return ytApiPromise;
    }

    // A video in the page, to be used like the player of YouTube. It has a size and a picture once
    // `onReady` is called; a video that cannot be played calls `onError` and is never seen.
    function createVideoPlayer(place, { url, muted, onReady, onError, onEnded }) {
        const video = document.createElement('video');
        video.className = 'trailer-video';
        video.playsInline = true;
        video.muted = muted;
        const player = {
            playVideo() {
                Promise.resolve(video.play()).catch(err => {
                    // Without a click some browsers only allow a video without sound
                    if (err?.name !== 'NotAllowedError' || video.muted) return;
                    video.muted = true;
                    Promise.resolve(video.play()).catch(() => {});
                });
            },
            pauseVideo: () => video.pause(),
            seekTo: seconds => (video.currentTime = seconds),
            destroy() {
                video.onloadeddata = video.onerror = video.onended = null;
                clearTimeout(patience);
                video.pause();
                // Also stops the download
                video.removeAttribute('src');
                video.load();
            },
        };
        // Now and then a browser never answers for a video, until it is asked for as another one
        let patience = setTimeout(() => {
            video.src = `${url}&again=1`;
            patience = setTimeout(onError, 15000);
        }, 5000);
        // Of some files a browser can only play the sound
        video.onloadeddata = () => {
            clearTimeout(patience);
            if (!video.videoWidth) return onError();
            const shape = Math.min(Math.max(video.videoWidth / video.videoHeight, 4 / 3), 2.4);
            video.parentElement?.style.setProperty('aspect-ratio', shape.toFixed(3));
            onReady(player);
        };
        video.onerror = onError;
        video.onended = () => onEnded(player);
        video.src = url;
        place.replaceWith(video);
        return player;
    }

    /** Nearly as wide as the picture of the poster, which can be smaller than its element */
    function trailerWidth() {
        const poster = document.getElementById('poster');
        const { offsetWidth: w, offsetHeight: h } = poster || {
            offsetWidth: window.innerWidth,
            offsetHeight: window.innerHeight,
        };
        const shape = Number(
            document.documentElement.style.getPropertyValue('--picture-shape') || 2 / 3
        );
        return Math.round(Math.min(w, h * shape) * 0.95);
    }

    async function createTrailerOverlay(media) {
        const promo = cinemaConfig.promotional || {};
        const trailerConfig = promo.trailer || {};
        const token = ++trailerToken;

        // Clear any pending timers
        if (trailerDelayTimer) {
            clearTimeout(trailerDelayTimer);
            trailerDelayTimer = null;
        }
        if (trailerAutohideTimer) {
            clearTimeout(trailerAutohideTimer);
            trailerAutohideTimer = null;
        }
        if (trailerReshowTimer) {
            clearTimeout(trailerReshowTimer);
            trailerReshowTimer = null;
        }

        // Reset state for new trailer
        trailerLoopCount = 0;
        trailerHidden = false;

        // Remove existing trailer if disabled or no media
        if (!trailerConfig.enabled || !media || window.__posterramaPoweredOff) {
            removeTrailerOverlay();
            return;
        }

        // Do not keep playing the trailer of the previous title over a new poster
        if (trailerEl && currentTrailerKey !== trailerOf(media)?.key) {
            fadeOutTrailerElement();
        }

        // Get delay in seconds (default 5s)
        const delaySeconds = trailerConfig.delay ?? 5;

        // If delay > 0, schedule the trailer to start after delay
        if (delaySeconds > 0) {
            log('Trailer scheduled', { delay: delaySeconds, title: media.title });
            trailerDelayTimer = setTimeout(() => {
                trailerDelayTimer = null;
                startTrailerPlayback(media, trailerConfig, token);
            }, delaySeconds * 1000);
        } else {
            // No delay, start immediately
            startTrailerPlayback(media, trailerConfig, token);
        }
    }

    // Hide trailer (autohide triggered)
    function hideTrailer() {
        trailerHidden = true;
        if (trailerEl) {
            // Fade out smoothly
            trailerEl.classList.remove('visible');
        }
        if (trailerPlayer) {
            try {
                // Pause video after fade completes
                setTimeout(() => {
                    if (trailerPlayer) trailerPlayer.pauseVideo();
                }, 800);
            } catch (e) {
                // Player may not be ready
            }
        }
        log('Trailer hidden (autohide)');
    }

    // Show trailer again (reshow triggered)
    function reshowTrailer() {
        if (!trailerHidden || !trailerEl) return;

        trailerHidden = false;
        trailerLoopCount = 0; // Reset loop count
        // Fade in smoothly
        trailerEl.classList.add('visible');

        if (trailerPlayer) {
            try {
                trailerPlayer.seekTo(0);
                trailerPlayer.playVideo();
            } catch (e) {
                // Player may not be ready
            }
        }

        // Restart autohide timer if time-based
        const promo = cinemaConfig.promotional || {};
        const trailerConfig = promo.trailer || {};
        setupAutohideTimer(trailerConfig);

        log('Trailer re-shown');
    }

    // Setup autohide timer for time-based autohide
    function setupAutohideTimer(trailerConfig) {
        if (trailerAutohideTimer) {
            clearTimeout(trailerAutohideTimer);
            trailerAutohideTimer = null;
        }

        const autohide = trailerConfig.autohide || 'never';
        if (autohide === 'never') return;

        // Time-based autohide
        const timeMatch = autohide.match(/^(\d+)min$/);
        if (timeMatch) {
            const minutes = parseInt(timeMatch[1], 10);
            trailerAutohideTimer = setTimeout(
                () => {
                    trailerAutohideTimer = null;
                    hideTrailer();
                    setupReshowTimer(trailerConfig);
                },
                minutes * 60 * 1000
            );
            log('Trailer autohide timer set', { minutes });
        }
    }

    // Setup reshow timer
    function setupReshowTimer(trailerConfig) {
        if (trailerReshowTimer) {
            clearTimeout(trailerReshowTimer);
            trailerReshowTimer = null;
        }

        const reshow = trailerConfig.reshow || 'never';
        // Without a time the trailer returns with the next poster
        if (reshow === 'never') return;

        // Time-based reshow
        const timeMatch = reshow.match(/^(\d+)min$/);
        if (timeMatch) {
            const minutes = parseInt(timeMatch[1], 10);
            trailerReshowTimer = setTimeout(
                () => {
                    trailerReshowTimer = null;
                    reshowTrailer();
                },
                minutes * 60 * 1000
            );
            log('Trailer reshow timer set', { minutes });
        }
    }

    // Handle trailer loop end (for loop-based autohide)
    function handleTrailerLoopEnd(trailerConfig) {
        trailerLoopCount++;

        const autohide = trailerConfig.autohide || 'never';
        if (autohide === 'never') return;

        // Loop-based autohide
        const loopMatch = autohide.match(/^(\d+)loops?$/);
        if (loopMatch) {
            const targetLoops = parseInt(loopMatch[1], 10);
            log('Trailer loop completed', { count: trailerLoopCount, target: targetLoops });

            if (trailerLoopCount >= targetLoops) {
                hideTrailer();
                setupReshowTimer(trailerConfig);
            }
        }
    }

    async function startTrailerPlayback(media, trailerConfig, token) {
        const trailer = trailerOf(media);
        if (!trailer) {
            log('This title has no trailer', { title: media.title });
            removeTrailerOverlay();
            return;
        }

        // Check if we already have this trailer loaded
        const trailerKey = trailer.key;
        if (currentTrailerKey === trailerKey && trailerEl) {
            log('Trailer already loaded for this media');
            if (trailerEl.classList.contains('visible')) {
                setupAutohideTimer(trailerConfig);
            } else {
                trailerHidden = true;
                reshowTrailer();
            }
            return;
        }

        try {
            // Load YouTube API if needed
            if (trailer.youtube) await loadYouTubeAPI();
            if (token !== trailerToken) return;

            debug('Trailer DOM state (before remove)', {
                trailerElsInDom: document.querySelectorAll('.cinema-trailer-overlay').length,
                ytPlayerDivsInDom: document.querySelectorAll('[id^="yt-trailer-player"]').length,
            });

            // Remove existing trailer - must be synchronous to avoid duplicate player IDs
            removeTrailerOverlaySync();

            debug('Trailer creating new trailer (after remove)', {
                title: media.title,
                trailerKey,
                trailerElsInDom: document.querySelectorAll('.cinema-trailer-overlay').length,
                ytPlayerDivsInDom: document.querySelectorAll('[id^="yt-trailer-player"]').length,
            });

            // Create trailer container
            trailerEl = document.createElement('div');
            trailerEl.className = 'cinema-trailer-overlay';

            // For floating and fullBleed styles, calculate 95% of actual visible poster width
            const posterStyle = cinemaConfig.poster?.style || 'floating';
            if (posterStyle === 'floating' || posterStyle === 'fullBleed') {
                trailerEl.style.setProperty('width', `${trailerWidth()}px`, 'important');
            }

            // Create player container div with unique ID (required by YouTube API)
            const playerId = `yt-trailer-player-${Date.now()}`;
            const playerDiv = document.createElement('div');
            playerDiv.id = playerId;
            trailerEl.appendChild(playerDiv);
            document.body.appendChild(trailerEl);

            debug('Trailer appended to DOM', {
                playerId,
                trailerElsInDom: document.querySelectorAll('.cinema-trailer-overlay').length,
                ytPlayerDivsInDom: document.querySelectorAll('[id^="yt-trailer-player"]').length,
            });

            // Re-apply width after DOM insertion to ensure it sticks
            if (posterStyle === 'floating' || posterStyle === 'fullBleed') {
                trailerEl.style.cssText = `width: ${trailerWidth()}px !important;`;
            }

            // Get loop setting and muted setting
            const shouldLoop = trailerConfig.loop !== false;
            // Always mute trailers in admin preview mode (regardless of setting)
            // Check multiple ways: URL param, iframe detection, or Core.isPreviewMode()
            const urlParams = new URLSearchParams(window.location.search);
            const isPreview =
                urlParams.get('preview') === '1' ||
                (window.self !== window.top && !window.PosterramaTurn?.inside) ||
                window.Core?.isPreviewMode?.() ||
                false;
            const shouldMute = isPreview ? true : trailerConfig.muted !== false;

            const onReady = player => {
                log('Trailer ready');
                player.playVideo();
                // Fade in the trailer overlay smoothly
                if (token === trailerToken && trailerEl) {
                    // Small delay to ensure video frame is rendered
                    setTimeout(() => {
                        if (token === trailerToken && trailerEl) {
                            trailerEl.classList.add('visible');
                        }
                    }, 100);
                }
                // Setup time-based autohide timer
                setupAutohideTimer(trailerConfig);
            };
            const onEnded = player => {
                // Handle loop-based autohide
                handleTrailerLoopEnd(trailerConfig);

                // Loop video (if enabled and not hidden)
                if (shouldLoop && !trailerHidden) {
                    player.seekTo(0);
                    player.playVideo();
                } else if (!shouldLoop && !trailerHidden) {
                    // Played once: show the poster again, not YouTube's end screen
                    hideTrailer();
                    setupReshowTimer(trailerConfig);
                }
            };
            // Remove the trailer overlay on any error
            const onError = () => {
                if (token === trailerToken) removeTrailerOverlay();
            };

            currentTrailerKey = trailerKey;
            if (trailer.url) {
                trailerPlayer = createVideoPlayer(playerDiv, {
                    url: trailer.url,
                    muted: shouldMute,
                    onReady,
                    onError,
                    onEnded,
                });
                return;
            }

            // Create YouTube player using the API with unique player ID
            // Note: Autoplay with sound requires browser flag: chrome://flags/#autoplay-policy → "No user gesture is required"
            debug('Trailer creating YouTube player', { playerId });
            trailerPlayer = new window.YT.Player(playerId, {
                videoId: trailer.youtube,
                playerVars: {
                    autoplay: 1,
                    mute: shouldMute ? 1 : 0, // Respect muted setting
                    controls: 0,
                    disablekb: 1,
                    fs: 0,
                    iv_load_policy: 3, // Hide annotations
                    modestbranding: 1,
                    rel: 0,
                    showinfo: 0,
                    playsinline: 1,
                    origin: window.location.origin,
                },
                events: {
                    onReady: event => onReady(event.target),
                    onError: event => {
                        const errorCodes = {
                            2: 'Invalid video ID',
                            5: 'HTML5 player error',
                            100: 'Video not found or private',
                            101: 'Embedding disabled (age-restricted or blocked)',
                            150: 'Embedding disabled (age-restricted or blocked)',
                        };
                        log('YouTube player error - removing trailer', {
                            code: event.data,
                            message: errorCodes[event.data] || 'Unknown error',
                        });
                        onError();
                    },
                    onStateChange: event => {
                        const stateNames = {
                            [-1]: 'UNSTARTED',
                            [0]: 'ENDED',
                            [1]: 'PLAYING',
                            [2]: 'PAUSED',
                            [3]: 'BUFFERING',
                            [5]: 'CUED',
                        };
                        debug('Trailer YouTube onStateChange', {
                            state: event.data,
                            stateName: stateNames[event.data] || 'UNKNOWN',
                            trailerElExists: !!trailerEl,
                            trailerElVisible: trailerEl?.classList.contains('visible'),
                        });

                        if (event.data === window.YT.PlayerState.ENDED) onEnded(event.target);
                    },
                },
            });

            log('Trailer overlay created (YouTube API)', {
                title: media.title,
                muted: trailerConfig.muted,
                loop: shouldLoop,
            });
        } catch (err) {
            log('Trailer error', { error: err.message, title: media.title });
            if (token === trailerToken) removeTrailerOverlay();
        }
    }

    function removeTrailerOverlay() {
        trailerToken++; // Cancel a trailer that is still loading
        debug('Trailer removeTrailerOverlay called', {
            hasTrailerEl: !!trailerEl,
            hasPlayer: !!trailerPlayer,
            currentTrailerKey,
            trailerElInDom: document.querySelectorAll('.cinema-trailer-overlay').length,
            ytPlayerDivInDom: document.querySelectorAll('#yt-trailer-player').length,
        });

        // Clear all timers
        if (trailerDelayTimer) {
            clearTimeout(trailerDelayTimer);
            trailerDelayTimer = null;
        }
        if (trailerAutohideTimer) {
            clearTimeout(trailerAutohideTimer);
            trailerAutohideTimer = null;
        }
        if (trailerReshowTimer) {
            clearTimeout(trailerReshowTimer);
            trailerReshowTimer = null;
        }

        fadeOutTrailerElement();
    }

    // Destroy the player and fade out the current trailer element
    function fadeOutTrailerElement() {
        // Destroy the player if there is one
        if (trailerPlayer) {
            try {
                debug('Trailer destroying YouTube player');
                trailerPlayer.destroy();
            } catch (e) {
                warn('Trailer error destroying YouTube player', { message: e?.message });
            }
            trailerPlayer = null;
        }
        if (trailerEl) {
            // Fade out before removing
            trailerEl.classList.remove('visible');
            const el = trailerEl;
            trailerEl = null;
            currentTrailerKey = null;
            // Remove after fade-out transition completes
            debug('Trailer scheduling trailerEl removal', { delayMs: 800 });
            setTimeout(() => {
                debug('Trailer removing old trailerEl from DOM', {
                    elStillExists: document.body.contains(el),
                    trailerElsInDom: document.querySelectorAll('.cinema-trailer-overlay').length,
                });
                el.remove();
            }, 800);
        }

        // Reset state
        trailerLoopCount = 0;
        trailerHidden = false;
    }

    // Synchronous version that removes immediately (used when creating new trailer)
    function removeTrailerOverlaySync() {
        debug('Trailer removeTrailerOverlaySync called', {
            hasTrailerEl: !!trailerEl,
            hasPlayer: !!trailerPlayer,
            currentTrailerKey,
            trailerElInDom: document.querySelectorAll('.cinema-trailer-overlay').length,
        });

        // Clear all timers
        if (trailerDelayTimer) {
            clearTimeout(trailerDelayTimer);
            trailerDelayTimer = null;
        }
        if (trailerAutohideTimer) {
            clearTimeout(trailerAutohideTimer);
            trailerAutohideTimer = null;
        }
        if (trailerReshowTimer) {
            clearTimeout(trailerReshowTimer);
            trailerReshowTimer = null;
        }

        // Destroy the player if there is one
        if (trailerPlayer) {
            try {
                debug('Trailer destroying YouTube player (sync)');
                trailerPlayer.destroy();
            } catch (e) {
                warn('Trailer error destroying YouTube player (sync)', { message: e?.message });
            }
            trailerPlayer = null;
        }

        // Remove element IMMEDIATELY (no fade-out delay) to prevent duplicate IDs
        if (trailerEl) {
            debug('Trailer removing trailerEl from DOM immediately');
            trailerEl.remove();
            trailerEl = null;
            currentTrailerKey = null;
        }

        // Also clean up any orphaned trailer overlays (safety net)
        document.querySelectorAll('.cinema-trailer-overlay').forEach(el => {
            debug('Trailer cleaning up orphaned trailer overlay');
            el.remove();
        });

        // Reset state
        trailerLoopCount = 0;
        trailerHidden = false;
    }

    // Drawn instead of emoji, which look different on every device
    const badgeDrawing = shapes => `<svg viewBox="0 0 24 24" aria-hidden="true">${shapes}</svg>`;
    const BADGE_ICONS = {
        star: badgeDrawing(
            '<path fill="currentColor" d="M12 1.8l3.1 6.5 7.1 1-5.2 4.9 1.3 7.1L12 17.9l-6.3 3.4L7 14.2 1.8 9.3l7.1-1z"/>'
        ),
        trophy: badgeDrawing(
            '<path fill="currentColor" d="M6 2h12v2h3.5v3.2a4.8 4.8 0 0 1-4.4 4.8A6 6 0 0 1 13.2 14.900V18H17v4H7v-4h3.800v-3.100A6 6 0 0 1 6.900 12a4.800 4.800 0 0 1-4.400-4.800V4H6zm0 4H4.500v1.200A2.800 2.800 0 0 0 6 9.700zm12 0v3.700a2.800 2.800 0 0 0 1.500-2.500V6z"/>'
        ),
        fresh: badgeDrawing(
            '<circle cx="12" cy="13.500" r="9" fill="#f0442e"/><path fill="#fff" opacity=".28" d="M5.600 12.200a6.600 6.600 0 0 1 3.500-4.400l.7 1.300a5.100 5.100 0 0 0-2.700 3.400z"/><path fill="#5fbf4d" d="M11.200 1.500h1.800l-.2 3c1.700-1.200 3.500-1.400 5-.8-.6 1.700-2 2.900-3.700 3.300 1 .7 1.600 1.700 1.700 2.900-1.900.1-3.300-.7-4-2.100-.8 1.400-2.200 2.200-4.100 2.100.1-1.200.7-2.200 1.700-2.900-1.700-.4-3-1.600-3.600-3.300 1.700-.6 3.700-.3 5.200 1z"/>'
        ),
        rotten: badgeDrawing(
            '<path fill="#7fae3a" d="M12 2.200c1.600 0 1.700 2.600 3.200 3.100s3-1.500 4.200-.4-.7 2.900 0 4.300 3 1.200 3 2.800-2.400 1.500-3 2.900 1.100 3.200 0 4.300-2.900-.9-4.200-.3-1.600 3.100-3.200 3.100-1.700-2.600-3.200-3.100-3 1.400-4.200.3.700-2.900 0-4.300-3-1.300-3-2.900 2.400-1.400 3-2.800-1.100-3.200 0-4.300 2.900 1 4.200.4S10.400 2.200 12 2.200z"/>'
        ),
    };

    // ===== Rating Badge (Promotional) =====
    let ratingBadgeEl = null;
    function createRatingBadge(media) {
        const promo = cinemaConfig.promotional || {};

        // Remove existing badge
        if (ratingBadgeEl) {
            ratingBadgeEl.remove();
            ratingBadgeEl = null;
        }

        if (!promo.showRating || !media) {
            return;
        }

        // Get rating from media - check multiple possible field names
        const rtScore = getRtScore(media);
        // IMDB/general rating can be in: imdbRating, rating, audienceScore
        const imdbRating = window.PosterramaCore.formatRating(
            media.imdbRating || media.rating || media.audienceScore
        );

        if (!rtScore && !imdbRating) {
            log('Rating badge skipped - no rating data', { media: media.title });
            return;
        }

        ratingBadgeEl = document.createElement('div');
        ratingBadgeEl.className = 'cinema-rating-badge';

        if (rtScore) {
            const isFresh = rtScore >= 60;
            ratingBadgeEl.innerHTML = `
                <span class="rating-icon ${isFresh ? 'fresh' : 'rotten'}">${isFresh ? BADGE_ICONS.fresh : BADGE_ICONS.rotten}</span>
                <span class="rating-value">${escapeHtml(rtScore)}%</span>
            `;
            ratingBadgeEl.classList.add(isFresh ? 'fresh' : 'rotten');
        } else if (imdbRating) {
            ratingBadgeEl.innerHTML = `
                <span class="rating-icon imdb">${BADGE_ICONS.star}</span>
                <span class="rating-value">${imdbRating}</span>
            `;
            ratingBadgeEl.classList.add('imdb');
        }

        document.body.appendChild(ratingBadgeEl);
        log('Rating badge created', { rtScore, imdbRating, title: media.title });
    }

    // ===== Awards Badge (Promotional) =====
    let awardsBadgeEl = null;
    function createAwardsBadge(media) {
        const promo = cinemaConfig.promotional || {};

        // Remove existing badge
        if (awardsBadgeEl) {
            awardsBadgeEl.remove();
            awardsBadgeEl = null;
        }

        if (!promo.showAwardsBadge || !media) {
            return;
        }

        // Get RT score to determine "critically acclaimed"
        const rtScore = getRtScore(media);

        // Check for awards data - use RT score >= 90 as proxy for critically acclaimed
        const hasAwards =
            media.awards ||
            media.oscarWinner ||
            media.oscarNominated ||
            media.emmyWinner ||
            media.goldenGlobeWinner ||
            (rtScore && rtScore >= 90);

        if (!hasAwards) {
            log('Awards badge skipped - no awards data', { media: media.title, rtScore });
            return;
        }

        awardsBadgeEl = document.createElement('div');
        awardsBadgeEl.className = 'cinema-awards-badge';

        let badgeText = 'Award Winner';
        let badgeIcon = BADGE_ICONS.trophy;

        if (media.oscarWinner) {
            badgeText = 'Oscar Winner';
        } else if (media.oscarNominated) {
            badgeText = 'Oscar Nominated';
            badgeIcon = BADGE_ICONS.star;
        } else if (media.emmyWinner) {
            badgeText = 'Emmy Winner';
        } else if (media.goldenGlobeWinner) {
            badgeText = 'Golden Globe Winner';
        } else if (media.awards) {
            badgeText = media.awards;
        } else if (rtScore && rtScore >= 90) {
            badgeText = 'Critically Acclaimed';
            badgeIcon = BADGE_ICONS.star;
        }

        awardsBadgeEl.innerHTML = `
            <span class="award-icon">${badgeIcon}</span>
            <span class="award-text">${escapeHtml(badgeText)}</span>
        `;

        document.body.appendChild(awardsBadgeEl);
        log('Awards badge created', { text: badgeText, title: media.title });
    }

    // ===== Typography Settings (Global CSS Variables) =====

    /**
     * Calculate ton-sur-ton (tonal) color based on background color.
     * Creates an elegant, readable text color in the same hue family.
     * @param {string} bgColor - Background color in hex format
     * @param {number} intensity - Intensity level (10-100), default 15
     * @returns {string} Calculated text color in hex format
     */
    function calculateTonSurTon(bgColor, intensity = 15) {
        // Parse hex color
        let hex = (bgColor || '#000000').replace('#', '');
        if (hex.length === 3) {
            hex = hex
                .split('')
                .map(c => c + c)
                .join('');
        }
        const r = parseInt(hex.substr(0, 2), 16) || 0;
        const g = parseInt(hex.substr(2, 2), 16) || 0;
        const b = parseInt(hex.substr(4, 2), 16) || 0;

        // Convert to HSL
        const rNorm = r / 255;
        const gNorm = g / 255;
        const bNorm = b / 255;
        const max = Math.max(rNorm, gNorm, bNorm);
        const min = Math.min(rNorm, gNorm, bNorm);
        let h = 0;
        let s = 0;
        const l = (max + min) / 2;

        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case rNorm:
                    h = ((gNorm - bNorm) / d + (gNorm < bNorm ? 6 : 0)) / 6;
                    break;
                case gNorm:
                    h = ((bNorm - rNorm) / d + 2) / 6;
                    break;
                case bNorm:
                    h = ((rNorm - gNorm) / d + 4) / 6;
                    break;
            }
        }

        // Calculate luminance to determine if bg is dark or light
        const luminance = 0.299 * r + 0.587 * g + 0.114 * b;

        // Ton-sur-ton: elegant harmonious color with good readability
        // Goal: text that feels like it "belongs" with the background but is still readable
        // Intensity ranges from 10 (subtle) to 100 (maximum color)
        let newL;
        let newS;

        // Normalize intensity to 0-1 range (10 = 0, 100 = 1)
        const intensityNorm = (intensity - 10) / 90;

        // Calculate saturation based on intensity
        // Level 10: subtle (12-30%), Level 15: balanced (45-70%), Level 100: full (80-95%)
        const minSat = 0.12 + intensityNorm * 0.68; // 0.12 to 0.80
        const maxSat = 0.3 + intensityNorm * 0.65; // 0.30 to 0.95
        const satMultiplier = 0.35 + intensityNorm * 0.65; // 0.35 to 1.0

        // Calculate lightness based on intensity
        // Higher intensity = less extreme lightness = more color visible
        const lightAdjust = intensityNorm * 0.23; // 0 to 0.23
        const darkAdjust = intensityNorm * 0.22; // 0 to 0.22

        // Use a high threshold - only truly light backgrounds get dark text
        // Most movie poster backgrounds are dark/medium, so we favor light text
        const useLightText = luminance < 180;

        if (useLightText) {
            // Dark/medium background: warm tinted light color
            newL = 0.88 - lightAdjust; // 0.88 (level 10) to 0.65 (level 100)
            newS = Math.max(minSat, Math.min(s * satMultiplier, maxSat));
        } else {
            // Light background: rich dark shade with color depth
            newL = 0.18 + darkAdjust; // 0.18 (level 10) to 0.40 (level 100)
            newS = Math.max(minSat, Math.min(s * satMultiplier, maxSat));
        }

        // Convert HSL back to RGB
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };

        let newR, newG, newB;
        if (newS === 0) {
            newR = newG = newB = newL;
        } else {
            const q = newL < 0.5 ? newL * (1 + newS) : newL + newS - newL * newS;
            const p = 2 * newL - q;
            newR = hue2rgb(p, q, h + 1 / 3);
            newG = hue2rgb(p, q, h);
            newB = hue2rgb(p, q, h - 1 / 3);
        }

        const result = `#${Math.round(newR * 255)
            .toString(16)
            .padStart(2, '0')}${Math.round(newG * 255)
            .toString(16)
            .padStart(2, '0')}${Math.round(newB * 255)
            .toString(16)
            .padStart(2, '0')}`;

        return result;
    }

    /**
     * Calculate a DARK ton-sur-ton color (for QR code foreground).
     * Always produces a dark color regardless of background luminance.
     * @param {string} bgColor - Background color in hex format
     * @param {number} intensity - Intensity level (10-100), default 45
     * @returns {string} Calculated dark color in hex format
     */
    function calculateTonSurTonDark(bgColor, intensity = 45) {
        // Parse hex color
        let hex = (bgColor || '#000000').replace('#', '');
        if (hex.length === 3) {
            hex = hex
                .split('')
                .map(c => c + c)
                .join('');
        }
        const r = parseInt(hex.substr(0, 2), 16) || 0;
        const g = parseInt(hex.substr(2, 2), 16) || 0;
        const b = parseInt(hex.substr(4, 2), 16) || 0;

        // Convert to HSL
        const rNorm = r / 255;
        const gNorm = g / 255;
        const bNorm = b / 255;
        const max = Math.max(rNorm, gNorm, bNorm);
        const min = Math.min(rNorm, gNorm, bNorm);
        let h = 0;
        let s = 0;

        if (max !== min) {
            const d = max - min;
            s = (max + min) / 2 > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case rNorm:
                    h = ((gNorm - bNorm) / d + (gNorm < bNorm ? 6 : 0)) / 6;
                    break;
                case gNorm:
                    h = ((bNorm - rNorm) / d + 2) / 6;
                    break;
                case bNorm:
                    h = ((rNorm - gNorm) / d + 4) / 6;
                    break;
            }
        }

        // Normalize intensity to 0-1 range (10 = 0, 100 = 1)
        const intensityNorm = (intensity - 10) / 90;

        // Calculate saturation based on intensity
        const minSat = 0.15 + intensityNorm * 0.55;
        const maxSat = 0.35 + intensityNorm * 0.5;
        const satMultiplier = 0.4 + intensityNorm * 0.55;

        // Extra dark lightness for QR code foreground - needs good contrast
        const darkAdjust = intensityNorm * 0.1; // Less adjustment = stays darker
        const newL = 0.08 + darkAdjust; // 0.08 to 0.18 (very dark)
        const newS = Math.max(minSat, Math.min(s * satMultiplier, maxSat));

        // Convert HSL back to RGB
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };

        let newR, newG, newB;
        if (newS === 0) {
            newR = newG = newB = newL;
        } else {
            const q = newL < 0.5 ? newL * (1 + newS) : newL + newS - newL * newS;
            const p = 2 * newL - q;
            newR = hue2rgb(p, q, h + 1 / 3);
            newG = hue2rgb(p, q, h);
            newB = hue2rgb(p, q, h - 1 / 3);
        }

        return `#${Math.round(newR * 255)
            .toString(16)
            .padStart(2, '0')}${Math.round(newG * 255)
            .toString(16)
            .padStart(2, '0')}${Math.round(newB * 255)
            .toString(16)
            .padStart(2, '0')}`;
    }

    /**
     * Calculate a LIGHT ton-sur-ton color (for QR code background).
     * Always produces an extra light color regardless of background luminance.
     * @param {string} bgColor - Background color in hex format
     * @param {number} intensity - Intensity level (10-100), default 45
     * @returns {string} Calculated light color in hex format
     */
    function calculateTonSurTonLight(bgColor, intensity = 45) {
        // Parse hex color
        let hex = (bgColor || '#000000').replace('#', '');
        if (hex.length === 3) {
            hex = hex
                .split('')
                .map(c => c + c)
                .join('');
        }
        const r = parseInt(hex.substr(0, 2), 16) || 0;
        const g = parseInt(hex.substr(2, 2), 16) || 0;
        const b = parseInt(hex.substr(4, 2), 16) || 0;

        // Convert to HSL
        const rNorm = r / 255;
        const gNorm = g / 255;
        const bNorm = b / 255;
        const max = Math.max(rNorm, gNorm, bNorm);
        const min = Math.min(rNorm, gNorm, bNorm);
        let h = 0;
        let s = 0;

        if (max !== min) {
            const d = max - min;
            s = (max + min) / 2 > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case rNorm:
                    h = ((gNorm - bNorm) / d + (gNorm < bNorm ? 6 : 0)) / 6;
                    break;
                case gNorm:
                    h = ((bNorm - rNorm) / d + 2) / 6;
                    break;
                case bNorm:
                    h = ((rNorm - gNorm) / d + 4) / 6;
                    break;
            }
        }

        // Normalize intensity to 0-1 range (10 = 0, 100 = 1)
        const intensityNorm = (intensity - 10) / 90;

        // Calculate saturation - subtle tint for light background
        const minSat = 0.08 + intensityNorm * 0.2; // 0.08 to 0.28
        const maxSat = 0.15 + intensityNorm * 0.25; // 0.15 to 0.40
        const satMultiplier = 0.25 + intensityNorm * 0.45;

        // Extra light lightness for QR code background - needs good contrast
        const lightAdjust = intensityNorm * 0.08; // Less adjustment = stays lighter
        const newL = 0.95 - lightAdjust; // 0.95 to 0.87 (very light)
        const newS = Math.max(minSat, Math.min(s * satMultiplier, maxSat));

        // Convert HSL back to RGB
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };

        let newR, newG, newB;
        if (newS === 0) {
            newR = newG = newB = newL;
        } else {
            const q = newL < 0.5 ? newL * (1 + newS) : newL + newS - newL * newS;
            const p = 2 * newL - q;
            newR = hue2rgb(p, q, h + 1 / 3);
            newG = hue2rgb(p, q, h);
            newB = hue2rgb(p, q, h - 1 / 3);
        }

        return `#${Math.round(newR * 255)
            .toString(16)
            .padStart(2, '0')}${Math.round(newG * 255)
            .toString(16)
            .padStart(2, '0')}${Math.round(newB * 255)
            .toString(16)
            .padStart(2, '0')}`;
    }

    function applyTypographySettings() {
        const root = document.documentElement;

        // Font family mapping for header/footer
        const fontMap = {
            system: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
            cinematic: '"Bebas Neue", "Impact", sans-serif',
            classic: '"Playfair Display", Georgia, serif',
            modern: '"Montserrat", "Helvetica Neue", sans-serif',
            elegant: '"Cormorant Garamond", "Times New Roman", serif',
            marquee: '"Broadway", "Impact", fantasy',
            retro: '"Press Start 2P", "Courier New", monospace',
            neon: '"Tilt Neon", "Impact", sans-serif',
            scifi: '"Space Grotesk", "Helvetica Neue", sans-serif',
            poster: '"Oswald", "Impact", sans-serif',
            epic: '"Cinzel", "Times New Roman", serif',
            bold: '"Lilita One", "Impact", sans-serif',
        };

        // Header typography
        const headerTypo = cinemaConfig.header?.typography || {};
        root.style.setProperty(
            '--header-font-family',
            fontMap[headerTypo.fontFamily] || fontMap.cinematic
        );

        // Footer typography
        const footerTypo = cinemaConfig.footer?.typography || {};
        root.style.setProperty(
            '--footer-font-family',
            fontMap[footerTypo.fontFamily] || fontMap.system
        );

        // Metadata opacity from metadata settings
        const meta = cinemaConfig.metadata || {};
        root.style.setProperty(
            '--cinema-metadata-opacity',
            ((meta.opacity ?? 80) / 100).toFixed(2)
        );

        // Shadow presets for header
        const shadowMap = {
            none: 'none',
            subtle: '0 2px 4px rgba(0,0,0,0.5)',
            dramatic: '0 4px 8px rgba(0,0,0,0.8), 0 8px 16px rgba(0,0,0,0.4)',
            neon: '0 0 10px currentColor, 0 0 20px currentColor, 0 0 40px currentColor',
            glow: '0 0 15px rgba(255,255,255,0.5), 0 0 30px rgba(255,255,255,0.3)',
        };
        root.style.setProperty('--header-shadow', shadowMap[headerTypo.shadow] || shadowMap.subtle);
        root.style.setProperty('--footer-shadow', shadowMap[footerTypo.shadow] || 'none');

        log('Typography settings applied', { header: headerTypo, footer: footerTypo });
    }

    // ===== Create Darker Color Variant =====
    function createDarkerColor(hexColor) {
        // Parse hex color
        const hex = hexColor.replace('#', '');
        const r = Math.max(0, Math.round(parseInt(hex.substring(0, 2), 16) * 0.4));
        const g = Math.max(0, Math.round(parseInt(hex.substring(2, 4), 16) * 0.4));
        const b = Math.max(0, Math.round(parseInt(hex.substring(4, 6), 16) * 0.4));
        return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
    }

    // ===== Create Ton-sur-ton Frame Color =====
    // Creates a frame color based on the dominant color of the poster
    // Light variant: brightens and desaturates slightly for a subtle frame
    // Dark variant: darkens and desaturates for a subtle shadow effect
    function createTonSurTonColor(hexColor, variant = 'light') {
        const hex = hexColor.replace('#', '');
        let r = parseInt(hex.substring(0, 2), 16);
        let g = parseInt(hex.substring(2, 4), 16);
        let b = parseInt(hex.substring(4, 6), 16);

        if (variant === 'light') {
            // Lighten: move 40% toward white, slight desaturation
            r = Math.min(255, Math.round(r + (255 - r) * 0.4));
            g = Math.min(255, Math.round(g + (255 - g) * 0.4));
            b = Math.min(255, Math.round(b + (255 - b) * 0.4));
        } else {
            // Darken: move 50% toward black
            r = Math.round(r * 0.5);
            g = Math.round(g * 0.5);
            b = Math.round(b * 0.5);
        }

        return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
    }

    // ===== Update Frame Color for Ton-sur-ton =====
    // Called after dominantColor is extracted to update frame color dynamically
    function updateTonSurTonFrameColor(dominantColor) {
        const poster = cinemaConfig.poster;
        if (!poster.frameColorMode || poster.frameColorMode === 'custom') {
            return; // Use custom color, no update needed
        }

        const variant = poster.frameColorMode === 'tonSurTonLight' ? 'light' : 'dark';
        const tonSurTonColor = createTonSurTonColor(dominantColor, variant);
        setFrameColor(tonSurTonColor);
        log('Ton-sur-ton frame color applied:', {
            variant,
            dominantColor,
            frameColor: tonSurTonColor,
        });
    }

    // ===== The blurred background =====
    const softPictures = new Map(); // The last few, also the one of the poster that comes next

    const pictureFilter = blur => {
        const { overlay } = cinemaConfig.poster || {};
        if (overlay === 'monochrome') return `grayscale(1) ${blur} brightness(0.4)`;
        if (overlay === 'vintage') return `grayscale(1) ${blur} contrast(1.1) brightness(0.35)`;
        return `${blur} brightness(0.4)`;
    };

    /**
     * The poster as a blurred background, small, because a blur has no detail. Resolves to '' when
     * the browser cannot do that; then the stylesheet blurs the poster itself.
     */
    function softPicture(posterUrl) {
        const key = [
            posterUrl,
            window.innerWidth,
            window.innerHeight,
            pictureFilter(softness()),
        ].join();
        const picture = softPictures.get(key) || makeSoftPicture(posterUrl);
        softPictures.delete(key);
        softPictures.set(key, picture);
        if (softPictures.size > 4) softPictures.delete(softPictures.keys().next().value);
        return picture;
    }
    const softness = () => cinemaConfig.background.blurAmount ?? 20;

    async function makeSoftPicture(posterUrl) {
        const blurAmount = softness();
        const { innerWidth: w, innerHeight: h } = window;
        if (!(blurAmount > 0) || !(w > 0) || !(h > 0)) return '';
        try {
            // At least three pixels of blur, or it shows that the picture is small
            const width = Math.round(Math.min(960, Math.max(160, (3 * w * 1.1) / blurAmount)));
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = Math.max(1, Math.round((width * h) / w));
            const ctx = canvas.getContext('2d');
            if (!('filter' in ctx)) return '';
            const img = new Image();
            img.src = posterUrl;
            await img.decode();
            // As background-size: cover
            const scale = Math.max(
                canvas.width / img.naturalWidth,
                canvas.height / img.naturalHeight
            );
            const size = [img.naturalWidth * scale, img.naturalHeight * scale];
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.filter = pictureFilter(`blur(${(blurAmount * width) / (w * 1.1)}px)`);
            ctx.drawImage(
                img,
                (canvas.width - size[0]) / 2,
                (canvas.height - size[1]) / 2,
                ...size
            );
            // Not toBlob: that waits for a moment without work, for seconds on a TV with a trailer
            return canvas.toDataURL();
        } catch (_) {
            return '';
        }
    }

    const DRAW_TIME = 120;

    /** Keeps a copy of what is on the screen on top of what comes, and lets it fade away */
    function copyOf(poster) {
        const look = getComputedStyle(poster);
        const copy = document.createElement('div');
        const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = poster;
        copy.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
        for (const name of [
            'backgroundImage',
            'backgroundSize',
            'backgroundPosition',
            'backgroundRepeat',
            'backgroundColor',
            'border',
            'borderRadius',
            'boxShadow',
            'filter',
        ])
            copy.style[name] = look[name];
        return copy;
    }

    /**
     * The transitions that show the new poster in another shape than its own: a circle that opens
     * (lensIris, and ripple with rings around it) or pieces that fly in (shatter). They are made of
     * layers that only move and fade, which every TV does without a hitch.
     */
    function openShape(transition) {
        document.querySelectorAll('.cinema-shape').forEach(old => old.remove());
        const poster = document.getElementById('poster');
        if (!['ripple', 'lensIris', 'shatter'].includes(transition) || !poster?.animate) return;
        if (prefersReducedMotion()) return;
        const duration = (Number(cinemaConfig.poster?.transitionDuration) || 1.5) * 1000;
        const { offsetWidth: w, offsetHeight: h } = poster;
        const holder = copyOf(poster);
        const make = (parent, css, className = '') => {
            const el = document.createElement('div');
            el.className = className;
            el.style.cssText = css;
            return parent.appendChild(el);
        };
        // The filter once for the whole, and in it copies of the poster without it
        const picture = holder.cloneNode();
        Object.assign(picture.style, { filter: 'none', boxShadow: 'none', left: 0, top: 0 });
        const { left, top, filter } = holder.style;
        holder.style.cssText = `left:${left};top:${top};width:${w}px;height:${h}px;filter:${filter}`;
        holder.className = 'cinema-shape';

        if (transition === 'shatter') {
            const columns = 3;
            const rows = 5;
            const [cw, ch] = [w / columns, h / rows];
            for (let i = 0; i < columns * rows * 2; i++) {
                const column = (i >> 1) % columns;
                const row = Math.floor((i >> 1) / columns);
                const [x, y] = [column * cw, row * ch];
                const piece = make(
                    holder,
                    `left:${x}px;top:${y}px;width:${cw}px;height:${ch}px;will-change:transform,opacity`
                );
                // Half of the rectangle, a hair larger so that no line shows between the pieces
                const isUpper = i % 2 === 0;
                const half = isUpper ? '-1% -1%,102% -1%,-1% 102%' : '101% -2%,101% 101%,-2% 101%';
                const cut = make(piece, `inset:0;clip-path:polygon(${half})`);
                const part = cut.appendChild(picture.cloneNode());
                part.style.left = `${-x}px`;
                part.style.top = `${-y}px`;
                // From outside to where it belongs; what is nearest to the middle comes first
                const dx = x + cw * (isUpper ? 0.33 : 0.66) - w / 2;
                const dy = y + ch * (isUpper ? 0.33 : 0.66) - h / 2;
                const turn = () => Math.round((Math.random() - 0.5) * 220);
                const away =
                    `perspective(${2 * h}px) translate3d(${dx * 0.9}px,${dy * 0.55}px,${h * 0.35}px) ` +
                    `rotateX(${turn()}deg) rotateY(${turn()}deg) rotate(${turn() / 3}deg)`;
                piece.animate(
                    [
                        { transform: away, opacity: 0 },
                        { opacity: 1, offset: 0.45 },
                        { transform: `perspective(${2 * h}px)`, opacity: 1 },
                    ],
                    {
                        duration: duration * 0.62,
                        delay: (Math.hypot(dx, dy) / Math.hypot(w, h)) * duration * 0.36,
                        easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
                        fill: 'both',
                    }
                );
            }
        } else {
            const size = Math.hypot(w, h) * 1.02;
            const place = `left:${(w - size) / 2}px;top:${(h - size) / 2}px;width:${size}px;height:${size}px;will-change:transform`;
            const lens = make(holder, place, 'cinema-shape-lens');
            const inside = lens.appendChild(picture);
            Object.assign(inside.style, {
                left: `${(size - w) / 2}px`,
                top: `${(size - h) / 2}px`,
                willChange: 'transform',
            });
            // The circle grows and the picture in it shrinks as much, so that it stands still. In
            // small steps, as between two of them the one is not exactly the opposite of the other.
            const steps = [];
            for (let scale = 0.02; scale < 1; scale *= 1.1) steps.push(scale);
            steps.push(1);
            const when = scale => 1 - Math.pow(1 - (scale - 0.02) / 0.98, 1 / 2);
            const grow = of =>
                steps.map(scale => ({ transform: `scale(${of(scale)})`, offset: when(scale) }));
            const timing = { duration: duration * 0.9, fill: 'both' };
            lens.animate(
                grow(scale => scale),
                timing
            );
            inside.animate(
                grow(scale => 1 / scale),
                timing
            );
            if (transition === 'ripple')
                for (const delay of [0, 0.14, 0.28])
                    make(holder, place, 'cinema-shape-ring').animate(
                        [
                            { transform: 'scale(0.02)', opacity: 0.9 },
                            { transform: 'scale(1)', opacity: 0 },
                        ],
                        {
                            duration: duration * 0.72,
                            delay: delay * duration,
                            easing: 'cubic-bezier(0.2, 0.6, 0.4, 1)',
                            fill: 'both',
                        }
                    );
        }
        poster.parentElement.appendChild(holder);
        // Later than its movement, which can wait a moment (startWhenDrawn)
        setTimeout(() => holder.remove(), duration + 600);
    }

    /**
     * A TV needs a tenth of a second to bring new pictures to its graphics chip. Movement that
     * already runs then begins with a jump, so it waits at its first frame until that is done.
     */
    async function startWhenDrawn() {
        const waiting = (document.getAnimations?.() || []).filter(
            one =>
                one.playState === 'running' &&
                !one.currentTime &&
                Number.isFinite(one.effect?.getComputedTiming().endTime)
        );
        waiting.forEach(one => one.pause());
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        await Promise.race([frame().then(frame), pause(300)]);
        await pause(DRAW_TIME);
        waiting.forEach(one => one.playState === 'paused' && one.play());
    }

    function leaveBehind() {
        document.querySelectorAll('.cinema-leaving, .cinema-shape').forEach(old => old.remove());
        if (prefersReducedMotion()) return;
        const fade = (copy, parent, before) => {
            copy.removeAttribute('id');
            copy.classList.add('cinema-leaving');
            copy.addEventListener('animationend', () => copy.remove());
            parent.insertBefore(copy, before);
        };
        const { body } = document;
        if (body.classList.contains('cinema-bg-soft')) {
            const copy = document.createElement('div');
            copy.className = 'cinema-bg-before';
            copy.style.backgroundImage = body.style.getPropertyValue('--cinema-soft-url');
            fade(copy, body, body.firstChild);
        }
        const poster = document.getElementById('poster');
        if (poster?.style.backgroundImage && poster.style.backgroundImage !== 'none') {
            const copy = copyOf(poster);
            copy.style.zIndex = 0;
            fade(copy, poster.parentElement, poster);
        }
        if (ambilightEl) {
            const copy = ambilightEl.cloneNode();
            const color = document.documentElement.style.getPropertyValue('--ambilight-color');
            copy.style.setProperty('--ambilight-color', color);
            fade(copy, body, ambilightEl);
            ambilightEl.animate?.([{ opacity: 0 }, {}], { duration: 900, easing: 'ease-out' });
        }
    }

    // ===== Extract Dominant Color from Image =====
    const posterColors = new Map(); // The last few, also the one of the poster that comes next
    function extractDominantColor(imageUrl) {
        const color = posterColors.get(imageUrl) || readDominantColor(imageUrl);
        posterColors.delete(imageUrl);
        posterColors.set(imageUrl, color);
        if (posterColors.size > 4) posterColors.delete(posterColors.keys().next().value);
        return color;
    }
    function readDominantColor(imageUrl) {
        return new Promise(resolve => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
                try {
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');
                    // Sample a small area for performance
                    canvas.width = 50;
                    canvas.height = 75;
                    ctx.drawImage(img, 0, 0, 50, 75);
                    const data = ctx.getImageData(0, 0, 50, 75).data;

                    // Calculate average color
                    let r = 0,
                        g = 0,
                        b = 0,
                        count = 0;
                    for (let i = 0; i < data.length; i += 4) {
                        // Skip very dark and very light pixels
                        const brightness = (data[i] + data[i + 1] + data[i + 2]) / 3;
                        if (brightness > 30 && brightness < 220) {
                            r += data[i];
                            g += data[i + 1];
                            b += data[i + 2];
                            count++;
                        }
                    }

                    if (count > 0) {
                        r = Math.round(r / count);
                        g = Math.round(g / count);
                        b = Math.round(b / count);
                        const hex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
                        resolve(hex);
                    } else {
                        resolve('#2a2a4a'); // Default fallback
                    }
                } catch (e) {
                    resolve('#2a2a4a'); // CORS or other error
                }
            };
            img.onerror = () => resolve('#2a2a4a');
            // Never let a hanging image block the display update
            setTimeout(() => resolve('#2a2a4a'), 10000);
            img.src = imageUrl;
        });
    }

    // ===== Starfield Background Manager =====
    // Every layer is drawn once. It twinkles and drifts by fading and moving as a whole, each layer
    // in its own time, which leaves a TV its hands free for the posters.
    const STAR_LAYERS = 4;
    let starfield = null;

    function manageStarfield(enabled) {
        if (enabled && !starfield) {
            starfield = document.createElement('div');
            starfield.id = 'cinema-starfield';
            for (let i = 0; i < STAR_LAYERS; i++)
                starfield.append(document.createElement('canvas'));
            document.body.insertBefore(starfield, document.body.firstChild);
            window.addEventListener('resize', drawStars);
            drawStars();
        } else if (!enabled && starfield) {
            window.removeEventListener('resize', drawStars);
            starfield.remove();
            starfield = null;
        }
    }

    function drawStars() {
        // No more pixels and stars than on a 1920x1080 screen: a TV cannot keep up at 4K
        const { innerWidth: w, innerHeight: h } = window;
        const scale = Math.min(window.devicePixelRatio || 1, Math.sqrt((1920 * 1080) / (w * h)));
        for (const canvas of starfield.children) {
            canvas.width = Math.round(w * scale);
            canvas.height = Math.round(h * scale * 1.06); // As high as in the CSS: it drifts
            const ctx = canvas.getContext('2d');
            if (!ctx) continue;
            const count = (canvas.width * canvas.height) / 4000 / STAR_LAYERS;
            for (let i = 0; i < count; i++) {
                const [x, y] = [Math.random() * canvas.width, Math.random() * canvas.height];
                const radius = Math.random() * 1.5 + 0.5;
                const tint = ['255, 255, 255', '255, 255, 255', '196, 216, 255', '255, 226, 190'][
                    i % 4
                ];
                const alpha = Math.random() * 0.8 + 0.2;
                // One in twelve is near: it has a soft shine around it
                if (i % 12 === 0) {
                    const shine = ctx.createRadialGradient(x, y, 0, x, y, radius * 7);
                    shine.addColorStop(0, `rgba(${tint}, ${alpha * 0.45})`);
                    shine.addColorStop(1, `rgba(${tint}, 0)`);
                    ctx.fillStyle = shine;
                    ctx.fillRect(x - radius * 7, y - radius * 7, radius * 14, radius * 14);
                }
                ctx.beginPath();
                ctx.arc(x, y, radius, 0, Math.PI * 2);
                ctx.fillStyle = `rgba(${tint}, ${alpha})`;
                ctx.fill();
            }
        }
    }

    // ===== Background Settings =====
    let backgroundToken = 0;
    async function applyBackgroundSettings(media, opts = {}) {
        const token = ++backgroundToken;
        const root = document.documentElement;
        const bg = cinemaConfig.background;

        // Apply background mode class
        document.body.classList.remove(
            'cinema-bg-solid',
            'cinema-bg-blurred',
            'cinema-bg-gradient',
            'cinema-bg-ambient',
            'cinema-bg-spotlight',
            'cinema-bg-starfield',
            'cinema-bg-curtain'
        );
        document.body.classList.add(`cinema-bg-${bg.mode}`);

        // Create/manage starfield canvas for that mode
        manageStarfield(bg.mode === 'starfield');

        // Set CSS variables (use rem for 4K scaling)
        root.style.setProperty('--cinema-bg-color', bg.solidColor);
        root.style.setProperty('--cinema-bg-blur', `${bg.blurAmount / 16}rem`);

        // Track effective background color for ton-sur-ton
        // Start with solid color as default. These backgrounds are dark, whatever color is stored
        effectiveBgColor = ['spotlight', 'starfield', 'curtain'].includes(bg.mode)
            ? '#000000'
            : bg.solidColor || '#000000';

        // Check if ton-sur-ton frame color is enabled
        const needsTonSurTon =
            cinemaConfig.poster.frameColorMode && cinemaConfig.poster.frameColorMode !== 'custom';

        // If ton-sur-ton frame color is enabled, set an immediate non-custom frame color based on
        // the current effective background, so we never flash the custom color at boot.
        if (needsTonSurTon) {
            const mode = cinemaConfig.poster.frameColorMode;
            const variant = mode === 'tonSurTonLight' ? 'light' : 'dark';
            const base =
                typeof effectiveBgColor === 'string' && /^#?[0-9a-fA-F]{6}$/.test(effectiveBgColor)
                    ? effectiveBgColor
                    : '#000000';
            setFrameColor(createTonSurTonColor(base, variant));
        }

        // Set poster URL for blurred background
        if (media) {
            const posterUrl =
                media.posterUrl ||
                media.poster_path ||
                media.thumbnailUrl ||
                media.thumbnail_url ||
                '';
            if (!posterUrl) forgetPosterColors();
            else {
                const screenUrl = posterForScreen(posterUrl);
                root.style.setProperty('--cinema-poster-url', cssUrl(screenUrl));
                if (bg.mode === 'blurred') {
                    const soft = await softPicture(screenUrl);
                    if (token !== backgroundToken) return;
                    document.body.style.setProperty('--cinema-soft-url', soft && cssUrl(soft));
                    document.body.classList.toggle('cinema-bg-soft', !!soft);
                }

                // Extract dominant color if not provided
                // Also extract if ton-sur-ton is enabled (for frame color)
                let dominantColor = media.dominantColor;
                if (
                    !dominantColor &&
                    (bg.mode === 'gradient' ||
                        bg.mode === 'ambient' ||
                        bg.mode === 'blurred' ||
                        needsTonSurTon ||
                        cinemaConfig.ambilight.enabled ||
                        timelineUsesPosterColor())
                ) {
                    // Prefer sampling a low-res thumbnail when available for faster stabilization.
                    // This reduces the brief "background/color then correct" flash on first paint.
                    const sampleUrl = opts.samplePosterUrl || posterUrl;
                    dominantColor = await extractDominantColor(sampleUrl);
                    // A newer poster or setting has already updated the background
                    if (token !== backgroundToken) return;
                    log('Extracted dominant color:', dominantColor);
                }
                dominantColor = dominantColor || '#4a4a7a';

                // Update effective background color for dynamic modes
                if (bg.mode === 'gradient' || bg.mode === 'ambient' || bg.mode === 'blurred') {
                    effectiveBgColor = dominantColor;
                }

                // Set gradient/ambient colors - create a darker variant for smooth gradient
                root.style.setProperty('--cinema-ambient-color', dominantColor);
                root.style.setProperty('--ambilight-color', dominantColor);
                // Create darker variant of the color
                const darkerColor = createDarkerColor(dominantColor);
                root.style.setProperty('--cinema-ambient-color-dark', darkerColor);
                root.style.setProperty('--cinema-gradient-start', '#0f0f0f');
                root.style.setProperty('--cinema-gradient-mid', dominantColor);
                root.style.setProperty('--cinema-gradient-end', '#0f0f0f');

                // Update ton-sur-ton frame color if enabled
                if (needsTonSurTon) {
                    updateTonSurTonFrameColor(dominantColor);
                }

                // Update timeline border auto color
                updateTimelineBorderAutoColor(dominantColor);
            }
        }

        // Vignette presets
        const vignetteMap = {
            none: 'none',
            subtle: 'radial-gradient(ellipse at center, transparent 50%, rgba(0,0,0,0.4) 100%)',
            dramatic: 'radial-gradient(ellipse at center, transparent 30%, rgba(0,0,0,0.8) 100%)',
        };
        root.style.setProperty('--cinema-vignette', vignetteMap[bg.vignette] || vignetteMap.subtle);
        if (!vignetteEl) {
            vignetteEl = document.createElement('div');
            vignetteEl.className = 'cinema-vignette';
            document.body.appendChild(vignetteEl);
        }

        // The frame lines have to stand out against the new background
        setFrameColor();

        log('Background settings applied', { ...bg, effectiveBgColor });
    }

    /** Without a poster the background has nothing of the title before it */
    function forgetPosterColors() {
        document.body.classList.remove('cinema-bg-soft');
        [
            '--cinema-poster-url',
            '--cinema-ambient-color',
            '--cinema-ambient-color-dark',
            '--cinema-gradient-mid',
            '--ambilight-color',
        ].forEach(name => document.documentElement.style.removeProperty(name));
    }

    // ===== Transition Selection =====
    // All available transitions
    const LEGACY_TRANSITION_MAP = {
        zoomIn: 'dollyIn',
        spotlight: 'lensIris',
        rackFocus: 'cinematic',
        lightSweep: 'lightFlare',
        smokeFade: 'fade',
    };
    const mapTransition = t => (LEGACY_TRANSITION_MAP[t] ? LEGACY_TRANSITION_MAP[t] : t);

    const ALL_TRANSITIONS = [
        'fade',
        'slideUp',
        'cinematic',
        'lightFlare',
        'shatter',
        'unfold',
        'swing',
        'ripple',
        'curtainReveal',
        'filmGate',
        'projectorFlicker',
        'parallaxFloat',
        'dollyIn',
        'splitFlap',
        'lensIris',
    ];

    // Genre to transition mapping for smart mode
    const GENRE_TRANSITION_MAP = {
        action: ['shatter', 'swing', 'dollyIn', 'filmGate'],
        adventure: ['unfold', 'slideUp', 'dollyIn', 'parallaxFloat'],
        thriller: ['lensIris', 'shatter', 'cinematic', 'projectorFlicker'],
        horror: ['shatter', 'lensIris', 'ripple', 'projectorFlicker'],
        comedy: ['swing', 'slideUp', 'fade', 'splitFlap'],
        romance: ['fade', 'lightFlare', 'unfold', 'lensIris', 'dollyIn'],
        drama: ['cinematic', 'fade', 'lensIris', 'dollyIn', 'unfold'],
        documentary: ['fade', 'slideUp', 'cinematic', 'filmGate'],
        animation: ['swing', 'ripple', 'dollyIn', 'splitFlap'],
        fantasy: ['lightFlare', 'unfold', 'ripple', 'lensIris'],
        'sci-fi': ['lightFlare', 'shatter', 'ripple', 'lensIris', 'filmGate'],
        'science fiction': ['lightFlare', 'shatter', 'ripple', 'lensIris', 'filmGate'],
        mystery: ['lensIris', 'cinematic', 'fade', 'filmGate'],
        crime: ['lensIris', 'shatter', 'cinematic', 'filmGate'],
        family: ['fade', 'slideUp', 'swing', 'curtainReveal'],
        music: ['ripple', 'lightFlare', 'swing', 'projectorFlicker'],
        war: ['shatter', 'cinematic', 'lensIris', 'filmGate'],
        western: ['unfold', 'slideUp', 'cinematic', 'curtainReveal'],
        history: ['unfold', 'fade', 'cinematic', 'filmGate'],
    };

    // Once the poster is there its transition is over, so that the poster gets its own look back,
    // such as the pulse of the neon edge
    document.addEventListener('animationend', event => {
        if (event.target?.id !== 'poster' || event.pseudoElement) return;
        if (!String(event.animationName).startsWith('cinema')) return;
        ALL_TRANSITIONS.forEach(t => document.body.classList.remove(`cinema-anim-${t}`));
    });

    /**
     * Select the next transition based on the configured selection mode.
     * @param {Object} media - Current media object (for smart mode genre matching)
     * @returns {string} - The selected transition name
     */
    function selectTransition(media = null) {
        const transitions = cinemaConfig.poster?.cinematicTransitions || {};
        const mode = transitions.selectionMode || 'random';
        const enabledTransitions = (transitions.enabledTransitions || ['fade']).map(t =>
            mapTransition(t)
        );
        const singleTransition = mapTransition(transitions.singleTransition || 'fade');

        // Filter to only include valid transitions
        const validTransitions = enabledTransitions.filter(t => ALL_TRANSITIONS.includes(t));
        if (validTransitions.length === 0) {
            return 'fade'; // Fallback
        }

        switch (mode) {
            case 'single':
                // Use the specified single transition
                return ALL_TRANSITIONS.includes(singleTransition)
                    ? singleTransition
                    : validTransitions[0] || 'fade';

            case 'sequential': {
                // Cycle through enabled transitions in order
                const transition =
                    validTransitions[sequentialTransitionIndex % validTransitions.length];
                sequentialTransitionIndex++;
                return transition;
            }

            case 'smart':
                // Match transition to media genre
                if (media && media.genres && Array.isArray(media.genres)) {
                    const genre = (media.genres[0] || '').toLowerCase();
                    const genreTransitions = GENRE_TRANSITION_MAP[genre] || [];
                    // Find first genre-appropriate transition that's enabled
                    for (const t of genreTransitions) {
                        if (validTransitions.includes(t)) {
                            return t;
                        }
                    }
                }
                // Fallback to random if no genre match
                return validTransitions[Math.floor(Math.random() * validTransitions.length)];

            case 'random':
            default:
                // Random selection from enabled transitions
                return validTransitions[Math.floor(Math.random() * validTransitions.length)];
        }
    }

    // ===== Poster Settings =====
    function parseHex(color) {
        const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(color || ''));
        return match ? match.slice(1).map(part => parseInt(part, 16)) : null;
    }

    // WCAG contrast ratio between two [r, g, b] colors
    function contrastRatio(a, b) {
        const luminance = rgb => {
            const [r, g, bl] = rgb.map(v => {
                const c = v / 255;
                return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        };
        const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (high + 0.05) / (low + 0.05);
    }

    // Mix towards white (or black on a light background) until the color stands out
    function withContrast(rgb, background, minimum) {
        const end = contrastRatio(background, [255, 255, 255]) > 4.5 ? 255 : 0;
        let result = rgb;
        for (let i = 1; i <= 10 && contrastRatio(result, background) < minimum; i++) {
            result = rgb.map(v => Math.round(v + ((end - v) * i) / 10));
        }
        return result;
    }

    // A bright version of the frame color for the neon style. A dark gray has no color to glow
    // in, and becomes the classic neon blue.
    function neonColor(rgb) {
        const max = Math.max(...rgb);
        const min = Math.min(...rgb);
        if (max >= 200) return rgb;
        if (max - min < 24) return [41, 217, 255];
        return rgb.map(v => Math.round(40 + ((v - min) / (max - min)) * 215));
    }

    let frameColor = '#333333';
    function setFrameColor(color) {
        frameColor = color || frameColor;
        const root = document.documentElement;
        root.style.setProperty('--cinema-frame-color', frameColor);

        const rgb = parseHex(frameColor);
        if (!rgb) return;
        const line = withContrast(rgb, parseHex(effectiveBgColor) || [0, 0, 0], 3);
        const neon = neonColor(rgb);
        root.style.setProperty('--cinema-line-color', `rgb(${line.join(', ')})`);
        root.style.setProperty('--cinema-neon-color', `rgb(${neon.join(', ')})`);
        root.style.setProperty('--cinema-neon-glow', `rgba(${neon.join(', ')}, 0.5)`);
    }

    function applyPosterSettings() {
        const root = document.documentElement;
        const poster = cinemaConfig.poster;

        // Remove existing poster style classes
        document.body.classList.remove(
            'cinema-poster-fullBleed',
            'cinema-poster-framed',
            'cinema-poster-floating',
            'cinema-poster-polaroid',
            'cinema-poster-shadowBox',
            'cinema-poster-neon',
            'cinema-poster-doubleBorder',
            'cinema-poster-ornate'
        );
        const posterStyleClass = `cinema-poster-${poster.style}`;
        document.body.classList.add(posterStyleClass);

        // Remove existing overlay classes
        document.body.classList.remove(
            'cinema-overlay-none',
            'cinema-overlay-grain',
            'cinema-overlay-oldMovie',
            'cinema-overlay-vhs',
            'cinema-overlay-monochrome',
            'cinema-overlay-scanlines',
            'cinema-overlay-paper',
            'cinema-overlay-vintage'
        );
        if (poster.overlay && poster.overlay !== 'none') {
            document.body.classList.add(`cinema-overlay-${poster.overlay}`);
        }

        // NOTE: Do not apply a "bootstrap" transition class here.
        // Transitions are applied per-poster in updateCinemaDisplay(media), where we have real
        // media context (and can avoid a brief "wrong" animation on first paint).

        // Set CSS variables (use rem for 4K scaling)
        root.style.setProperty('--cinema-poster-transition', `${poster.transitionDuration}s`);

        // Frame color: if ton-sur-ton mode is enabled, never apply the stored custom color
        // (it may be the UI default like #CE06FF and causes a flash before ton-sur-ton is computed).
        const needsTonSurTon = poster.frameColorMode && poster.frameColorMode !== 'custom';
        let color = poster.frameColor;
        if (needsTonSurTon) {
            const variant = poster.frameColorMode === 'tonSurTonLight' ? 'light' : 'dark';
            const base =
                typeof effectiveBgColor === 'string' && /^#?[0-9a-fA-F]{6}$/.test(effectiveBgColor)
                    ? effectiveBgColor
                    : cinemaConfig.background?.solidColor;
            const safeBase =
                typeof base === 'string' && /^#?[0-9a-fA-F]{6}$/.test(base) ? base : '#000000';
            color = createTonSurTonColor(safeBase, variant);
        }
        setFrameColor(color);
        root.style.setProperty('--cinema-frame-width', `${poster.frameWidth / 16}rem`);

        log('Poster settings applied', poster);
    }

    // ===== Global Effects =====
    function applyGlobalEffects() {
        const root = document.documentElement;
        const effects = cinemaConfig.globalEffects;

        // Build the CSS filter string based on settings
        const filters = [];

        // Add contrast (default 100%)
        if (effects.contrast !== 100) {
            filters.push(`contrast(${effects.contrast / 100})`);
        }

        // Add brightness (default 100%)
        if (effects.brightness !== 100) {
            filters.push(`brightness(${effects.brightness / 100})`);
        }

        // Add color filter
        switch (effects.colorFilter) {
            case 'sepia':
                filters.push('sepia(0.6)');
                break;
            case 'cool':
                // Sepia on the rotated colors ends up as a blue tone, without shifting all hues
                filters.push('hue-rotate(180deg) sepia(0.4) hue-rotate(180deg) saturate(1.1)');
                break;
            case 'warm':
                filters.push('sepia(0.35) saturate(1.4)');
                break;
            case 'tint':
                // Tint is applied via a pseudo-element overlay, not filter
                root.style.setProperty('--cinema-tint-color', effects.tintColor);
                root.classList.add('cinema-tint-active');
                break;
            default:
                // 'none' - remove tint class if present
                root.classList.remove('cinema-tint-active');
                break;
        }

        // Remove tint class if not using tint filter
        if (effects.colorFilter !== 'tint') {
            root.classList.remove('cinema-tint-active');
        }

        document.body.classList.toggle('cinema-poster-only', posterOnly());

        // Apply combined filter to document
        const filterValue = filters.length > 0 ? filters.join(' ') : 'none';
        root.style.setProperty('--cinema-global-filter', filterValue);

        log('Global effects applied', effects);
    }

    // ===== Configuration Merging =====
    // Merge a full or partial cinema config into cinemaConfig
    const CONFIG_SECTIONS = [
        'header',
        'footer',
        'ambilight',
        'nowPlaying',
        'poster',
        'background',
        'metadata',
        'promotional',
        'globalEffects',
        'scenes',
    ];

    const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

    function mergeDeep(base, patch) {
        const out = { ...base };
        Object.keys(patch).forEach(key => {
            if (key === '__proto__') return;
            out[key] =
                isPlainObject(out[key]) && isPlainObject(patch[key])
                    ? mergeDeep(out[key], patch[key])
                    : patch[key];
        });
        return out;
    }

    function mergeCinemaConfig(config) {
        if (!config) return;
        if (config.orientation) {
            cinemaConfig.orientation = config.orientation;
        }
        if (config.rotationIntervalMinutes !== undefined) {
            cinemaConfig.rotationIntervalMinutes = config.rotationIntervalMinutes;
        }
        if (config.pinnedMediaKey !== undefined) {
            cinemaConfig.pinnedMediaKey = config.pinnedMediaKey || null;
        }
        if (config.titles !== undefined) {
            cinemaConfig.titles = config.titles;
        }
        CONFIG_SECTIONS.forEach(section => {
            if (isPlainObject(config[section])) {
                cinemaConfig[section] = mergeDeep(cinemaConfig[section] || {}, config[section]);
            }
        });
    }

    // ===== Initialize Cinema Mode =====
    function initCinemaMode(config) {
        log('Initializing cinema mode', config);

        // Merge provided config with defaults
        mergeCinemaConfig(config);

        // Apply cinema orientation and initial layout sizing
        applyCinemaOrientation(cinemaConfig.orientation);
        // Compute initial poster layout bands
        updatePosterLayout();

        // Apply new visual settings
        applyTypographySettings();
        applyBackgroundSettings(null); // No media yet at init
        applyPosterSettings();
        applyGlobalEffects(); // Apply global color filters

        // Create cinema UI elements
        // Skip initial header creation if ton-sur-ton is enabled - it will be created
        // in updateCinemaDisplay() with proper background colors from the poster
        // But still add the body class for layout purposes
        if (headerShown()) {
            document.body.classList.add('cinema-header-active');
        }
        if (!cinemaConfig.header?.typography?.tonSurTon) {
            createHeader({ restartEntranceAnimation: true });
        }
        createAmbilight();

        // Always fetch media queue for fallback scenarios
        // Even when Now Playing is enabled, we need the queue for when sessions end
        const apart = window.PosterramaCore?.apart;
        apart?.join({
            stays: () =>
                isPinned ||
                !!window.__posterramaPinned ||
                nowPlayingActive ||
                !!window.__posterramaPaused ||
                !(cinemaConfig.rotationIntervalMinutes > 0),
            every: () => (cinemaConfig.rotationIntervalMinutes || 0) * 60000,
            next: () => {
                showNextPoster();
                startRotation();
            },
        });
        const queuePromise = Promise.all([ensureMediaQueue(), apart?.ready()]);

        // Pinned poster (Cinema only) overrides both rotation and Now Playing
        const pinnedKey = cinemaConfig.pinnedMediaKey;
        if (pinnedKey) {
            applyConfigPin(pinnedKey);
        }

        // Initialize Now Playing if enabled (takes priority over rotation)
        debug('Now Playing check', {
            nowPlayingEnabled: cinemaConfig.nowPlaying?.enabled,
            rotationInterval: cinemaConfig.rotationIntervalMinutes,
        });

        if (!pinnedKey && cinemaConfig.nowPlaying?.enabled) {
            debug('Starting Now Playing mode');
            startNowPlaying();
        } else {
            debug('Now Playing disabled, setting up rotation');
            log('Now Playing disabled, checking rotation', {
                rotationInterval: cinemaConfig.rotationIntervalMinutes,
                nowPlayingEnabled: cinemaConfig.nowPlaying?.enabled,
            });
            // Show the first poster as soon as the queue has loaded. startRotation() does
            // nothing when the interval is 0, so then this one poster stays on screen.
            queuePromise.then(() => {
                // Settings can have changed while waiting for media
                if (cinemaConfig.pinnedMediaKey || cinemaConfig.nowPlaying?.enabled) return;
                if (!currentMedia) showNextPoster();
                startRotation();
            });
        }

        // Pick up library changes on displays that stay on for weeks
        if (window.PosterramaCore && window.PosterramaCore.startMediaRefresh) {
            window.PosterramaCore.startMediaRefresh(refreshMediaQueue);
        }

        log('Cinema mode initialized successfully');
        // Note: cinemaInitialized flag is set in showNextPoster() after first poster is displayed

        // Initialize D-pad / remote control keyboard handler
        initDpadControls();
    }

    // ===== Update Cinema Display =====
    async function updateCinemaDisplay(media) {
        const now = Date.now();
        const timeSinceLastUpdate = now - lastUpdateTime;
        updateCounter++;
        const updateId = updateCounter;
        window.PosterramaCore?.apart?.claim(media === NOTHING ? null : media);

        // Get call source from stack trace
        const stackLines = new Error().stack?.split('\n') || [];
        const callSource = stackLines
            .slice(2, 5)
            .map(line => {
                const match = line.match(/at\s+(\w+)/);
                return match ? match[1] : line.trim();
            })
            .join(' → ');

        debug(`Cinema Update #${updateId} UPDATE CALLED`, {
            title: media?.title,
            key: media?.key,
            timestamp: new Date().toISOString(),
            timeSinceLastUpdateMs: timeSinceLastUpdate,
            isUpdateInProgress,
            hasPendingUpdate: !!pendingUpdate,
            cinemaInitialized,
            nowPlayingActive,
            callSource,
        });

        // Prevent concurrent updates - if an update is in progress, queue this one
        if (isUpdateInProgress) {
            debug(`Cinema Update #${updateId} QUEUED (update in progress)`, {
                queuedTitle: media?.title,
                currentlyUpdating: currentMedia?.title,
            });
            pendingUpdate = media;
            if (posterWait) posterWait.abort();
            return;
        }

        // Set the lock
        isUpdateInProgress = true;
        lastUpdateTime = now;

        let shown = true;
        try {
            shown = (await performCinemaDisplayUpdate(media, updateId)) !== false;
            if (shown) skippedPosters = 0;
        } finally {
            // Release the lock
            isUpdateInProgress = false;

            // If there's a pending update, process it
            if (pendingUpdate) {
                const nextMedia = pendingUpdate;
                pendingUpdate = null;
                debug(`Cinema Update #${updateId} PROCESSING QUEUED UPDATE`, {
                    nextTitle: nextMedia?.title,
                    delayMs: 50,
                });
                // Use setTimeout to avoid deep call stacks
                setTimeout(() => updateCinemaDisplay(nextMedia), 50);
            } else if (!shown && ++skippedPosters <= 5) {
                // On to the next one. After five the server has a problem: wait for the usual moment.
                setTimeout(() => stepPoster(), 1000);
            } else if (!shown) {
                skippedPosters = 0;
                window.PosterramaCore?.apart?.claim(currentMedia); // That one stays
            }
        }
    }

    let skippedPosters = 0; // How many in a row could not be loaded
    let stepPoster = () => showNextPoster(); // The way the posters are going: forward or back

    let posterWait = null; // Stops waiting for a slow poster
    async function loadPoster(url) {
        posterWait = new AbortController();
        const timer = setTimeout(() => posterWait.abort(), 30000);
        try {
            return await window.PosterramaCore.loadImage(url, posterWait.signal);
        } finally {
            clearTimeout(timer);
        }
    }

    // The poster at the size it can get on this screen
    function posterForScreen(url) {
        const width = Math.min(window.innerWidth, window.innerHeight / 1.5);
        return window.PosterramaCore ? window.PosterramaCore.sizedImage(url, width) : url;
    }

    /** The card gets the shape of the picture. Something very wide or narrow stays inside it. */
    function setPictureShape({ naturalWidth: w, naturalHeight: h }) {
        const shape = w / h;
        const { style } = document.documentElement;
        if (shape >= 0.5 && shape <= 1.1) style.setProperty('--picture-shape', shape.toFixed(4));
        else style.removeProperty('--picture-shape');
    }

    /** What the background needs of a poster, which has to be loaded already */
    function prepareLook(media) {
        const url = posterForScreen(media.posterUrl);
        return Promise.all([
            media.dominantColor || extractDominantColor(url),
            cinemaConfig.background.mode === 'blurred' && softPicture(url),
            cinemaConfig.promotional?.qrCode?.enabled && quietCorner(media),
        ]);
    }

    // The next poster is ready before its turn, so that it also comes at once with the remote
    let nextTimer = null;
    function prepareNext() {
        clearTimeout(nextTimer);
        nextTimer = setTimeout(async () => {
            const next = mediaQueue[(currentMediaIndex + 1) % mediaQueue.length];
            if (!next?.posterUrl || nowPlayingActive || isPinned || pinnedByConfig) return;
            if (window.__posterramaPoweredOff || document.visibilityState !== 'visible') return;
            const loaded = await window.PosterramaCore?.loadImage(posterForScreen(next.posterUrl));
            if (loaded && !isUpdateInProgress) prepareLook(next);
        }, 3000);
    }

    let latestPosterToken = 0; // Identifies the poster on screen, to ignore late image loads

    /** A picture of the owner between the titles; what is behind it stays as it was */
    async function showOwnPoster(item) {
        const shown = await window.PosterramaCore.showOwnPoster(item, () => !pendingUpdate);
        if (!shown || pendingUpdate) return shown;
        updateScenes(null);
        createTrailerOverlay(null);
        window.__posterramaCurrentMediaId = item.id;
        window.__posterramaCurrentMedia = { ...item, mediaId: item.id };
        triggerLiveBeat();
        return true;
    }

    /** The title of something without a poster, as a poster of its own */
    function showTitleCard(media) {
        document.getElementById('poster-title')?.remove();
        const title = String(media?.title || '').trim();
        const poster = document.getElementById('poster');
        if (!title || !poster) return;
        const card = document.createElement('div');
        card.id = 'poster-title';
        const name = document.createElement('strong');
        name.textContent = title;
        // As large as the longest word and the number of lines leave room for
        const longest = Math.max(...title.split(/\s+/).map(word => word.length));
        const size = Math.min(0.17, 1.3 / longest, 1.05 / Math.sqrt(title.length));
        card.style.setProperty('--title-size', size.toFixed(3));
        card.appendChild(name);
        if (media.year) {
            const year = document.createElement('span');
            year.textContent = media.year;
            card.appendChild(year);
        }
        poster.appendChild(card);
    }

    /** The screen as it is before the first title */
    function clearDisplay() {
        latestPosterToken++;
        currentMedia = null;
        window.__posterramaCurrentMedia = null;
        window.__posterramaCurrentMediaId = null;
        window.PosterramaCore?.hideOwnPoster?.();
        const posterEl = document.getElementById('poster');
        if (posterEl) {
            posterEl.style.backgroundImage = '';
            posterEl.style.filter = '';
            posterEl.innerHTML = '';
        }
        forgetPosterColors();
        applyBackgroundSettings(null);
        if (headerShown()) createHeader({ restartEntranceAnimation: true });
        footerEl?.remove();
        footerEl = null;
        document.body.classList.remove('cinema-footer-active');
        updatePosterLayout();
        createQRCode(null);
        createRatingBadge(null);
        createAwardsBadge(null);
        createTrailerOverlay(null);
        updateScenes(null);
        triggerLiveBeat();
    }

    async function performCinemaDisplayUpdate(media, updateId = 0) {
        if (media?.ownPoster) return showOwnPoster(media);
        if (media === NOTHING) return clearDisplay();

        debug(`Cinema Update #${updateId} PERFORMING UPDATE`, {
            title: media?.title,
            key: media?.key,
        });

        // Keep the poster on screen until the next one has loaded
        const onScreen = document.getElementById('poster')?.style.backgroundImage;
        let loadedPoster = false;
        const picture = new Image();
        if (onScreen && media?.posterUrl) {
            loadedPoster = await loadPoster(posterForScreen(media.posterUrl));
            // Something else was asked for in the meantime
            if (pendingUpdate) return true;
            // Skip a poster that cannot be loaded, unless it has to be this one
            if (!loadedPoster && mediaQueue.includes(media) && !nowPlayingActive && !isPinned)
                return false;
            // Everything is made while nothing moves, so that the change itself runs smoothly
            if (loadedPoster) {
                picture.src = posterForScreen(media.posterUrl);
                await Promise.all([prepareLook(media), picture.decode?.().catch(() => {})]);
                if (pendingUpdate) return true;
                leaveBehind();
                if (picture.naturalWidth) setPictureShape(picture);
            }
        }

        log('Updating cinema display', media);

        // Mark initialization complete on first display update
        // This prevents bootstrap's mediaUpdated event from causing duplicate displays
        if (!cinemaInitialized) {
            cinemaInitialized = true;
            debug('First display update, initialization complete');
        }

        // Store current media for live config updates
        currentMedia = media;
        window.PosterramaCore?.hideOwnPoster?.();

        // Expose current media globally for device heartbeat system
        if (typeof window !== 'undefined' && media) {
            window.__posterramaCurrentMediaId = media.key ?? null;
            window.__posterramaCurrentMedia = {
                title: media.title,
                mediaId: media.key,
                type: media.type || 'movie',
                year: media.year,
                rating: media.rating || media.contentRating,
                posterUrl: media.posterUrl,
                backgroundUrl: media.backgroundUrl,
                thumbnailUrl: media.thumbnailUrl || media.posterUrl, // Fallback to posterUrl if no thumbnail
                runtime: media.runtime || Math.round(media.runtimeMs / 60000) || null,
                genres: media.genres,
                overview: media.overview,
                tagline: media.tagline,
                contentRating: media.contentRating,
            };

            // Track display for KPI dashboard (fire-and-forget, don't await)
            if (media.key && media.title && !window.appConfig?.isPublicSite) {
                fetch('/api/v1/metrics/track-display', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mediaId: media.key, title: media.title }),
                }).catch(() => {
                    /* ignore tracking errors */
                });
            }
        }

        const motionUrl = media?.motionPosterUrl || media?.motionUrl || null;

        // Ensure motion poster video element is created/removed as needed
        try {
            const posterHost = document.getElementById('poster');
            if (posterHost) {
                posterHost.style.position = posterHost.style.position || 'relative';
                let videoEl = document.getElementById('poster-video');
                if (motionUrl) {
                    if (!videoEl) {
                        videoEl = document.createElement('video');
                        videoEl.id = 'poster-video';
                        videoEl.muted = true;
                        videoEl.loop = true;
                        videoEl.autoplay = true;
                        videoEl.playsInline = true;
                        videoEl.preload = 'auto';
                        videoEl.style.cssText = `
                            position: absolute;
                            inset: 0;
                            width: 100%;
                            height: 100%;
                            object-fit: var(--poster-fit, contain); /* As the picture under it */
                            object-position: center;
                            border-radius: inherit;
                            z-index: 1;
                            pointer-events: none;
                            background: transparent;
                        `;
                        posterHost.appendChild(videoEl);
                    }

                    if (videoEl.src !== motionUrl) {
                        videoEl.src = motionUrl;
                    }
                    const p = videoEl.play();
                    if (p && typeof p.catch === 'function') {
                        p.catch(() => {
                            /* autoplay may be blocked; muted+inline should allow */
                        });
                    }
                } else if (videoEl) {
                    try {
                        videoEl.pause();
                    } catch (_) {
                        /* ignore */
                    }
                    videoEl.remove();
                }
            }
        } catch (_) {
            /* non-fatal */
        }

        // PROGRESSIVE LOADING: Show thumbnail first, then upgrade to full quality
        const posterEl = document.getElementById('poster');
        const posterToken = ++latestPosterToken;
        let posterSampleUrl = null;
        let startTransition = null;
        showTitleCard(media?.posterUrl || motionUrl ? null : media);
        if (posterEl && media && media.posterUrl) {
            const url = posterForScreen(media.posterUrl);

            // Select transition based on configured mode and apply it
            const selectedTransition = selectTransition(media);
            const animClass = `cinema-anim-${selectedTransition}`;
            startTransition = () => {
                document.body.classList.add(loadedPoster ? animClass : 'cinema-anim-fade');
                if (loadedPoster) openShape(selectedTransition);
            };
            document.body.classList.toggle('cinema-whole-picture', !!media.isWhole);

            // Remove all animation classes first
            ALL_TRANSITIONS.forEach(t => document.body.classList.remove(`cinema-anim-${t}`));
            // Force reflow to restart animation
            void posterEl.offsetWidth;
            if (!loadedPoster) startTransition();

            debug(`Cinema Update #${updateId} TRANSITION`, {
                title: media.title,
                transition: selectedTransition,
                mode: cinemaConfig.poster?.cinematicTransitions?.selectionMode,
                timestamp: new Date().toISOString(),
            });

            log('Applied cinematic transition', {
                selectedTransition,
                mode: cinemaConfig.poster?.cinematicTransitions?.selectionMode,
            });

            // An empty filter leaves the filter of the overlay effect (sepia, VHS, ...) in place
            // Show low-quality thumbnail immediately (skip blur when motion poster is active)
            const thumbUrl = media.posterUrl.includes('?')
                ? `${media.posterUrl}&quality=30&width=400`
                : `${media.posterUrl}?quality=30&width=400`;
            posterSampleUrl = loadedPoster ? url : thumbUrl;

            debug(`Cinema Update #${updateId} THUMBNAIL loading`, {
                url: thumbUrl,
                expectedSize: '400x600',
                title: media.title,
            });

            posterEl.style.backgroundImage = cssUrl(loadedPoster ? url : thumbUrl);
            if (!motionUrl && !loadedPoster) {
                posterEl.style.filter = 'blur(3px)';
                posterEl.style.transition = 'filter 0.5s ease-out';
            } else {
                posterEl.style.filter = '';
            }

            // Load full quality in background
            const fullImg = new Image();
            const loadStartTime = performance.now();

            fullImg.onload = () => {
                if (posterToken !== latestPosterToken) return;
                const loadTime = Math.round(performance.now() - loadStartTime);
                posterEl.style.backgroundImage = cssUrl(url);
                posterEl.style.filter = '';
                setPictureShape(fullImg);

                debug('ORIGINAL POSTER loaded', {
                    url: url,
                    resolution: `${fullImg.naturalWidth}x${fullImg.naturalHeight}`,
                    loadTimeMs: loadTime,
                    title: media.title,
                });

                // Set aspect ratio for framed mode
                if (fullImg.naturalWidth && fullImg.naturalHeight) {
                    document.documentElement.style.setProperty(
                        '--poster-aspect-ratio',
                        `${fullImg.naturalWidth} / ${fullImg.naturalHeight}`
                    );
                }
            };
            fullImg.onerror = err => {
                if (posterToken !== latestPosterToken) return;
                error('ORIGINAL POSTER failed to load', {
                    url: url,
                    error: err?.message || err,
                    title: media.title,
                });
                // Keep thumbnail, just remove blur
                posterEl.style.filter = '';
            };
            fullImg.src = url;
        } else if (posterEl) {
            // Nothing or only a video to show: not the poster of the title before it
            posterEl.style.backgroundImage = 'none';
            posterEl.style.filter = '';
        }

        // Map Plex/Jellyfin properties to cinema format
        const cinemaMedia = mapMediaToCinemaFormat(media);

        // Update background with media info (for blurred/gradient/ambient modes)
        // Must await to ensure effectiveBgColor is set before ton-sur-ton calculation
        await applyBackgroundSettings(media, { samplePosterUrl: posterSampleUrl });

        // Update header - always refresh when media changes for context-aware headers
        // Also needed if ton-sur-ton is enabled (needs effectiveBgColor from background)
        if (headerShown()) {
            createHeader({ restartEntranceAnimation: true });
        }

        // Update footer with current media info
        createFooter(cinemaMedia);

        // Create/update promotional elements
        createQRCode(cinemaMedia);
        createRatingBadge(cinemaMedia);
        createAwardsBadge(cinemaMedia);
        createTrailerOverlay(cinemaMedia);

        // Only now, with all of the work done: the browser draws the first frame after this
        if (loadedPoster) {
            startTransition?.();
            startWhenDrawn();
        }
        updateScenes(cinemaMedia);
        prepareNext();

        // Trigger immediate heartbeat to reflect new media
        triggerLiveBeat();
    }

    // Trigger immediate heartbeat on media change
    // Simple debounce to prevent duplicate calls within 500ms
    function triggerLiveBeat() {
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
    }

    // ===== Map Media Properties to Cinema Format =====
    function mapMediaToCinemaFormat(media) {
        if (!media) return null;

        // For Plex sessions, tech specs are already extracted by the backend
        // Check if media already has these properties (from convertSessionToMedia)
        let resolution = media.resolution || null;
        let audioCodec = media.audioCodec || null;
        let audioChannels = media.audioChannels || null;
        const hasHDR = media.hasHDR || false;
        const hasDolbyVision = media.hasDolbyVision || false;

        // Fallback: Map resolution from Plex qualityLabel or videoStreams (for non-session media)
        if (!resolution) {
            resolution = media.qualityLabel || null;
            if (!resolution && media.videoStreams && media.videoStreams.length > 0) {
                const video = media.videoStreams[0];
                if (video.height) {
                    if (video.height >= 2160) resolution = '4K';
                    else if (video.height >= 1080) resolution = '1080p';
                    else if (video.height >= 720) resolution = '720p';
                    else resolution = 'SD';
                }
            }
        }

        // Fallback: Map audio codec from audioTracks (for non-session media)
        if (!audioCodec && media.audioTracks && media.audioTracks.length > 0) {
            const audio = media.audioTracks[0];
            audioCodec = audio.codec || audio.displayTitle || null;
            if (audioCodec) {
                // Clean up codec name (e.g. "dca" -> "DTS")
                if (
                    audioCodec.toLowerCase().includes('dca') ||
                    audioCodec.toLowerCase().includes('dts')
                ) {
                    audioCodec = /\bma\b/i.test(audio.codecProfile || audio.profile || '')
                        ? 'DTS-HD MA'
                        : 'DTS';
                } else if (
                    /atmos/i.test(
                        [audio.codec, audio.codecProfile, audio.title, audio.displayTitle].join(' ')
                    )
                ) {
                    audioCodec = 'Dolby Atmos';
                } else if (audioCodec.toLowerCase().includes('truehd')) {
                    audioCodec = 'Dolby TrueHD';
                } else if (
                    audioCodec.toLowerCase().includes('eac3') ||
                    audioCodec.toLowerCase().includes('dd+')
                ) {
                    audioCodec = 'Dolby Digital+';
                } else if (audioCodec.toLowerCase().includes('ac3')) {
                    audioCodec = 'Dolby Digital';
                } else if (audioCodec.toLowerCase().includes('aac')) {
                    audioCodec = 'AAC';
                } else if (audioCodec.toLowerCase().includes('mp3')) {
                    audioCodec = 'MP3';
                }
            }

            if (!audioChannels && audio.channels) {
                const ch = audio.channels;
                if (ch >= 8) audioChannels = '7.1';
                else if (ch >= 6) audioChannels = '5.1';
                else if (ch === 2) audioChannels = '2.0';
                else audioChannels = `${ch}.0`;
            }
        }

        // Shape of the picture, such as "2.39:1". A plain number gets the ":1" the others have.
        const shape = [
            media,
            media.mediaStreams?.[0],
            media.Media?.[0],
            media.videoStreams?.[0],
        ].find(source => source?.aspectRatio)?.aspectRatio;
        const aspectRatio = shape
            ? String(shape)
                  .trim()
                  .replace(/^\d+(\.\d+)?$/, '$&:1')
            : null;

        // Media servers list all directors and studios
        const firstOf = list => (Array.isArray(list) && list.length > 0 ? list[0] : null);
        const director = Array.isArray(media.directors)
            ? media.directors.slice(0, 2).join(', ')
            : media.directors;

        return {
            ...media,
            director: media.director || director || null,
            studio: media.studio || firstOf(media.studios),
            runtime: media.runtime || Math.round(media.runtimeMs / 60000) || null,
            resolution,
            audioCodec,
            audioChannels,
            aspectRatio,
            hasHDR,
            hasDolbyVision,
        };
    }

    // ===== Load Cinema Configuration =====
    async function loadCinemaConfig() {
        try {
            // Use Core.fetchConfig() to include device identity headers for profile settings
            const core = window.PosterramaCore;
            let data;
            if (core && core.fetchConfig) {
                // Starting with the default settings would show something else than was chosen
                data = await core.waitForServer(() => core.fetchConfig());
            } else {
                const response = await fetch(`/get-config?nocache=1&_t=${Date.now()}`, {
                    cache: 'no-store',
                    headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
                });
                if (!response.ok) {
                    throw new Error(`Failed to load config: ${response.status}`);
                }
                data = await response.json();
            }
            window.PosterramaPower?.update(data);
            return data.cinema || {};
        } catch (err) {
            error('Failed to load cinema configuration', err);
            return {};
        }
    }

    // Pin the poster chosen in the configuration
    async function applyConfigPin(key) {
        pinnedByConfig = true;
        isPinned = true;
        pinnedMediaId = String(key);
        setPinnedByConfigLabel('PINNED BY CONFIG');
        showPinIndicator();
        stopNowPlaying();
        stopRotation();

        // The lookup only works once the server has built its playlist, so keep trying
        for (let attempt = 0; cinemaConfig.pinnedMediaKey === key; attempt++) {
            const pinned = await fetchPinnedMediaByKey(key);
            if (cinemaConfig.pinnedMediaKey !== key) return;
            if (pinned) {
                const title = (pinned.title || pinned.name || '').toString().trim();
                const year = pinned.year ? String(pinned.year).trim() : '';
                if (title) {
                    setPinnedByConfigLabel(`PINNED: ${title}${year ? ` (${year})` : ''}`);
                }
                updateCinemaDisplay(pinned);
                return;
            }
            warn('Pinned key not found in playlist cache', { key });
            await wait(retryDelay(attempt));
        }
    }

    // What is on screen does not fit the settings any more, for the first answer about what plays
    let isPosterOutdated = false;

    // Start Now Playing or poster rotation, depending on the current settings
    function restartDisplayMode(showPosterNow) {
        const isOutdated = showPosterNow || isPosterOutdated || nowPlayingActive;
        isPosterOutdated = false;
        stopNowPlaying();
        stopRotation();
        if (cinemaConfig.pinnedMediaKey) return;
        if (cinemaConfig.nowPlaying?.enabled) {
            isPosterOutdated = isOutdated;
            startNowPlaying();
            return;
        }
        if (mediaQueue.length === 0) {
            const { titles } = cinemaConfig;
            ensureMediaQueue().then(() => {
                // Something else can have been chosen while waiting
                const { pinnedMediaKey, nowPlaying } = cinemaConfig;
                if (!pinnedMediaKey && !nowPlaying?.enabled && titles === cinemaConfig.titles)
                    showNextPoster();
            });
        } else if (isOutdated || !currentMedia) showNextPoster();
        startRotation();
    }

    // Serialize the parts of the config that are rendered separately, to detect what changed
    function snapshotConfig() {
        const nowPlaying = cinemaConfig.nowPlaying || {};
        const { qrCode, trailer, ...promoBadges } = cinemaConfig.promotional || {};
        const parts = {
            orientation: cinemaConfig.orientation,
            rotation: cinemaConfig.rotationIntervalMinutes,
            turns: turnMinutes(),
            pinned: cinemaConfig.pinnedMediaKey || null,
            titles: cinemaConfig.titles,
            nowPlayingPolling: [
                !!nowPlaying.enabled,
                nowPlaying.updateIntervalSeconds,
                nowPlaying.only,
                nowPlaying.players,
                nowPlaying.libraries,
            ],
            timelineBorder: [!!nowPlaying.enabled, nowPlaying.timelineBorder],
            intermission: [
                !!nowPlaying.enabled,
                nowPlaying.intermission,
                nowPlaying.intermissionText,
            ],
            header: cinemaConfig.header,
            footer: cinemaConfig.footer,
            ambilight: cinemaConfig.ambilight,
            poster: cinemaConfig.poster,
            background: cinemaConfig.background,
            metadata: cinemaConfig.metadata,
            globalEffects: cinemaConfig.globalEffects,
            scenes: cinemaConfig.scenes,
            posterOnly: posterOnly(),
            qrCode,
            trailer,
            promoBadges,
        };
        Object.keys(parts).forEach(key => {
            parts[key] = JSON.stringify(parts[key]);
        });
        return parts;
    }

    // ===== Handle Configuration Updates =====
    // Accepts a full config or a partial patch and only rebuilds what actually changed, so an
    // unrelated save never restarts a trailer, an animation or the rotation.
    async function handleConfigUpdate(newConfig) {
        if (!newConfig.cinema && !newConfig.wallartMode) return;

        const before = snapshotConfig();
        const wasNowPlaying = nowPlayingActive;
        mergeCinemaConfig(newConfig.cinema);
        const after = snapshotConfig();
        const changed = {};
        Object.keys(after).forEach(key => {
            changed[key] = before[key] !== after[key];
        });
        log('Handling cinema config update', {
            changed: Object.keys(changed).filter(key => changed[key]),
        });

        // Films instead of games, or the other way around
        if (queueHasGames !== null && queueHasGames !== wantsGames()) {
            queueHasGames = wantsGames();
            hasOtherSource = changed.titles = true;
        }

        // Other titles: those from before do not come by any more
        if (changed.titles) {
            mediaQueue = [];
            isFirstPoster = true;
            ensureMediaQueue();
        }

        // What is shown: pinned poster, Now Playing or rotation
        if (changed.pinned) {
            if (cinemaConfig.pinnedMediaKey) {
                applyConfigPin(cinemaConfig.pinnedMediaKey);
            } else {
                pinnedByConfig = false;
                isPinned = false;
                pinnedMediaId = null;
                setPinnedByConfigLabel('');
                hidePinIndicator();
                restartDisplayMode(true);
            }
        } else if (!cinemaConfig.pinnedMediaKey) {
            if (changed.nowPlayingPolling || changed.titles) {
                restartDisplayMode(wasNowPlaying || changed.titles);
            } else if (nowPlayingRotationTimer) {
                if (changed.turns) startNowPlayingRotation();
            } else if (changed.rotation && currentMedia) startRotation();
        }

        if (changed.orientation) {
            applyCinemaOrientation(cinemaConfig.orientation);
            updatePosterLayout();
        }

        if (IS_PREVIEW_MODE && changed.intermission) previewIntermission();
        else if (changed.intermission || changed.header) updateIntermission();
        if (changed.scenes) {
            // Who chooses something in the admin sees it at once
            const { scenes } = cinemaConfig;
            const old = JSON.parse(before.scenes || '{}');
            const chosen = SCENES.find(
                ([key]) => scenes[key] !== old[key] && isWanted(scenes[key])
            );
            updateScenes(currentMedia && mapMediaToCinemaFormat(currentMedia), chosen?.[1]);
            if (headerShown()) createHeader();
            // The list holds the faces and the films of today only for who asks for them
            if (scenes.cast !== old.cast || scenes.anniversary !== old.anniversary)
                refreshMediaQueue().then(isNew => {
                    if (!isNew || !IS_PREVIEW_MODE || chosen?.[1] !== 'cast') return;
                    sceneFirst = 'cast'; // The film on the screen came without its faces
                    showNextPoster();
                });
        }
        if (changed.globalEffects) applyGlobalEffects();
        // Everything that "poster only" shows or hides
        if (changed.posterOnly) changed.header = changed.footer = true;
        if (changed.header || changed.footer || changed.metadata) applyTypographySettings();
        if (changed.poster) applyPosterSettings();

        // applyPosterSettings() resets a ton-sur-ton frame to the plain background color
        const frameColorMode = cinemaConfig.poster.frameColorMode;
        const needsFrameColor = changed.poster && frameColorMode && frameColorMode !== 'custom';
        const needsTimelineColor = changed.timelineBorder && timelineUsesPosterColor();
        const needsGlowColor = changed.ambilight && cinemaConfig.ambilight.enabled;
        if (changed.background || needsFrameColor || needsTimelineColor || needsGlowColor) {
            await applyBackgroundSettings(currentMedia);
        }

        const media = currentMedia ? mapMediaToCinemaFormat(currentMedia) : null;
        const headerTonal = !!cinemaConfig.header?.typography?.tonSurTon;
        const footerTonal = !!cinemaConfig.footer?.typography?.tonSurTon;

        if (changed.header || (changed.background && headerTonal)) {
            createHeader();
            if (!headerShown()) updatePosterLayout();
        }
        if (media && (changed.footer || changed.metadata || (changed.background && footerTonal))) {
            createFooter(media);
        }

        if (changed.ambilight) {
            createAmbilight();
        }

        if (media) {
            // The QR code is tinted with the background color and the footer intensity
            const qrEnabled = !!cinemaConfig.promotional?.qrCode?.enabled;
            if (changed.qrCode || (qrEnabled && (changed.background || changed.footer))) {
                createQRCode(media);
            }
            if (changed.promoBadges) {
                createRatingBadge(media);
                createAwardsBadge(media);
            }
            if (changed.trailer) {
                removeTrailerOverlay();
                createTrailerOverlay(media);
            }
        }

        // The admin preview shows a demo border, also when nothing changed since initialization
        const timelineBorder = cinemaConfig.nowPlaying?.timelineBorder;
        if (
            timelineBorder !== undefined &&
            (changed.timelineBorder ||
                (IS_PREVIEW_MODE && (changed.nowPlayingPolling || !timelineBorderPreviewed)))
        ) {
            timelineBorderPreviewed = true;
            updateTimelineBorderPreview(timelineBorder);
        }
    }

    let timelineBorderPreviewed = false;

    /**
     * Update timeline border for preview mode
     * Shows a demo border at 35% progress to preview the settings
     * @param {object} config - Timeline border configuration
     */
    function updateTimelineBorderPreview(config) {
        // Check if we're in preview mode
        const isPreview =
            (window.self !== window.top && !window.PosterramaTurn?.inside) ||
            window.location.search.includes('preview=') ||
            window.Core?.isPreviewMode?.();

        // Outside preview mode, never show demo progress. Timeline border is only allowed
        // to be visible during active Now Playing playback.
        if (!isPreview) {
            if (!config?.enabled || !cinemaConfig.nowPlaying?.enabled) {
                if (window.PosterramaTimelineBorder) {
                    window.PosterramaTimelineBorder.destroy();
                }
                return;
            }

            // Apply config (kept hidden until nowPlayingActive becomes true)
            initTimelineBorder(config);
            if (window.PosterramaTimelineBorder && !nowPlayingActive) {
                window.PosterramaTimelineBorder.hide();
            }
            return;
        }

        if (!config?.enabled) {
            // Disabled - destroy if exists
            if (window.PosterramaTimelineBorder) {
                window.PosterramaTimelineBorder.destroy();
            }
            return;
        }

        // Load and initialize timeline border with demo progress
        if (!window.PosterramaTimelineBorder) {
            const script = document.createElement('script');
            script.src =
                '/cinema/timeline-border.js' + (window.PosterramaCore?.fileVersion?.() || '');
            script.async = true;
            script.onload = () => {
                if (window.PosterramaTimelineBorder) {
                    window.PosterramaTimelineBorder.init(config);
                    updateTimelineBorderAutoColor(timelineAutoColor);
                    // Set demo progress at 35% for preview
                    window.PosterramaTimelineBorder.setProgress(35);
                    window.PosterramaTimelineBorder.show();
                    log('Timeline border preview initialized at 35%');
                }
            };
            script.onerror = () => {
                warn('Failed to load timeline border module');
            };
            document.head.appendChild(script);
        } else {
            // Already loaded - reinitialize with new config
            window.PosterramaTimelineBorder.init(config);
            updateTimelineBorderAutoColor(timelineAutoColor);
            // Set demo progress at 35% for preview
            window.PosterramaTimelineBorder.setProgress(35);
            window.PosterramaTimelineBorder.show();
            log('Timeline border preview updated at 35%');
        }
    }

    // ===== Pause Indicator =====
    let pauseIndicatorEl = null;
    let pinIndicatorEl = null;
    let pinnedByConfigLabel = ''; // Cached label shown in pin indicator

    function createPinIndicator() {
        if (pinIndicatorEl) return;

        pinIndicatorEl = document.createElement('div');
        pinIndicatorEl.className = 'cinema-pin-indicator';
        pinIndicatorEl.setAttribute('role', 'status');
        pinIndicatorEl.innerHTML = `
            <span class="pin-icon" aria-hidden="true">
                <svg class="pin-svg" viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                    <path d="M12 22s8-4.5 8-11a8 8 0 10-16 0c0 6.5 8 11 8 11z"></path>
                    <circle cx="12" cy="11" r="3"></circle>
                </svg>
            </span>
        `;
        document.body.appendChild(pinIndicatorEl);
        setPinnedByConfigLabel(pinnedByConfigLabel);
    }

    function setPinnedByConfigLabel(label) {
        pinnedByConfigLabel = (label || '').toString().trim();
        if (pinIndicatorEl) {
            const a11yLabel = pinnedByConfigLabel || 'Pinned';
            pinIndicatorEl.setAttribute('aria-label', a11yLabel);
            pinIndicatorEl.setAttribute('title', a11yLabel);
        }
    }

    function showPinIndicator() {
        // In film night the film is there for everybody to see, not fixed by somebody
        if (!pinnedByConfig || window.appConfig?.filmNight) return;
        if (!pinIndicatorEl) createPinIndicator();
        pinIndicatorEl.classList.add('visible');
    }

    function hidePinIndicator() {
        if (pinIndicatorEl) {
            pinIndicatorEl.classList.remove('visible');
        }
    }

    function createPauseIndicator() {
        if (pauseIndicatorEl) return;

        pauseIndicatorEl = document.createElement('div');
        pauseIndicatorEl.className = 'cinema-pause-indicator';
        pauseIndicatorEl.innerHTML = `
            <div class="pause-icon">
                <span class="pause-bar"></span>
                <span class="pause-bar"></span>
            </div>
            <span class="pause-text">PAUSED</span>
        `;
        document.body.appendChild(pauseIndicatorEl);
    }

    function showPauseIndicator() {
        // Check if pause indicator is enabled in config (default: true)
        const cfg = window.appConfig || window.__serverConfig;
        if (cfg?.pauseIndicator?.enabled === false) return hidePauseIndicator();
        if (!pauseIndicatorEl) createPauseIndicator();
        pauseIndicatorEl.classList.add('visible');
    }

    function hidePauseIndicator() {
        if (pauseIndicatorEl) {
            pauseIndicatorEl.classList.remove('visible');
        }
    }

    // The setting can change while the screen is paused
    window.addEventListener('settingsUpdated', () => {
        if (window.__posterramaPaused) showPauseIndicator();
    });

    // ===== Intermission =====

    function loadIntermission() {
        return loadPart('intermission');
    }

    const parts = {};
    /** Something that most screens do without: only loaded when it is needed */
    function loadPart(name) {
        if (parts[name]) return parts[name];
        parts[name] = new Promise(resolve => {
            const own = document.querySelector('script[src*="cinema-display.js"]');
            const script = document.createElement('script');
            script.src = `/cinema/${name}.js${/\?.*/.exec(own?.getAttribute('src') || '') || ''}`;
            script.onload = resolve;
            script.onerror = () => {
                warn(`Failed to load ${name}`);
                parts[name] = null; // The next time that it is needed it tries again
            };
            document.head.appendChild(script);
        });
        return parts[name];
    }

    // ===== The teaser poster, the cast and the day a film came out =====
    const SCENES = [
        ['teaser', 'teaser'],
        ['cast', 'cast'],
        ['anniversary', 'years'],
    ];
    const isWanted = value => !!value && value !== 'never';
    const USUAL_TURN_MS = 5 * 60000; // For a poster that never leaves by itself
    let scenesFor = 0;

    let sceneFirst = null; // What the next film begins with

    async function updateScenes(media, first = sceneFirst) {
        const mine = ++scenesFor;
        sceneFirst = null;
        const { teaser, cast, anniversary } = cinemaConfig.scenes || {};
        if (!media || !SCENES.some(([key]) => isWanted(cinemaConfig.scenes?.[key])))
            return window.PosterramaScenes?.stop();
        await loadPart('scenes');
        if (mine !== scenesFor) return;
        const minutes = nowPlayingActive
            ? nowPlayingSessions.length > 1 && turnMinutes()
            : cinemaConfig.rotationIntervalMinutes;
        window.PosterramaScenes.start(media, {
            teaser,
            cast,
            // To choose it in the admin shows how it looks, also when no film has its day
            years: anniversary
                ? yearsToday(media) || (IS_PREVIEW_MODE && first === 'years' && yearsOf(media))
                : null,
            turnMs: minutes > 0 ? minutes * 60000 : USUAL_TURN_MS,
            coming: comingSoonText(media),
            onlyPoster: posterOnly(),
            isBusy: () => !!trailerEl && !trailerHidden,
            first,
        });
    }
    const yearsOf = media =>
        new Date().getFullYear() - (parseInt(media?.releaseDate, 10) || new Date().getFullYear());

    const TITLES_BETWEEN = 4;
    let titlesSince = TITLES_BETWEEN - 1; // Soon after the start, and then now and then
    let lastOfToday = -1;
    /** A film that came out on this day comes between the others */
    function nextOfToday() {
        if (!cinemaConfig.scenes?.anniversary || titlesSince++ < TITLES_BETWEEN) return null;
        const films = mediaQueue.filter(yearsToday);
        if (!films.length) return null;
        titlesSince = 0;
        const film = films[++lastOfToday % films.length];
        return film.key === currentMedia?.key ? null : film;
    }

    /** The curtain closes while the film on the screen is paused, and opens when it goes on */
    async function updateIntermission(session = timelineSession) {
        const settings = cinemaConfig.nowPlaying || {};
        const isPaused = () => {
            const state = session?.playerState || session?.state || session?.Player?.state;
            return (
                nowPlayingActive &&
                session === timelineSession &&
                !!cinemaConfig.nowPlaying?.intermission &&
                state === 'paused'
            );
        };
        // Also while the film plays: then it is there when the server is not
        if (settings.enabled && settings.intermission && session) await loadIntermission();
        if (!isPaused()) {
            if (session === timelineSession || !nowPlayingActive)
                window.PosterramaIntermission?.hide();
            return;
        }
        const media = convertSessionToMedia(session);
        const poster = media?.posterUrl ? posterForScreen(media.posterUrl) : '';
        const color = poster && (await extractDominantColor(poster).catch(() => ''));
        if (!isPaused()) return;
        window.PosterramaIntermission.show({
            text: settings.intermissionText,
            poster,
            color,
            font: cinemaConfig.header?.typography?.fontFamily,
            length: Number(session.duration) || 0,
            position: Number(session.viewOffset) || 0,
        });
    }

    let intermissionPreview = 0;

    /** The preview in the admin: who turns it on, or changes the words, sees it for a moment */
    async function previewIntermission() {
        const { enabled, intermission, intermissionText } = cinemaConfig.nowPlaying || {};
        clearTimeout(intermissionPreview);
        if (!enabled || !intermission) return window.PosterramaIntermission?.hide();
        await loadIntermission();
        const poster = currentMedia?.posterUrl ? posterForScreen(currentMedia.posterUrl) : '';
        const color = poster && (await extractDominantColor(poster).catch(() => ''));
        const minutes = Number(currentMedia?.runtime) || 100;
        window.PosterramaIntermission?.show({
            text: intermissionText,
            poster,
            color,
            font: cinemaConfig.header?.typography?.fontFamily,
            length: minutes * 60000,
            position: minutes * 24000,
        });
        clearTimeout(intermissionPreview);
        intermissionPreview = setTimeout(() => window.PosterramaIntermission?.hide(), 9000);
    }

    // ===== Playback Control API =====
    window.__posterramaPlayback = {
        // One particular film, for the preview in the admin
        show: film => {
            const name = item => item?.key ?? item?.id ?? item?.posterUrl;
            if (!name(film)) return;
            let at = mediaQueue.findIndex(item => name(item) === name(film));
            // Only some titles of a large library are here
            if (at < 0) mediaQueue.splice((at = currentMediaIndex + 1), 0, film);
            isFirstPoster = false;
            currentMediaIndex = at;
            updateCinemaDisplay(mediaQueue[at]);
        },
        resume: () => {
            try {
                if (!pinnedByConfig) {
                    isPinned = false;
                    pinnedMediaId = null;
                } else {
                    // Keep config pin intact
                    isPinned = true;
                    showPinIndicator();
                }
                window.__posterramaPaused = false;
                hidePauseIndicator();

                log(
                    pinnedByConfig
                        ? 'Resume: pinned by config (no unpin)'
                        : 'Poster unpinned, rotation resumed'
                );

                // Trigger heartbeat to update admin UI
                try {
                    const dev = window.PosterramaDevice;
                    if (dev && typeof dev.beat === 'function') {
                        dev.beat();
                    }
                } catch (_) {
                    /* ignore heartbeat */
                }
            } catch (e) {
                error('Failed to resume rotation', e);
            }
        },
        pause: () => {
            try {
                window.__posterramaPaused = true;
                showPauseIndicator();
                log('Playback paused');
            } catch (_) {
                /* ignore */
            }
        },
        next: () => {
            try {
                if (pinnedByConfig) {
                    // Ignore next/prev while pinned via device override
                    window.__posterramaPaused = false;
                    hidePauseIndicator();
                    showPinIndicator();
                    log('Next ignored: poster is pinned by config');
                } else {
                    isPinned = false;
                    pinnedMediaId = null;
                    window.__posterramaPaused = false;
                    hidePauseIndicator();
                    showNextPoster();
                    startRotation(); // This one gets its full time too
                }
                // Trigger heartbeat to update admin UI
                try {
                    const dev = window.PosterramaDevice;
                    if (dev && typeof dev.beat === 'function') {
                        dev.beat();
                    }
                } catch (_) {
                    /* ignore heartbeat */
                }
            } catch (e) {
                error('Failed to show next poster', e);
            }
        },
        prev: () => {
            try {
                if (pinnedByConfig) {
                    window.__posterramaPaused = false;
                    hidePauseIndicator();
                    showPinIndicator();
                    log('Prev ignored: poster is pinned by config');
                } else {
                    isPinned = false;
                    pinnedMediaId = null;
                    window.__posterramaPaused = false;
                    hidePauseIndicator();
                    showPreviousPoster();
                    startRotation();
                }
                // Trigger heartbeat to update admin UI
                try {
                    const dev = window.PosterramaDevice;
                    if (dev && typeof dev.beat === 'function') {
                        dev.beat();
                    }
                } catch (_) {
                    /* ignore heartbeat */
                }
            } catch (e) {
                error('Failed to show previous poster', e);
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
            } catch (e) {
                error('Failed to handle remote key', e);
            }
        },
    };

    // ===== D-pad / Remote Control Keyboard Handler =====
    function togglePause() {
        if (window.__posterramaPaused) {
            window.__posterramaPlayback.resume();
        } else {
            window.__posterramaPlayback.pause();
        }
    }

    function initDpadControls() {
        document.addEventListener('keydown', e => {
            // Ignore if in input field
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

            switch (e.key) {
                case 'ArrowRight':
                    e.preventDefault();
                    window.__posterramaPlayback.next();
                    log('D-pad: Next poster');
                    break;
                case 'ArrowLeft':
                    e.preventDefault();
                    window.__posterramaPlayback.prev();
                    log('D-pad: Previous poster');
                    break;
                case ' ': // Spacebar
                case 'Enter':
                case 'MediaPlayPause':
                    e.preventDefault();
                    togglePause();
                    break;
                case 'MediaPause':
                    e.preventDefault();
                    if (!window.__posterramaPaused) {
                        window.__posterramaPlayback.pause();
                    }
                    break;
                case 'MediaPlay':
                    e.preventDefault();
                    if (window.__posterramaPaused) {
                        window.__posterramaPlayback.resume();
                    }
                    break;
            }
        });

        log('D-pad controls initialized');
    }

    // ===== Poster Rotation Functions =====
    let currentMediaIndex = -1; // Start at -1, will be randomized on first showNextPoster()
    let currentSessionIndex = 0; // For multi-stream Now Playing rotation
    let nowPlayingSessions = []; // Store all active sessions for rotation
    let isFirstPoster = true; // Track if this is the first poster display

    function startRotation() {
        try {
            // Don't start rotation if Now Playing is active with a session
            if (nowPlayingActive) {
                log('Rotation blocked: Now Playing is active');
                return;
            }

            // Clear existing timer
            if (rotationTimer) {
                clearInterval(rotationTimer);
                rotationTimer = null;
            }

            const intervalMinutes = cinemaConfig.rotationIntervalMinutes || 0;

            // If interval is 0, rotation is disabled
            if (intervalMinutes <= 0) {
                log('Rotation disabled (interval = 0)');
                return;
            }

            const intervalMs = intervalMinutes * 60 * 1000;
            log('Starting poster rotation', { intervalMinutes, intervalMs });

            rotationTimer = setInterval(() => {
                if (
                    !isPinned &&
                    !nowPlayingActive &&
                    !window.__posterramaPaused &&
                    !window.__posterramaPoweredOff
                ) {
                    debug('ROTATION TIMER TICK', {
                        intervalMs,
                        timestamp: new Date().toISOString(),
                    });
                    showNextPoster();
                }
            }, intervalMs);
        } catch (e) {
            error('Failed to start rotation', e);
        }
    }

    function stopRotation() {
        if (rotationTimer) {
            clearInterval(rotationTimer);
            rotationTimer = null;
            log('Rotation stopped');
        }
    }

    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

    // 2s, 4s, 8s ... up to one minute, with some spread between displays
    function retryDelay(attempt) {
        return Math.min(60000, 2000 * Math.pow(2, Math.min(attempt, 5))) * (1 + Math.random() / 4);
    }

    // Resolves once media is available. The server answers without items while it is still
    // building its playlist, for example right after a restart.
    let mediaQueuePromise = null;
    function ensureMediaQueue() {
        if (mediaQueue.length > 0) return Promise.resolve(mediaQueue);
        if (!mediaQueuePromise) {
            mediaQueuePromise = (async () => {
                for (let attempt = 0; mediaQueue.length === 0; attempt++) {
                    if (attempt > 0) await wait(retryDelay(attempt - 1));
                    const items = await fetchMediaQueue();
                    mediaQueue = items || [];
                    const { pinnedMediaKey, nowPlaying } = cinemaConfig;
                    if (items?.length || !hasOtherSource || pinnedMediaKey) continue;
                    // As when the page starts; Now Playing also works without a library
                    if (items && !nowPlaying?.enabled) window.PosterramaCore.leaveWithoutMedia();
                }
                hasOtherSource = false;
                mediaQueuePromise = null;
                return mediaQueue;
            })();
        }
        return mediaQueuePromise;
    }

    // Replace the queue without changing what is on screen
    async function refreshMediaQueue() {
        const items = await fetchMediaQueue();
        if (!items?.length) return false;
        const merged = window.PosterramaCore.mergeMediaQueue(mediaQueue, currentMediaIndex, items);
        mediaQueue = merged.items;
        currentMediaIndex = merged.index;
        return true;
    }

    /** Whether this screen shows games instead of films and series */
    const wantsGames = () =>
        (window.appConfig || window.__serverConfig)?.wallartMode?.gamesOnly === true;
    let queueHasGames = null; // Null until the first request
    let hasOtherSource = false; // Changed from films to games or back, and nothing has come yet

    /** Resolves to null when the server has no answer (yet) */
    async function fetchMediaQueue() {
        try {
            // Wait for config to be available
            let cfg = window.appConfig || window.__serverConfig;
            if (!cfg) {
                // Wait a bit for config to load
                await new Promise(resolve => setTimeout(resolve, 200));
                cfg = window.appConfig || window.__serverConfig || {};
            }
            const type = (cfg && cfg.type) || 'movies';
            const { titles } = cinemaConfig;

            // Check if games mode is active
            const isGamesOnly = wantsGames();
            queueHasGames = isGamesOnly;

            // Build URL with appropriate parameter
            // Enough for hours; every refresh brings others
            let url = `/get-media?count=300&sample=300&type=${encodeURIComponent(type)}&mode=cinema`;
            if (isGamesOnly) {
                url += '&gamesOnly=true';
            } else {
                url += '&excludeGames=1';
            }

            if (titles) url += `&titles=${encodeURIComponent(titles)}`;
            if (cinemaConfig.scenes?.cast) url += '&faces=1';
            if (cinemaConfig.scenes?.anniversary) url += `&day=${dayOfToday()}`;

            // Preview must be “fresh” to avoid showing stale selections from cached responses.
            if (IS_PREVIEW_MODE) {
                url += `&nocache=true&cb=${Date.now()}`;
            }

            debug('Fetching media', { url });
            const res = await fetch(url, {
                cache: IS_PREVIEW_MODE ? 'no-store' : 'no-cache',
                headers: {
                    'Cache-Control': IS_PREVIEW_MODE ? 'no-store' : 'no-cache',
                    Pragma: 'no-cache',
                },
            });
            if (!res.ok) {
                error('Media fetch failed', { status: res.status, statusText: res.statusText });
            }
            const items = await window.PosterramaCore.readMedia(res);
            // Asked for before the choice changed
            if (titles !== cinemaConfig.titles || isGamesOnly !== wantsGames())
                return await fetchMediaQueue();
            if (!items) return null;

            debug('Media fetch result', { count: items.length });

            // Shuffle the queue for random order on each page load
            // Fisher-Yates shuffle algorithm
            for (let i = items.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [items[i], items[j]] = [items[j], items[i]];
            }

            log('Fetched media queue', {
                count: items.length,
                shuffled: true,
                firstTitle: items[0]?.title,
            });
            return items;
        } catch (e) {
            error('Failed to fetch media queue', e);
            return null;
        }
    }

    // With one title in the library its poster stays, instead of leaving and coming in again
    function isAlreadyShown(media) {
        return (
            !isUpdateInProgress &&
            !!media?.key &&
            media.key === currentMedia?.key &&
            !window.PosterramaCore?.isOwnPosterShown?.() &&
            JSON.stringify(media) === JSON.stringify(currentMedia)
        );
    }

    // A trailer that has gone comes back at every turn, unless it has a time of its own for that.
    // One that still plays goes on.
    function bringTrailerBack(media) {
        if (trailerReshowTimer || (trailerEl && !trailerHidden)) return;
        createTrailerOverlay(mapMediaToCinemaFormat(media));
    }

    // The place of this title, or of the nearest one that no other screen shows
    const notElsewhere = (index, step) =>
        window.PosterramaCore?.apart?.pick(mediaQueue, index, step) ?? index;

    function showNextPoster() {
        try {
            if (pinnedByConfig) {
                log('Rotation skipped: poster is pinned by config');
                return;
            }
            // Don't rotate if Now Playing is active
            if (nowPlayingActive) {
                log('Rotation skipped: Now Playing is active');
                return;
            }

            if (mediaQueue.length === 0) {
                log('No media in queue for rotation');
                return;
            }

            const own = window.PosterramaCore?.nextOwnPoster?.();
            if (own) {
                log('Showing an own poster', { title: own.title });
                updateCinemaDisplay(own);
                return;
            }

            const ofToday = nextOfToday();
            if (ofToday) {
                log('Showing a film of this day', { title: ofToday.title });
                stepPoster = showNextPoster;
                updateCinemaDisplay(ofToday);
                return;
            }

            // Randomize starting position on first poster
            if (isFirstPoster) {
                currentMediaIndex = Math.floor(Math.random() * mediaQueue.length);
                isFirstPoster = false;
                log('First poster - randomized start index', { index: currentMediaIndex });
            } else {
                currentMediaIndex = (currentMediaIndex + 1) % mediaQueue.length;
            }
            currentMediaIndex = notElsewhere(currentMediaIndex, 1);
            const nextMedia = mediaQueue[currentMediaIndex];
            stepPoster = showNextPoster;

            debug('showNextPoster called', {
                index: currentMediaIndex,
                title: nextMedia?.title,
                queueLength: mediaQueue.length,
                timestamp: new Date().toISOString(),
            });

            if (isAlreadyShown(nextMedia)) {
                bringTrailerBack(nextMedia);
                return;
            }

            log('Showing next poster', { index: currentMediaIndex, title: nextMedia?.title });
            updateCinemaDisplay(nextMedia);
            // Note: Don't dispatch mediaUpdated here - updateCinemaDisplay already handles the update
            // Dispatching it would cause double updates
        } catch (e) {
            error('Failed to show next poster', e);
        }
    }

    function showPreviousPoster() {
        try {
            if (pinnedByConfig) {
                log('Rotation skipped: poster is pinned by config');
                return;
            }
            if (nowPlayingActive) {
                log('Previous skipped: Now Playing is active');
                return;
            }
            if (mediaQueue.length === 0) {
                log('No media in queue for rotation');
                return;
            }

            // The title before an own poster is still the current one
            const back = window.PosterramaCore?.isOwnPosterShown?.() ? 0 : 1;
            currentMediaIndex = (currentMediaIndex - back + mediaQueue.length) % mediaQueue.length;
            currentMediaIndex = notElsewhere(currentMediaIndex, -1);
            const prevMedia = mediaQueue[currentMediaIndex];
            stepPoster = showPreviousPoster;

            debug('showPreviousPoster called', {
                index: currentMediaIndex,
                title: prevMedia?.title,
                queueLength: mediaQueue.length,
                timestamp: new Date().toISOString(),
            });

            if (isAlreadyShown(prevMedia)) {
                bringTrailerBack(prevMedia);
                return;
            }

            log('Showing previous poster', { index: currentMediaIndex, title: prevMedia?.title });
            updateCinemaDisplay(prevMedia);
            // Note: Don't dispatch mediaUpdated here - updateCinemaDisplay already handles the update
        } catch (e) {
            error('Failed to show previous poster', e);
        }
    }

    // ===== Now Playing Integration =====
    // Avoid spamming the browser console with repeated 401s when the Sessions APIs are protected.
    // If a sessions endpoint returns 401, temporarily disable polling.
    const nowPlayingBackoff = {
        plexDisabledUntil: 0,
        jellyfinDisabledUntil: 0,
        warnedPlex: false,
        warnedJellyfin: false,
    };

    async function initNowPlayingDeviceData() {
        try {
            const deviceState = window.PosterramaDevice?.getState?.();
            if (!deviceState?.deviceId) return;

            // Device details endpoint is admin-only; use the public preview endpoint for display clients.
            const res = await fetch(`/api/devices/${deviceState.deviceId}/preview`, {
                credentials: 'include',
                headers: { 'Cache-Control': 'no-cache' },
            });
            if (!res.ok) {
                window.__devicePlexUsername = null;
                return;
            }

            const data = await res.json();
            window.__devicePlexUsername = data?.plexUsername || null;
            log('Loaded device Plex username', { username: window.__devicePlexUsername });
        } catch (e) {
            error('Failed to load device Plex username', e);
        }
    }

    async function fetchPlexSessions() {
        try {
            if (Date.now() < nowPlayingBackoff.plexDisabledUntil) return [];
            // null: no answer, which says nothing about what is playing
            const res = await fetch('/api/plex/sessions', {
                cache: 'no-cache',
                headers: { 'Cache-Control': 'no-cache' },
                credentials: 'include',
            });
            if (res.status === 401) {
                // Disable for 10 minutes to avoid noisy console spam on display clients.
                nowPlayingBackoff.plexDisabledUntil = Date.now() + 10 * 60 * 1000;
                if (!nowPlayingBackoff.warnedPlex) {
                    nowPlayingBackoff.warnedPlex = true;
                    log('Plex sessions unauthorized; disabling Now Playing polling for 10 minutes');
                }
                return [];
            }
            if (!res.ok) return null;
            const data = await res.json();

            // Cache server name for image proxy URLs
            if (data?.serverName) {
                window.__plexServerName = data.serverName;
            }

            // Mark sessions with source
            const sessions = data?.sessions || [];
            return sessions.map(s => ({ ...s, _source: 'plex' }));
        } catch (e) {
            error('Failed to fetch Plex sessions', e);
            return null;
        }
    }

    async function fetchJellyfinSessions() {
        try {
            if (Date.now() < nowPlayingBackoff.jellyfinDisabledUntil) return [];
            const res = await fetch('/api/jellyfin/sessions', {
                cache: 'no-cache',
                headers: { 'Cache-Control': 'no-cache' },
                credentials: 'include',
            });
            if (res.status === 401) {
                nowPlayingBackoff.jellyfinDisabledUntil = Date.now() + 10 * 60 * 1000;
                if (!nowPlayingBackoff.warnedJellyfin) {
                    nowPlayingBackoff.warnedJellyfin = true;
                    log(
                        'Jellyfin / Emby sessions unauthorized; disabling Now Playing polling for 10 minutes'
                    );
                }
                return [];
            }
            if (!res.ok) return null;
            const data = await res.json();

            // Cache server name for image proxy URLs
            if (data?.serverName) {
                window.__jellyfinServerName = data.serverName;
            }

            // Sessions are already marked with _source: 'jellyfin' by the poller
            return data?.sessions || [];
        } catch (e) {
            error('Failed to fetch Jellyfin / Emby sessions', e);
            return null;
        }
    }

    /** Kodi and Home Assistant; the server says whether there is something to ask */
    async function fetchPlayerSessions() {
        if (!cinemaConfig.nowPlaying?.otherPlayers) return [];
        try {
            const res = await fetch('/api/players/sessions', {
                cache: 'no-cache',
                headers: { 'Cache-Control': 'no-cache' },
                credentials: 'include',
            });
            if (!res.ok) return null;
            return (await res.json())?.sessions || [];
        } catch (e) {
            error('Failed to fetch sessions of other players', e);
            return null;
        }
    }

    // One failed request does not end Now Playing: until the third in a row the last answer counts
    const lastSessions = { plex: [], jellyfin: [], players: [] };
    const sessionFailures = { plex: 0, jellyfin: 0, players: 0 };
    function bridgeFailure(source, sessions) {
        sessionFailures[source] = sessions ? 0 : sessionFailures[source] + 1;
        if (sessions || sessionFailures[source] >= 3) lastSessions[source] = sessions || [];
        return lastSessions[source];
    }

    /**
     * Fetch sessions from all enabled media servers
     * @returns {Promise<Array>} Combined sessions from Plex, Jellyfin and other players
     */
    async function fetchAllSessions() {
        // Fetch from both sources in parallel
        const [plexSessions, jellyfinSessions, playerSessions] = await Promise.all([
            fetchPlexSessions().then(list => bridgeFailure('plex', list)),
            fetchJellyfinSessions().then(list => bridgeFailure('jellyfin', list)),
            fetchPlayerSessions().then(list => bridgeFailure('players', list)),
        ]);

        // Combine sessions
        const allSessions = [...plexSessions, ...jellyfinSessions, ...playerSessions];

        log('Fetched all sessions', {
            plex: plexSessions.length,
            jellyfin: jellyfinSessions.length,
            players: playerSessions.length,
            total: allSessions.length,
        });

        return allSessions;
    }

    function getDevicePlexUsername() {
        try {
            // Return cached value if available
            if (window.__devicePlexUsername !== undefined) {
                return window.__devicePlexUsername;
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    function selectSession(sessions) {
        if (!sessions || sessions.length === 0) return null;

        const priority = cinemaConfig.nowPlaying?.priority || 'first';
        const filterUser = cinemaConfig.nowPlaying?.filterUser || '';
        const deviceUsername = getDevicePlexUsername();

        function pickByPriority(list) {
            if (!list || list.length === 0) return null;
            if (priority === 'random') {
                // Stay with the session on screen instead of picking again on every poll
                const current = list.find(s => sessionIdOf(s) === lastSessionId);
                if (current) return current;
                // They draw lots: the highest one is shown, so every one has the same chance
                const lots = crypto.getRandomValues(new Uint32Array(list.length));
                return list[lots.indexOf(Math.max(...lots))];
            }
            return list[0];
        }

        function selectSessionFrom(list) {
            if (!list || list.length === 0) return null;

            // Priority 1: If priority is 'user' and filterUser is set, filter by that username
            if (priority === 'user' && filterUser) {
                const userSessions = list.filter(s => s.username === filterUser);
                if (userSessions.length > 0) {
                    log('Filtered sessions by configured filterUser', {
                        username: filterUser,
                        count: userSessions.length,
                    });
                    return userSessions[0];
                }
                log('No sessions found for filterUser', { username: filterUser });
                return null;
            }

            // Priority 2: If device has plexUsername configured, filter by that username
            let filtered = list;
            if (deviceUsername) {
                const userSessions = filtered.filter(s => s.username === deviceUsername);
                if (userSessions.length > 0) {
                    filtered = userSessions;
                    log('Filtered sessions by device username', {
                        username: deviceUsername,
                        count: filtered.length,
                    });
                }
            }

            return pickByPriority(filtered);
        }

        const sourcePref = String(cinemaConfig.nowPlaying?.sourcePreference || 'auto');
        if (sourcePref === 'plex' || sourcePref === 'jellyfin') {
            const preferred = sessions.filter(s => s._source === sourcePref);
            const fallback = sessions.filter(s => s._source !== sourcePref);
            return selectSessionFrom(preferred) || selectSessionFrom(fallback);
        }

        return selectSessionFrom(sessions);
    }

    async function fetchPinnedMediaByKey(key) {
        try {
            const url = `/api/media/lookup?key=${encodeURIComponent(String(key || ''))}`;
            const res = await fetch(url, {
                cache: 'no-cache',
                headers: { 'Cache-Control': 'no-cache' },
                credentials: 'include',
            });
            if (!res.ok) return null;
            const data = await res.json();
            return data?.result || null;
        } catch (_) {
            return null;
        }
    }

    // Rotten Tomatoes percentage of a Plex session. Plex rates from 0 to 10, and only the Rotten
    // Tomatoes agent provides RT scores; Jellyfin sessions have a community rating only.
    function getSessionRtScore(session) {
        const image = session.audienceRatingImage;
        const isPlex = (session._source || 'plex') === 'plex';
        if (!isPlex || (image && !/rottentomatoes/.test(image))) return null;
        const score = Number(session.audienceRating || session.rating) || 0;
        if (!score) return null;
        return Math.round(score <= 10 ? score * 10 : score);
    }

    function convertSessionToMedia(session) {
        try {
            // Debug: log full session data to see what's available
            debug('Raw session data', session);

            // Determine which thumb to use (movie vs episode)
            let thumbPath = session.thumb;
            if (session.type === 'episode' && session.grandparentThumb) {
                // For TV episodes, prefer show poster
                thumbPath = session.grandparentThumb;
            }

            // Build display title
            let displayTitle = session.title || 'Unknown';
            if (session.type === 'episode') {
                if (session.grandparentTitle) {
                    displayTitle = session.grandparentTitle; // Show name
                }
                if (session.parentTitle && session.title) {
                    displayTitle += ` - ${session.parentTitle}`; // Season
                }
            }

            // Use our image proxy. Plex and Jellyfin / Emby each have their own server name.
            const isJellyfin = session._source === 'jellyfin';
            const serverName =
                session.serverName ||
                session._serverName ||
                (isJellyfin
                    ? window.__jellyfinServerName || 'Jellyfin'
                    : window.__plexServerName || 'Plex Server');
            const proxied = imagePath =>
                imagePath
                    ? `/image?server=${encodeURIComponent(serverName)}&path=${encodeURIComponent(imagePath)}`
                    : null;
            const posterUrl = session.posterUrl || proxied(thumbPath);
            const backdropUrl = session.backdropUrl || proxied(session.art);

            // Extract video resolution from Media array if available
            const mediaInfo = session.Media?.[0];
            const videoResolution =
                session.videoResolution || mediaInfo?.videoResolution || session.resolution || null;
            const width = mediaInfo?.width || session.width || null;

            return {
                id: session.ratingKey || session.key || `session-${Date.now()}`,
                key: `${session._source || 'plex'}-session-${session.ratingKey || session.key}`,
                title: displayTitle,
                year: session.year || null,
                rating: Number(session.rating) || null,
                contentRating: session.contentRating || null,
                overview: session.summary || null,
                tagline: session.tagline || session.song || null,
                posterUrl: posterUrl,
                backgroundUrl: backdropUrl,
                thumbnailUrl: posterUrl,
                // Of music the song and who makes it, where a film has its genre
                genres: session.song ? [session.song] : session.genres || [],
                // The cover of an album or a scene: no poster, so a frame would cut off its sides
                isWhole: !!(session.song || session.isStill),
                runtime:
                    session.duration && !session.song ? Math.round(session.duration / 60000) : null,
                type: session.type === 'episode' ? 'tv' : 'movie',
                source: 'plex-session',
                // Technical specs from session
                resolution: session.resolution || null,
                videoResolution: videoResolution,
                width: width,
                videoCodec: session.videoCodec || mediaInfo?.videoCodec || null,
                audioCodec: session.audioCodec || mediaInfo?.audioCodec || null,
                audioChannels: session.audioChannels || mediaInfo?.audioChannels || null,
                aspectRatio: session.aspectRatio || mediaInfo?.aspectRatio || null,
                hasHDR: session.hasHDR || false,
                hasDolbyVision: session.hasDolbyVision || false,
                // Context-aware header fields
                // Plex addedAt is Unix timestamp in seconds, convert to ISO string
                addedAt: session.addedAt ? new Date(session.addedAt * 1000).toISOString() : null,
                originallyAvailableAt: session.originallyAvailableAt || null,
                releaseDate: session.originallyAvailableAt || null,
                rottenTomatoesScore: getSessionRtScore(session),
                // Keep reference to original session for debugging
                _rawSession: session,
            };
        } catch (e) {
            error('Failed to convert session to media', e);
            return null;
        }
    }

    // Track if initial Now Playing check has been done
    let initialNowPlayingCheckDone = false;

    async function checkNowPlaying() {
        try {
            const nowPlayingConfig = cinemaConfig.nowPlaying;
            if (!nowPlayingConfig?.enabled) return;
            // Turned off: stays dark, whatever starts to play
            if (window.__posterramaPoweredOff) return;
            // Paused: leave the display as it is, the next check after resuming catches up
            if (window.__posterramaPaused && initialNowPlayingCheckDone) return;

            const token = nowPlayingToken;

            // The device identity can become available after Now Playing has started
            if (window.__devicePlexUsername === undefined) await initNowPlayingDeviceData();

            // Fetch sessions from all media servers (Plex + Jellyfin)
            // A slow server is not asked again before it answered, unless that takes really long
            if (Date.now() - askedSessionsAt < 30000) return;
            askedSessionsAt = Date.now();
            const mine = ++sessionsAsked;
            const sessions = await fetchAllSessions();
            // Stopped or restarted while waiting, or another answer came first
            if (token !== nowPlayingToken || mine !== sessionsAsked) return;
            askedSessionsAt = -Infinity;

            // Filter sessions based on config (user filter, device username)
            const filteredSessions = filterSessions(sessions);

            debug('checkNowPlaying', {
                sessionCount: filteredSessions?.length || 0,
                nowPlayingActive,
                initialCheckDone: initialNowPlayingCheckDone,
            });

            if (filteredSessions && filteredSessions.length > 0) {
                // Stop poster rotation when we have active sessions
                if (!nowPlayingActive) {
                    stopRotation();
                    // Show timeline border when Now Playing becomes active
                    if (window.PosterramaTimelineBorder) {
                        window.PosterramaTimelineBorder.show();
                    }
                }

                nowPlayingActive = true;
                isPosterOutdated = false;
                nowPlayingSessions = filteredSessions;

                const isShown = one => !!one && sessionIdOf(one) === lastSessionId;

                if (filteredSessions.length > 1 && turnMinutes() > 0) {
                    // Multiple streams - rotation will be handled by startNowPlayingRotation
                    if (!nowPlayingRotationTimer) {
                        // Show first session immediately
                        const firstSession = selectSession(filteredSessions) || filteredSessions[0];
                        currentSessionIndex = filteredSessions.indexOf(firstSession);
                        // One that is on screen already stays as it is
                        const media = isShown(firstSession)
                            ? null
                            : convertSessionToMedia(firstSession);
                        if (media) {
                            log('NOW PLAYING: First multi-stream session', {
                                source: 'checkNowPlaying (multi-stream first)',
                                title: media.title,
                                sessionCount: filteredSessions.length,
                                timestamp: new Date().toISOString(),
                            });
                            updateCinemaDisplay(media);
                            lastSessionId = sessionIdOf(firstSession);
                        }
                        // Update timeline border with first session
                        updateTimelineBorderProgress(firstSession);
                        startNowPlayingRotation();
                    } else {
                        // The place in the list first: two people can watch the same film
                        if (!isShown(filteredSessions[currentSessionIndex])) {
                            const index = filteredSessions.findIndex(isShown);
                            if (index >= 0) {
                                currentSessionIndex = index;
                            } else {
                                // The film on screen has ended: on to the next, for a full turn
                                currentSessionIndex %= filteredSessions.length;
                                showSession(filteredSessions[currentSessionIndex]);
                                startNowPlayingRotation();
                            }
                        }
                        // Update timeline border with current session in rotation
                        updateTimelineBorderProgress(filteredSessions[currentSessionIndex]);
                    }
                } else {
                    // Single stream or no rotation - show first/selected session
                    stopNowPlayingRotation();
                    const selectedSession = selectSession(filteredSessions) || filteredSessions[0];
                    const sessionId = sessionIdOf(selectedSession);

                    // Update timeline border with current session progress
                    updateTimelineBorderProgress(selectedSession);

                    // Only update if session changed
                    if (sessionId !== lastSessionId) {
                        log('New active session detected', {
                            sessionId,
                            title: selectedSession.title,
                        });
                        lastSessionId = sessionId;

                        const media = convertSessionToMedia(selectedSession);
                        if (media) {
                            log('NOW PLAYING: Session changed', {
                                source: 'checkNowPlaying (session changed)',
                                title: media.title,
                                sessionId,
                                timestamp: new Date().toISOString(),
                            });
                            updateCinemaDisplay(media);
                        }
                    }
                }
            } else {
                // No active sessions
                const isFirstCheck = !initialNowPlayingCheckDone;
                const wasActive = nowPlayingActive || (isFirstCheck && isPosterOutdated);

                lastSessionId = null;
                nowPlayingActive = false;
                nowPlayingSessions = [];
                updateIntermission();
                stopNowPlayingRotation();

                // Hide timeline border when no active session
                if (window.PosterramaTimelineBorder) {
                    window.PosterramaTimelineBorder.hide();
                }

                // Apply fallback behavior if:
                // 1. Was previously showing Now Playing and sessions ended, OR
                // 2. This is the first check and there are no sessions (initial fallback)
                if (wasActive || isFirstCheck) {
                    log('FALLBACK TO ROTATION', {
                        source: 'checkNowPlaying fallback',
                        wasActive,
                        isFirstCheck,
                        queueLength: mediaQueue.length,
                        timestamp: new Date().toISOString(),
                    });
                    initialNowPlayingCheckDone = true;
                    const queue = ensureMediaQueue();
                    if (wasActive && !mediaQueue.length) {
                        await Promise.race([queue, wait(3000)]);
                        if (token !== nowPlayingToken || nowPlayingActive) return;
                        // Nothing to follow it: the film has ended all the same
                        if (!mediaQueue.length) updateCinemaDisplay(NOTHING);
                    }
                    await queue;
                    // A session can have started, or the settings changed, in the meantime
                    if (token !== nowPlayingToken || nowPlayingActive) return;
                    isPosterOutdated = false;

                    // Return to rotation mode
                    if (wasActive || !currentMedia) showNextPoster();
                    startRotation();
                }
            }

            initialNowPlayingCheckDone = true;
        } catch (e) {
            error('Failed to check Now Playing', e);
        }
    }

    // Another poster for the same film is something else to show; only other players bring their own
    const sessionIdOf = session => {
        const id = session.ratingKey || session.key;
        return session.posterUrl ? `${id} ${session.posterUrl}` : id;
    };

    /** How long each film stays when several play, in minutes; 0: they do not take turns */
    function turnMinutes() {
        const { takeTurns, turnSeconds } = cinemaConfig.nowPlaying || {};
        if (takeTurns === false) return 0;
        return turnSeconds > 0 ? turnSeconds / 60 : cinemaConfig.rotationIntervalMinutes || 0;
    }

    /** Whether the player and the library count */
    function counts(session, { players = [], libraries = [] }) {
        const ids = (players || []).map(one => one?.id || one);
        if (ids.length && !ids.includes(session.playerId)) return false;
        // Only Plex and Jellyfin have libraries
        const hasLibrary = !['kodi', 'homeassistant'].includes(session._source);
        return !libraries?.length || !hasLibrary || libraries.includes(session.library);
    }

    /** Home Assistant can tell about something that another server reports too, or tell it twice */
    function withoutDoubles(sessions) {
        const nameOf = one =>
            [one.grandparentTitle, one.title]
                .map(text => String(text || '').toLowerCase())
                .join('|')
                .replace(/[^\p{L}\p{N}|]+/gu, '');
        const isExtra = one => one._source === 'homeassistant';
        return sessions.filter(
            (one, at) =>
                !isExtra(one) ||
                !sessions.some(
                    (other, i) => nameOf(other) === nameOf(one) && (!isExtra(other) || i < at)
                )
        );
    }

    // Filter sessions based on player, library, filterUser and device username
    function filterSessions(all) {
        if (!all || all.length === 0) return [];

        const nowPlayingConfig = cinemaConfig.nowPlaying || {};
        // The user only counts for "Specific User"; admin hides the field for the other priorities
        const filterUser = nowPlayingConfig.priority === 'user' ? nowPlayingConfig.filterUser : '';
        const deviceUsername = getDevicePlexUsername();

        // The server knows which film it is about, such as in film night
        if (nowPlayingConfig.only) {
            return all.filter(s => String(s.ratingKey || s.key) === nowPlayingConfig.only);
        }
        const sessions = withoutDoubles(all.filter(s => counts(s, nowPlayingConfig)));

        // Priority 1: Use filterUser if set
        if (filterUser) {
            return sessions.filter(s => s.username === filterUser);
        }

        // Priority 2: If device has plexUsername configured, filter by that
        if (deviceUsername) {
            const userSessions = sessions.filter(s => s.username === deviceUsername);
            if (userSessions.length > 0) {
                return userSessions;
            }
        }

        return sessions;
    }

    let timelineAutoColor = null;

    // Now Playing rotation timer for multiple streams
    let nowPlayingRotationTimer = null;

    function showSession(session) {
        const id = sessionIdOf(session);
        if (id === lastSessionId) return; // The same film for another viewer
        const media = convertSessionToMedia(session);
        if (!media) return;
        updateCinemaDisplay(media);
        lastSessionId = id;
    }

    function startNowPlayingRotation() {
        if (nowPlayingRotationTimer) {
            clearInterval(nowPlayingRotationTimer);
        }

        const intervalMinutes = turnMinutes();
        if (intervalMinutes <= 0) return;

        // Support decimal minutes (e.g., 0.5 = 30 seconds)
        const intervalMs = intervalMinutes * 60 * 1000;

        log('Starting Now Playing rotation', {
            intervalMinutes,
            intervalMs,
            sessionCount: nowPlayingSessions.length,
        });

        nowPlayingRotationTimer = setInterval(() => {
            if (!nowPlayingActive || nowPlayingSessions.length <= 1) {
                stopNowPlayingRotation();
                return;
            }
            if (window.__posterramaPaused || window.__posterramaPoweredOff) return;

            // Cycle to next session
            currentSessionIndex = (currentSessionIndex + 1) % nowPlayingSessions.length;
            const session = nowPlayingSessions[currentSessionIndex];

            log('Switching to next Now Playing stream', {
                index: currentSessionIndex,
                title: session.title,
            });
            debug('NowPlayingRotation: rotating to next stream', {
                sessionIndex: currentSessionIndex,
                title: session.title,
            });

            showSession(session);
            updateTimelineBorderProgress(session);
        }, intervalMs);
    }

    function stopNowPlayingRotation() {
        if (nowPlayingRotationTimer) {
            clearInterval(nowPlayingRotationTimer);
            nowPlayingRotationTimer = null;
            log('Now Playing rotation stopped');
        }
    }

    let nowPlayingToken = 0; // Changes whenever polling is started or stopped
    let askedSessionsAt = -Infinity; // While the servers have not said yet what is playing
    let sessionsAsked = 0;

    function startNowPlaying() {
        try {
            if (nowPlayingTimer) {
                clearInterval(nowPlayingTimer);
                nowPlayingTimer = null;
            }

            const nowPlayingConfig = cinemaConfig.nowPlaying;
            if (!nowPlayingConfig?.enabled) {
                log('Now Playing disabled');
                return;
            }

            const token = ++nowPlayingToken;
            askedSessionsAt = -Infinity;
            initialNowPlayingCheckDone = false;
            const intervalSeconds = nowPlayingConfig.updateIntervalSeconds || 15;
            const intervalMs = intervalSeconds * 1000;

            log('Starting Now Playing polling', { intervalSeconds });

            // Initialize Timeline Border if enabled
            initTimelineBorder(nowPlayingConfig.timelineBorder);

            // Initialize device data first, then start checking
            initNowPlayingDeviceData().then(() => {
                // Stopped or restarted while waiting
                if (token !== nowPlayingToken) return;
                // Initial check
                debug('NOW PLAYING: Initial check', { timestamp: new Date().toISOString() });
                checkNowPlaying();

                // Set up polling interval
                nowPlayingTimer = setInterval(() => {
                    debug('NOW PLAYING: Poll tick', {
                        intervalSeconds,
                        timestamp: new Date().toISOString(),
                    });
                    checkNowPlaying();
                }, intervalMs);
            });
        } catch (e) {
            error('Failed to start Now Playing', e);
        }
    }

    /**
     * Initialize Timeline Border component
     * @param {object} config - Timeline border configuration
     */
    function initTimelineBorder(config) {
        if (!config?.enabled) {
            // Destroy if exists but now disabled
            if (window.PosterramaTimelineBorder) {
                window.PosterramaTimelineBorder.destroy();
            }
            return;
        }

        // Dynamically load the timeline border script if not loaded
        if (!window.PosterramaTimelineBorder) {
            const script = document.createElement('script');
            script.src =
                '/cinema/timeline-border.js' + (window.PosterramaCore?.fileVersion?.() || '');
            script.async = true;
            script.onload = () => {
                if (window.PosterramaTimelineBorder) {
                    startTimelineBorder(config);
                    log('Timeline border initialized');
                }
            };
            script.onerror = () => {
                warn('Failed to load timeline border module');
            };
            document.head.appendChild(script);
        } else {
            // Already loaded, just init/update
            startTimelineBorder(config);
        }
    }

    let timelineSession = null; // Session whose progress the border shows

    function startTimelineBorder(config) {
        window.PosterramaTimelineBorder.init(config);
        updateTimelineBorderAutoColor(timelineAutoColor);
        // Keep hidden until Now Playing is actually active
        if (nowPlayingActive) {
            window.PosterramaTimelineBorder.show();
            // The first session can have arrived before the script was loaded
            if (timelineSession) updateTimelineBorderProgress(timelineSession);
        } else {
            window.PosterramaTimelineBorder.hide();
        }
    }

    /**
     * Update Timeline Border with session progress
     * @param {object} session - Plex/Jellyfin session with viewOffset, duration, and state
     */
    function updateTimelineBorderProgress(session) {
        timelineSession = session;
        updateIntermission();
        if (!window.PosterramaTimelineBorder) return;

        // Use updateFromSession which handles paused state detection
        window.PosterramaTimelineBorder.updateFromSession(session);
    }

    /**
     * Update Timeline Border auto color from poster dominant color
     * @param {string} color - Dominant color from poster (ton-sur-ton calculated)
     */
    function timelineUsesPosterColor() {
        const { enabled, timelineBorder } = cinemaConfig.nowPlaying || {};
        return !!enabled && !!timelineBorder?.enabled && timelineBorder.colorMode === 'auto';
    }

    function updateTimelineBorderAutoColor(color) {
        if (!color) return;
        timelineAutoColor = color; // Needed again whenever the border is recreated
        if (!window.PosterramaTimelineBorder) return;

        // A lighter shade of the poster color, for better visibility
        window.PosterramaTimelineBorder.setAutoColor(createTonSurTonColor(color, 'light'));
    }

    function stopNowPlaying() {
        nowPlayingToken++;
        if (nowPlayingTimer) {
            clearInterval(nowPlayingTimer);
            nowPlayingTimer = null;
            log('Now Playing stopped');
        }
        stopNowPlayingRotation();
        lastSessionId = null;
        nowPlayingActive = false;
        nowPlayingSessions = [];
        updateIntermission();
        // Destroy timeline border when Now Playing is stopped
        if (window.PosterramaTimelineBorder) {
            window.PosterramaTimelineBorder.destroy();
        }
    }

    // ===== Public API =====
    window.cinemaDisplay = {
        init: initCinemaMode,
        update: updateCinemaDisplay,
        updateConfig: handleConfigUpdate,
        getConfig: () => ({ ...cinemaConfig }),
        isPinned: () => isPinned,
        // A film that plays, or a poster that somebody holds: no moment to load the page again
        isOccupied: () => nowPlayingActive || (isPinned && !pinnedByConfig),
        getPinnedMediaId: () => pinnedMediaId,
        startRotation,
        stopRotation,
        startNowPlaying,
        stopNowPlaying,
        checkNowPlaying,
        // No debug APIs exported
    };

    // ===== Auto-Initialize on DOM Ready =====
    let initPromise = null;
    function initWithCinemaConfig(config) {
        if (!initPromise) initPromise = runInit(config);
        return initPromise;
    }

    async function runInit(config) {
        debug('Config loaded', config);

        // Initialize burn-in prevention (loads dynamically if enabled)
        // Note: burn-in prevention needs the full app config, not just cinema config
        try {
            if (window.PosterramaCore && window.PosterramaCore.initBurnInPrevention) {
                // initBurnInPrevention will fetch full config internally if needed
                await window.PosterramaCore.initBurnInPrevention();
            }
        } catch (_) {
            // Burn-in prevention is optional
        }

        debug('Calling initCinemaMode...');
        try {
            initCinemaMode(config);
            cinemaModeInitialized = true;
            log('initCinemaMode completed successfully');
        } catch (initError) {
            error('initCinemaMode crashed', {
                message: initError?.message,
                stack: initError?.stack,
            });
        }
    }

    async function autoInit() {
        try {
            debug('Auto-init starting...');

            // In admin live preview, do NOT bootstrap from saved config. The admin UI will push
            // an initial settings payload (via Core/settingsUpdated). Bootstrapping here can
            // cause a brief flash of stale pinned posters / styling.
            if (IS_PREVIEW_MODE) {
                debug('Preview mode detected; waiting for first settings update before init');

                // Fallback: if no preview init arrives (e.g., direct /cinema?preview=1), load config.
                setTimeout(() => {
                    if (initPromise) return;
                    (async () => {
                        const cfg = await loadCinemaConfig();
                        await initWithCinemaConfig(cfg);
                    })().catch(() => {
                        /* ignore */
                    });
                }, 2000);

                return;
            }

            let config = await loadCinemaConfig();
            if (window.__posterramaPoweredOff) {
                await window.PosterramaPower.whenOn();
                // The settings can have been changed in the meantime
                config = window.appConfig?.cinema || config;
            }
            await initWithCinemaConfig(config);
        } catch (e) {
            error('Auto-init failed', {
                message: e?.message,
                stack: e?.stack,
            });
        }
    }

    if (document.readyState === 'loading') {
        debug('DOM loading, adding DOMContentLoaded listener');
        document.addEventListener('DOMContentLoaded', autoInit);
    } else {
        // DOM already loaded
        debug('DOM already ready, calling autoInit');
        autoInit();
    }

    // ===== Listen for Media Changes =====
    // Hook into the global media update event if available
    // NOTE: Cinema mode manages its own media queue and display updates.
    // The bootstrap's mediaUpdated event should be ignored entirely in cinema mode
    // to prevent duplicate poster displays.
    window.addEventListener('mediaUpdated', _event => {
        // Cinema mode handles its own media - ignore bootstrap events entirely
        log('mediaUpdated event blocked: Cinema mode manages its own media');
        return;

        // Legacy code kept for reference - cinema should never process mediaUpdated:
        // if (event.detail && event.detail.media) {
        //     updateCinemaDisplay(event.detail.media);
        // }
    });

    // Listen for settingsUpdated event from core.js (preview mode, WebSocket, BroadcastChannel, etc.)
    window.addEventListener('settingsUpdated', event => {
        try {
            const settings = event.detail?.settings;
            if (!settings) return;

            // Check if cinema mode is enabled
            if (settings.cinemaMode === false) return;

            // Still dark since the page was opened: starts with the latest settings later
            if (window.__posterramaPoweredOff && !cinemaModeInitialized) return;

            // Check if cinema config object exists with settings
            if (!settings.cinema && settings.wallartMode && cinemaModeInitialized) {
                handleConfigUpdate(settings); // Can say that it has to be games
            } else if (settings.cinema && typeof settings.cinema === 'object') {
                if (IS_PREVIEW_MODE && !cinemaModeInitialized) {
                    // Bootstrap from pushed cinema settings to avoid any initial render using
                    // stale saved config.
                    void initWithCinemaConfig(settings.cinema).then(() => {
                        handleConfigUpdate(settings);
                    });
                    return;
                }
                handleConfigUpdate(settings);
            }
        } catch (e) {
            error('Failed to handle settingsUpdated', {
                message: e?.message,
                stack: e?.stack,
            });
        }
    });

    // A screen that is turned off plays no trailer; it starts again with the poster
    window.addEventListener('posterrama:power', () => {
        if (!cinemaInitialized) return;
        // Not over a picture of the owner: the trailer belongs to the title behind it
        const isCovered = window.PosterramaCore?.isOwnPosterShown?.();
        createTrailerOverlay(isCovered ? null : currentMedia);
    });

    // Recompute on resize to keep layout correct
    window.addEventListener('resize', () => {
        updatePosterLayout();
        fitHeader();
        fitFooter();
    });

    // Listen for live color updates from admin interface (postMessage)
    window.addEventListener('message', event => {
        // Security: verify origin matches current window
        if (event.origin !== window.location.origin) {
            return;
        }

        const data = event.data;
        if (!data || !data.type) return;

        const root = document.documentElement;

        switch (data.type) {
            case 'CINEMA_PREVIEW_TRANSITION': {
                const transition = mapTransition(String(data.transition || '').trim());
                if (!transition) return;
                if (!ALL_TRANSITIONS.includes(transition)) return;

                const posterEl = document.getElementById('poster');
                if (!posterEl) return;

                const animClass = `cinema-anim-${transition}`;
                ALL_TRANSITIONS.forEach(t => document.body.classList.remove(`cinema-anim-${t}`));
                // Force reflow to restart animation (and any pseudo-element overlays tied to body class)
                void posterEl.offsetWidth;
                document.body.classList.add(animClass);
                openShape(transition);

                log('Previewed cinematic transition', { transition });
                break;
            }
            case 'CINEMA_TITLE_COLOR_UPDATE':
                if (data.color) {
                    root.style.setProperty('--cinema-title-color', data.color);
                    log('Live title color update:', data.color);
                }
                break;

            case 'CINEMA_HEADER_COLOR_UPDATE':
                if (data.color) {
                    cinemaConfig.header.typography.color = data.color;
                    createHeader();
                    log('Live header color update:', data.color);
                }
                break;

            case 'CINEMA_FOOTER_COLOR_UPDATE':
                if (data.color) {
                    cinemaConfig.footer.typography.color = data.color;
                    if (currentMedia) {
                        const cinemaMedia = mapMediaToCinemaFormat(currentMedia);
                        createFooter(cinemaMedia);
                    }
                    log('Live footer color update:', data.color);
                }
                break;

            case 'CINEMA_BACKGROUND_COLOR_UPDATE':
                if (data.color) {
                    root.style.setProperty('--cinema-bg-color', data.color);
                    cinemaConfig.background.solidColor = data.color;
                    // Also update the body background for solid mode
                    if (cinemaConfig.background.mode === 'solid') {
                        document.body.style.backgroundColor = data.color;
                    }
                    log('Live background color update:', data.color);
                }
                break;

            case 'CINEMA_FRAME_COLOR_UPDATE':
                if (data.color) {
                    setFrameColor(data.color);
                    cinemaConfig.poster.frameColor = data.color;
                    log('Live frame color update:', data.color);
                }
                break;

            case 'CINEMA_TINT_COLOR_UPDATE':
                if (data.color) {
                    root.style.setProperty('--cinema-tint-color', data.color);
                    cinemaConfig.globalEffects.tintColor = data.color;
                    log('Live tint color update:', data.color);
                }
                break;
        }
    });

    log('Cinema display module loaded');
})();
