/**
 * Scrolling with depth: layers of posters that move up, each at its own pace. The nearest posters
 * are the largest, with room in between to look through to the layers behind.
 *
 * Every row moves on its own with an endless CSS animation, so the graphics chip does all the work
 * and nothing is drawn again while it moves. A row that has left the screen at the top goes on from
 * below the screen, and gets other posters there.
 */

(function () {
    'use strict';

    const GAP = 0.09; // Between the posters, of their width
    // Width of a poster on a plane at the screen, of the width of the screen
    const WIDTHS = {
        wide: { low: 0.17, medium: 0.135, high: 0.105, ludicrous: 0.08 },
        standing: { low: 0.26, medium: 0.2, high: 0.155, ludicrous: 0.115 },
    };

    const state = {
        isActive: false,
        layers: [],
        config: null,
        density: 'high',
        posterQueue: [],
        allPosters: [],
        placed: null, // Own posters used so far, while the wall is being filled
        boost: null, // Animation frame while it scrolls ahead
        checkTimer: null,
        rate: 1,
    };

    const speed = () => Math.max(0.1, parseFloat(state.config.speed) || 1);

    /**
     * @param {Object} config - wallartMode of the settings
     * @param {Array} posters - Items to show
     */
    function init(config, posters) {
        cleanup();
        state.config = config.parallaxDepth || {};
        state.density = config.density;
        setPosters(posters);
        state.isActive = true;
        state.placed = [];
        createLayers();
        state.placed = null;
        setRate(speed());
        checkPause();
        state.checkTimer = setInterval(checkPause, 250);
    }

    // All rows stop and go on together
    function checkPause() {
        const container = document.getElementById('parallax-perspective-container');
        const isPaused = !!(window.__posterramaPaused || window.__posterramaPoweredOff);
        container?.classList.toggle('is-paused', isPaused);
    }

    function createLayers() {
        const container = document.createElement('div');
        container.id = 'parallax-perspective-container';
        const count = parseInt(state.config.layerCount) || 3;
        for (let i = 0; i < count; i++) {
            const layer = createLayer(i, count);
            container.appendChild(layer.container);
            state.layers.push(layer);
        }
        document.body.appendChild(container);
    }

    /**
     * @param {number} index - 0 is the one at the back
     * @param {number} count - Number of layers
     */
    function createLayer(index, count) {
        const { innerWidth: screenWidth, innerHeight: screenHeight } = window;
        const depth = count > 1 ? index / (count - 1) : 0.5; // 0 at the back, 1 in front
        const perspective = parseInt(state.config.perspective) || 1000;
        const depthScale = parseFloat(state.config.depthScale) || 1.3;
        // What is nearer than the screen looks larger, and passes by faster. The posters are laid
        // out in the size in which they are seen: enlarging them would make them blurry.
        const nearness =
            (1 + depth * (depthScale - 1)) *
            (perspective / Math.max(perspective - (-200 + depth * 400), perspective / 4));

        const widths = WIDTHS[screenHeight > screenWidth ? 'standing' : 'wide'];
        const wanted = screenWidth * (widths[state.density] || widths.high) * nearness;
        const columns = Math.max(1, Math.round(screenWidth / (wanted * (1 + GAP))));
        const width = Math.round(screenWidth / columns / (1 + GAP));
        const gap = screenWidth / columns - width;
        const rowHeight = Math.round(width * 1.5 + gap);

        // In front there is room to look through: every other place, and one in three behind that
        const fromFront = count - 1 - index;
        const open = count === 1 ? 0 : fromFront === 0 ? 2 : fromFront === 1 && count > 2 ? 3 : 0;
        const isFilled = (row, column) =>
            !open || (open === 2 ? (row + column) % 2 === 0 : (row + column) % 3 !== 0);
        // The pattern goes on from the last row to the first one
        let rows = Math.ceil(screenHeight / rowHeight) + 2;
        while (open && rows % open) rows++;

        const container = document.createElement('div');
        container.className = 'parallax-layer';
        container.dataset.layer = index;
        container.style.setProperty(
            '--shade',
            (0.62 * (1 - depth) * (count > 1 ? 1 : 0)).toFixed(2)
        );

        // In pixels per second
        const pace = screenHeight * 0.021 * (0.3 + depth * 0.7) * nearness;
        const cycle = (rows * rowHeight) / pace;
        const layer = { container, columns, rowHeight, width, imageWidth: width };
        container.style.setProperty('--travel', `${-rows * rowHeight}px`);

        for (let r = 0; r < rows; r++) {
            const row = document.createElement('div');
            row.className = 'parallax-row';
            row.style.cssText = `top: ${(rows - 1) * rowHeight}px; height: ${rowHeight}px; animation-duration: ${cycle.toFixed(3)}s; animation-delay: ${(-(cycle * (rows - 1 - r)) / rows).toFixed(3)}s;`;
            for (let c = 0; c < columns; c++) {
                if (!isFilled(r, c)) continue;
                const poster = getNextPoster();
                if (!poster) break;
                const el = createPosterElement(poster, width, layer.imageWidth);
                el.style.left = `${Math.round(c * (width + gap) + gap / 2)}px`;
                row.appendChild(el);
            }
            row.addEventListener('animationiteration', () => renewRow(layer, row));
            container.appendChild(row);
        }
        return layer;
    }

    // Our own image proxy can deliver a thumbnail, other URLs are used as they are
    function thumbnailUrl(url, width) {
        return window.PosterramaCore?.sizedImage
            ? window.PosterramaCore.sizedImage(url, width)
            : url;
    }

    // Whether an image can be shown. Without it the server sends a replacement, which this rejects.
    function loadImage(url) {
        if (window.PosterramaCore?.loadImage) return window.PosterramaCore.loadImage(url);
        return new Promise(resolve => {
            const img = new Image();
            img.onload = () => resolve(true);
            img.onerror = () => resolve(false);
            img.src = url;
        });
    }

    // Give a tile another poster. It keeps the old one until the new one has loaded.
    function replacePosterImage(img, poster, width) {
        const shown = img.shownPoster;
        img.dataset.poster = poster.posterUrl; // Taken, so no other tile chooses it
        loadImage(thumbnailUrl(poster.posterUrl, width)).then(loaded => {
            if (img.dataset.poster !== poster.posterUrl) return;
            if (loaded) setPosterImage(img, poster, width);
            else img.dataset.poster = shown;
        });
    }

    function setPosterImage(img, poster, width) {
        img.shownPoster = poster.posterUrl;
        img.dataset.poster = poster.posterUrl;
        img.src = thumbnailUrl(poster.posterUrl, width);
        img.alt = poster.title || 'Poster';
    }

    function createPosterElement(poster, width, imageWidth) {
        const posterEl = document.createElement('div');
        posterEl.className = 'parallax-poster';
        posterEl.style.width = `${width}px`;
        posterEl.style.height = `${Math.round(width * 1.5)}px`;
        const img = document.createElement('img');
        setPosterImage(img, poster, imageWidth);
        posterEl.appendChild(img);
        return posterEl;
    }

    /**
     * Shuffle array using Fisher-Yates algorithm
     */
    function shuffleArray(array) {
        const shuffled = [...array];
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        return shuffled;
    }

    /**
     * Replace the pool of posters, without touching the ones on screen
     * @param {Array} posters - New list from the server
     */
    function setPosters(posters) {
        const seen = new Set();
        state.allPosters = posters.filter(poster => {
            if (!poster || !poster.posterUrl || seen.has(poster.posterUrl)) return false;
            seen.add(poster.posterUrl);
            return true;
        });
        state.posterQueue = shuffleArray(state.allPosters);
    }

    /**
     * Get next poster, reshuffling the pool once all have been shown
     * Prevents duplicates currently visible on screen
     * @param {Set<string>} visiblePosters - Set of currently visible poster URLs
     * @returns {Object|null} Poster object
     */
    function getNextPoster(visiblePosters = new Set()) {
        if (state.allPosters.length === 0) return null;
        const own = window.PosterramaCore?.ownPosterForWall?.([
            ...visiblePosters,
            ...(state.placed || []),
        ]);
        if (own) {
            state.placed?.push(own.posterUrl);
            return own;
        }

        if (state.posterQueue.length === 0) {
            state.posterQueue = shuffleArray(state.allPosters);
        }

        // Find next poster that isn't currently visible on screen
        let poster = null;
        let attempts = 0;
        const maxAttempts = Math.min(50, state.posterQueue.length);

        while (attempts < maxAttempts && poster === null) {
            const candidate = state.posterQueue.shift();
            if (!candidate) break;

            // If not visible on screen, use it
            if (!visiblePosters.has(candidate.posterUrl)) {
                poster = candidate;
            } else {
                // Put back at end of queue and try next
                state.posterQueue.push(candidate);
            }
            attempts++;
        }

        // If all posters are visible (small pool), just return next one
        if (!poster && state.posterQueue.length > 0) {
            poster = state.posterQueue.shift();
        }

        return poster || null;
    }

    /** Other posters for a row that is below the screen now */
    function renewRow(layer, row) {
        // What is on screen in all layers, to prevent duplicates
        const visiblePosters = new Set();
        state.layers.forEach(({ container }) => {
            container
                .querySelectorAll('.parallax-poster img')
                .forEach(img => visiblePosters.add(img.dataset.poster));
        });
        row.querySelectorAll('img').forEach(img => {
            const newPoster = getNextPoster(visiblePosters);
            if (!newPoster) return;
            visiblePosters.delete(img.dataset.poster);
            replacePosterImage(img, newPoster, layer.imageWidth);
            visiblePosters.add(newPoster.posterUrl);
        });
    }

    // How fast all rows go, 1 as in the style. They keep their place.
    function setRate(rate) {
        state.rate = rate;
        state.layers.forEach(({ container }) =>
            container
                .querySelectorAll('.parallax-row')
                .forEach(row =>
                    row.getAnimations?.().forEach(animation => animation.updatePlaybackRate(rate))
                )
        );
    }

    /** Scroll ahead quickly for a moment (remote control "next") */
    function advance() {
        cancelAnimationFrame(state.boost);
        const start = performance.now();
        const step = now => {
            const done = Math.min(1, (now - start) / 1800);
            // Quickly up to speed, slowly back
            setRate(speed() * (1 + 26 * Math.sin(Math.PI * Math.sqrt(done)) ** 2));
            state.boost = done < 1 ? requestAnimationFrame(step) : null;
            if (done === 1) setRate(speed());
        };
        state.boost = requestAnimationFrame(step);
    }

    function cleanup() {
        state.isActive = false;
        cancelAnimationFrame(state.boost);
        clearInterval(state.checkTimer);
        state.checkTimer = null;
        document.getElementById('parallax-perspective-container')?.remove();
        state.layers = [];
        state.posterQueue = [];
        state.allPosters = [];
    }

    /** Another speed, while it goes on. Everything else needs new layers. */
    function updateConfig(newConfig) {
        state.config = newConfig;
        setRate(speed());
    }

    window.ParallaxScrolling = {
        init,
        cleanup,
        updateConfig,
        setPosters,
        advance,
        isActive: () => state.isActive,
    };
})();
