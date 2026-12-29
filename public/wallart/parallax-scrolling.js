/**
 * Parallax Scrolling Mode for Wallart
 *
 * Implements true parallax depth effect with continuous vertical scrolling.
 * Multiple layers scroll at different speeds creating 3D depth perception.
 *
 * Architecture:
 * - 2-4 depth layers (configurable)
 * - Each layer is an independent scrolling container
 * - Background layers scroll slower than foreground
 * - Infinite scroll with dynamic poster loading
 * - GPU-accelerated transforms for smooth 60fps
 */

(function () {
    'use strict';

    // Module state
    const state = {
        isActive: false,
        layers: [],
        config: null,
        density: 'high',
        posterQueue: [],
        allPosters: [],
        placed: null, // Own posters used so far, while the wall is being filled
        boost: 0, // Extra distance to scroll quickly after "next" (pixels)
        animationFrame: null,
        lastTime: 0,
        scrollSpeed: 20, // Base pixels per second
    };

    /**
     * Initialize parallax scrolling mode
     * @param {Object} config - Configuration from window.appConfig.wallartMode
     * @param {Array} posters - Array of poster items to display
     */
    function init(config, posters) {
        console.log('[ParallaxScrolling] Initializing with config:', config);

        // Clean up any existing instance
        cleanup();

        state.config = config.parallaxDepth || {};
        state.density = config.density;
        setPosters(posters);
        state.boost = 0;
        state.isActive = true;

        // Create layer containers
        state.placed = [];
        createLayers();
        state.placed = null;

        // Start animation loop
        startScrolling();

        console.log('[ParallaxScrolling] Initialized with', state.layers.length, 'layers');
    }

    /**
     * Create depth layer containers
     */
    function createLayers() {
        const layerCount = parseInt(state.config.layerCount) || 3;
        const perspective = parseInt(state.config.perspective) || 1000;
        const depthScale = parseFloat(state.config.depthScale) || 1.3;

        // Create perspective container
        const perspectiveContainer = document.createElement('div');
        perspectiveContainer.id = 'parallax-perspective-container';
        perspectiveContainer.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100vh;
            overflow: hidden;
            perspective: ${perspective}px;
            perspective-origin: 50% 50%;
            transform-style: preserve-3d;
            background: #000;
            z-index: 10000;
        `;

        // Create each depth layer
        for (let i = 0; i < layerCount; i++) {
            const layer = createLayer(i, layerCount, depthScale);
            perspectiveContainer.appendChild(layer.container);
            state.layers.push(layer);
        }

        document.body.appendChild(perspectiveContainer);
    }

    /**
     * Create a single depth layer
     * @param {number} layerIndex - Layer index (0 = background)
     * @param {number} totalLayers - Total number of layers
     * @param {number} depthScale - Scale multiplier for depth
     * @returns {Object} Layer object with container and state
     */
    function createLayer(layerIndex, totalLayers, depthScale) {
        const container = document.createElement('div');
        container.className = 'parallax-layer';
        container.dataset.layer = layerIndex;

        // Calculate depth position and scale
        const depthRatio = totalLayers > 1 ? layerIndex / (totalLayers - 1) : 0.5; // 0 to 1
        const translateZ = -200 + depthRatio * 400; // -200 to +200
        const scale = 1 + depthRatio * (depthScale - 1); // Scale increases with depth

        // Speed multiplier: background slower, foreground faster
        const speedMultiplier = 0.3 + depthRatio * 0.7; // 0.3x to 1.0x

        // Calculate responsive grid columns based on viewport
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;

        // Determine optimal poster width based on resolution
        let posterWidth;
        if (viewportWidth >= 3840) {
            // 4K and above: smaller posters, more columns
            posterWidth = 280;
        } else if (viewportWidth >= 2560) {
            // 2K: medium posters
            posterWidth = 250;
        } else if (viewportWidth >= 1920) {
            // 1080p: standard posters
            posterWidth = 220;
        } else {
            // Lower resolutions: larger posters
            posterWidth = 200;
        }
        const densityScale = { low: 1.6, medium: 1.25, high: 1, ludicrous: 0.75 };
        posterWidth = Math.round(posterWidth * (densityScale[state.density] || 1));

        const columns = Math.max(1, Math.floor(viewportWidth / (posterWidth + 20))); // 20px gap
        const gap = 20;
        const padding = 20;

        // The layer moves up by one row at most, then its first row is moved to the bottom. So it
        // needs to cover the screen (1.6x to make up for the perspective), plus a spare row above
        // and below.
        const posterHeight = Math.round(posterWidth * 1.5); // 2:3 aspect ratio
        const rowHeight = posterHeight + gap;
        const rowsNeeded = Math.ceil((viewportHeight * 1.6) / rowHeight) + 2;
        const posterCount = columns * rowsNeeded;

        container.style.cssText = `
            position: absolute;
            top: ${-rowHeight}px;
            left: 0;
            width: 100%;
            height: ${rowsNeeded * rowHeight}px;
            transform: ${layerTransform(0, translateZ, scale)};
            will-change: transform;
            display: grid;
            grid-template-columns: repeat(${columns}, ${posterWidth}px);
            gap: ${gap}px;
            padding: ${padding}px;
            align-content: start;
            justify-content: center;
        `;

        // Posters are shown small, so load thumbnails instead of the originals. What is nearer than
        // the screen looks larger.
        const perspective = parseInt(state.config.perspective) || 1000;
        const nearness = perspective / Math.max(perspective - translateZ, perspective / 4);
        const imageWidth = posterWidth * scale * nearness;

        // Fill layer with calculated poster count
        console.log(
            `[ParallaxScrolling] Layer ${layerIndex}: ${columns} columns × ${rowsNeeded} rows = ${posterCount} posters`
        );

        for (let i = 0; i < posterCount; i++) {
            const poster = getNextPoster();
            if (!poster) {
                console.warn(
                    `[ParallaxScrolling] Not enough posters for layer ${layerIndex}, only got ${i}/${posterCount}`
                );
                break;
            }

            const posterEl = createPosterElement(poster, posterWidth, imageWidth);
            container.appendChild(posterEl);
        }

        return {
            container,
            layerIndex,
            speedMultiplier,
            columns,
            rowHeight,
            imageWidth,
            scrollPosition: 0,
            translateZ,
            scale,
        };
    }

    function layerTransform(offset, translateZ, scale) {
        // The offset comes last, so it is in unscaled pixels like the row height
        return `translateZ(${translateZ}px) scale(${scale}) translateY(${-offset}px)`;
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

    /**
     * Create a poster element
     * @param {Object} poster - Poster data
     * @param {number} width - Poster width in pixels
     * @param {number} imageWidth - Width of the image to request
     * @returns {HTMLElement} Poster element
     */
    function createPosterElement(poster, width = 250, imageWidth = 400) {
        const posterEl = document.createElement('div');
        posterEl.className = 'parallax-poster';
        const height = Math.round(width * 1.5);
        posterEl.style.cssText = `
            width: ${width}px;
            height: ${height}px;
            background: #111;
            border-radius: 8px;
            overflow: hidden;
            box-shadow: 0 4px 20px rgba(0,0,0,0.5);
        `;

        const img = document.createElement('img');
        setPosterImage(img, poster, imageWidth);
        img.style.cssText = `
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
        `;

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

    /**
     * Start scrolling animation loop
     */
    function startScrolling() {
        state.lastTime = performance.now();

        function animate(currentTime) {
            if (!state.isActive) return;

            // In seconds. Capped, so the wall does not jump after the page has been hidden.
            const deltaTime = Math.min(0.1, (currentTime - state.lastTime) / 1000);
            state.lastTime = currentTime;

            // Update each layer
            if (!window.__posterramaPaused && !window.__posterramaPoweredOff)
                updateLayers(deltaTime);

            state.animationFrame = requestAnimationFrame(animate);
        }

        state.animationFrame = requestAnimationFrame(animate);
    }

    /**
     * Update all layers' scroll positions
     * @param {number} deltaTime - Time since last frame in seconds
     */
    function updateLayers(deltaTime) {
        const speed = parseFloat(state.config.speed) || 1.0;
        let distance = state.scrollSpeed * speed * deltaTime;

        // "Next" scrolls ahead quickly, easing out
        if (state.boost > 0) {
            const step = Math.min(state.boost, Math.max(1, state.boost * deltaTime * 4));
            state.boost -= step;
            distance += step;
        }

        state.layers.forEach(layer => {
            layer.scrollPosition += distance * layer.speedMultiplier;

            // Once a full row has scrolled off the screen, reuse it at the bottom. The layer jumps
            // back by exactly one row at the same moment, so nothing visibly moves.
            while (layer.scrollPosition >= layer.rowHeight) {
                layer.scrollPosition -= layer.rowHeight;
                recycleFirstRow(layer);
            }

            layer.container.style.transform = layerTransform(
                layer.scrollPosition,
                layer.translateZ,
                layer.scale
            );
        });
    }

    /**
     * Move the first row of a layer to the bottom and give it new posters
     * @param {Object} layer - Layer object
     */
    function recycleFirstRow(layer) {
        // Collect the posters on screen in all layers to prevent duplicates
        const visiblePosters = new Set();
        state.layers.forEach(({ container }) => {
            container.querySelectorAll('.parallax-poster img').forEach(img => {
                visiblePosters.add(img.dataset.poster);
            });
        });

        for (let i = 0; i < layer.columns; i++) {
            const posterEl = layer.container.firstElementChild;
            if (!posterEl) return;
            const img = posterEl.querySelector('img');
            const newPoster = getNextPoster(visiblePosters);
            if (img && newPoster) {
                visiblePosters.delete(img.dataset.poster);
                replacePosterImage(img, newPoster, layer.imageWidth);
                visiblePosters.add(newPoster.posterUrl);
            }
            layer.container.appendChild(posterEl);
        }
    }

    /**
     * Scroll ahead quickly by about one row (remote control "next")
     */
    function advance() {
        if (state.layers.length > 0) state.boost = state.layers[0].rowHeight;
    }

    /**
     * Stop scrolling and clean up
     */
    function cleanup() {
        console.log('[ParallaxScrolling] Cleaning up');

        state.isActive = false;

        if (state.animationFrame) {
            cancelAnimationFrame(state.animationFrame);
            state.animationFrame = null;
        }

        // Remove container
        const container = document.getElementById('parallax-perspective-container');
        if (container) {
            container.remove();
        }

        // Reset state
        state.layers = [];
        state.scrollPosition = 0;
        state.posterQueue = [];
        state.allPosters = [];
    }

    /**
     * Update configuration on the fly
     * @param {Object} newConfig - New parallax configuration
     */
    function updateConfig(newConfig) {
        console.log('[ParallaxScrolling] Updating config:', newConfig);

        state.config = newConfig;

        // Update perspective
        const container = document.getElementById('parallax-perspective-container');
        if (container) {
            const perspective = parseInt(newConfig.perspective) || 1000;
            container.style.perspective = `${perspective}px`;
        }
    }

    // Export public API
    window.ParallaxScrolling = {
        init,
        cleanup,
        updateConfig,
        setPosters,
        advance,
        isActive: () => state.isActive,
    };

    console.log('[ParallaxScrolling] Module loaded');
})();
