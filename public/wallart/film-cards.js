/**
 * Film Cards Module - Director/Genre/Actor spotlight for movies
 * Fullscreen animated cards showing grouped films (like artist-cards for music)
 */

console.log('[Film Cards] Script loaded - setting up message listener');

(function () {
    'use strict';

    // Images at the size they are shown here
    const sized = (url, width, height) =>
        window.PosterramaCore?.sizedImage
            ? window.PosterramaCore.sizedImage(url, width, height)
            : url;
    // The look of the cards: 'classic' with a colored panel, or 'cinema' with a picture that fills
    // the screen (spotlight-card.js)
    let look = 'classic';
    const isCinema = () => look === 'cinema' && !!window.SpotlightCard;
    const isPortraitScreen = () => window.innerHeight > window.innerWidth;
    // A standing screen cuts a piece out of the wide picture, so its height counts there
    const screenImage = url =>
        isCinema()
            ? window.SpotlightCard.screenImage(url)
            : sized(url, window.innerWidth, window.innerHeight);
    // Width of one of the tiles at the bottom: five on a portrait screen, else eight
    const tileWidth = () =>
        isCinema()
            ? window.SpotlightCard.tileWidth()
            : window.innerWidth * (isPortraitScreen() ? 0.168 : 0.107);
    const tileImage = url => sized(url, tileWidth());
    // People and genres: a name, or something with a name. A list can come from a posterpack that
    // somebody else made, so holes in it do not count
    const nameOf = one => (typeof one === 'string' ? one : one?.name);
    const named = list =>
        (Array.isArray(list) ? list : []).filter(one => nameOf(one) && isText(nameOf(one)));
    const isText = value => typeof value === 'string';
    // A film that is in two libraries is still one film
    const oncePerFilm = films => {
        const seen = new Set();
        return films.filter(film => {
            if (!film?.title) return true;
            const id = `${film.type || ''}|${film.title.toLowerCase()}|${film.year || ''}`;
            return !seen.has(id) && seen.add(id);
        });
    };
    // Whether an image can be shown. Without it the server sends a replacement, which this rejects.
    const loadImage = url =>
        window.PosterramaCore?.loadImage
            ? window.PosterramaCore.loadImage(url)
            : new Promise(resolve => {
                  const img = new Image();
                  img.onload = () => resolve(true);
                  img.onerror = () => resolve(false);
                  img.src = url;
              });
    // Whether a new card has pictures to show: without its media server it would have none. A few
    // missing ones are no reason to skip it.
    const hasPictures = async card => {
        const images = [...card.querySelectorAll('.film-poster-grid img')];
        const loaded = await Promise.all(images.map(img => loadImage(img.getAttribute('src'))));
        return loaded.filter(Boolean).length * 2 >= images.length;
    };

    window.FilmCards = {
        _isPreview: false,
        _groupRotationIntervalId: null,
        _posterRotationIntervalId: null,
        _next: null,
        _updateMedia: null,

        // Show the next group right away (remote control)
        next() {
            if (this._next) this._next();
        },

        // Use a refreshed media list from the next group on
        updateMedia(mediaQueue) {
            if (this._updateMedia) this._updateMedia(mediaQueue);
        },

        stop() {
            this._next = null;
            this._updateMedia = null;
            try {
                if (this._groupRotationIntervalId) {
                    clearInterval(this._groupRotationIntervalId);
                }
            } catch (_) {
                // ignore
            }
            this._groupRotationIntervalId = null;

            try {
                if (this._posterRotationIntervalId) {
                    clearInterval(this._posterRotationIntervalId);
                }
            } catch (_) {
                // ignore
            }
            this._posterRotationIntervalId = null;
            window.SpotlightCard?.stop();
        },

        sampleMedia(items, targetCount) {
            if (!Array.isArray(items)) return [];
            const n = items.length;
            if (!Number.isFinite(targetCount) || targetCount <= 0) return [];
            if (n <= targetCount) return items;

            // Deterministic-ish downsample (fast, avoids shuffle of huge arrays)
            const step = Math.max(1, Math.floor(n / targetCount));
            const out = [];
            for (let i = 0; i < n && out.length < targetCount; i += step) {
                out.push(items[i]);
            }
            return out;
        },

        /**
         * Initialize film cards display
         * @param {object} params - Configuration parameters
         * @returns {object} State object with currentPosters and usedPosters
         */
        initialize(params) {
            // Important: preview/admin can reinitialize rapidly on live setting changes.
            // Clear any previous timers to avoid accumulating intervals and freezing the browser.
            this.stop();
            console.log('[Film Cards] Initialize called with:', {
                hasContainer: !!params.container,
                mediaCount: params.mediaQueue?.length || 0,
                hasConfig: !!params.appConfig,
            });

            const { container, mediaQueue = [], appConfig = {} } = params;

            const isPreview =
                params?.isPreview === true ||
                window.IS_PREVIEW === true ||
                (window.PosterramaCore &&
                    typeof window.PosterramaCore.isPreviewMode === 'function' &&
                    window.PosterramaCore.isPreviewMode());

            this._isPreview = !!isPreview;

            if (!container || !mediaQueue.length) {
                console.log('[Film Cards] Early return - no container or media');
                return { currentPosters: [], usedPosters: new Set() };
            }

            // Admin preview runs inside an iframe and can easily freeze the main admin tab.
            // Keep film-cards preview intentionally lightweight.
            const selectMedia = queue => {
                const films = oncePerFilm(queue);
                return isPreview ? this.sampleMedia(films, 260) : films;
            };

            // Get film cards config
            const filmCardsCfg = appConfig?.wallartMode?.layoutSettings?.filmCards || {};
            const groupBy = filmCardsCfg.groupBy || 'director';
            look = filmCardsCfg.look === 'cinema' ? 'cinema' : 'classic';
            const minGroupSize = parseInt(filmCardsCfg.minGroupSize) || 3;
            const cardRotationSeconds = parseInt(filmCardsCfg.cardRotationSeconds) || 60;
            const posterRotationSeconds = parseInt(filmCardsCfg.posterRotationSeconds) || 15;
            const accentColor = filmCardsCfg.accentColor || '#b40f0f';

            console.log('[Film Cards] Config:', {
                groupBy,
                minGroupSize,
                cardRotationSeconds,
                posterRotationSeconds,
                accentColor,
            });

            // Group films by selected criteria. In random mode the criterion is picked once.
            const modes = ['director', 'genre', 'actor', 'collection'];
            const preferred = modes.includes(groupBy)
                ? groupBy
                : modes[Math.floor(Math.random() * modes.length)];

            const groupMedia = (queue, mode, minSize) => {
                const films = selectMedia(queue);
                let groupsMap;
                if (mode === 'director') groupsMap = this.groupByDirector(films, minSize);
                else if (mode === 'genre') groupsMap = this.groupByGenre(films, minSize);
                else if (mode === 'actor') groupsMap = this.groupByActor(films, minSize);
                else groupsMap = this.groupByCollection(films, minSize);
                let result = Array.from(groupsMap.values());
                // In preview mode: cap group count to keep DOM + timers small.
                if (isPreview) {
                    result = result.sort((a, b) => b.films.length - a.films.length).slice(0, 12);
                }
                return result.sort(() => Math.random() - 0.5);
            };

            // A small library can have no group of the wanted size: use the largest groups there
            // are, and in random mode also another criterion
            const largestGroups = (queue, candidates) => {
                for (let minSize = Math.max(1, minGroupSize); minSize >= 1; minSize--) {
                    for (const mode of candidates) {
                        const result = groupMedia(queue, mode, minSize);
                        if (result.length > 0) return { mode, groups: result };
                    }
                }
                return null;
            };
            const others = modes.filter(mode => mode !== preferred);
            const buildGroups = queue =>
                modes.includes(groupBy)
                    ? // A library without collections, for one: then cards by genre
                      largestGroups(queue, [preferred]) ||
                      largestGroups(queue, ['genre', ...others.filter(mode => mode !== 'genre')])
                    : largestGroups(queue, [preferred, ...others]);

            const built = buildGroups(mediaQueue);
            if (!built) {
                console.warn('[Film Cards] No groups found after grouping');
                return { currentPosters: [], usedPosters: new Set() };
            }
            let { mode: activeMode, groups } = built;
            console.log('[Film Cards] Grouped into', groups.length, 'groups by', activeMode);

            // Clear container and set up fullscreen layout
            container.innerHTML = '';
            container.style.cssText = `
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                background: #000 !important;
                width: 100vw !important;
                height: 100vh !important;
                position: fixed !important;
                top: 0 !important;
                left: 0 !important;
                overflow: hidden !important;
                box-sizing: border-box !important;
                z-index: 1000 !important;
                padding: ${isCinema() ? 0 : '2.5vh'} !important;
            `;

            const currentPosters = [];
            const usedPosters = new Set();

            // Show 1 group at a time
            let currentGroupIndex = 0;
            let currentCard = null;

            const createCard = () =>
                this.createFilmCard(groups[currentGroupIndex], activeMode, accentColor);

            const showGroup = (card = createCard()) => {
                console.log('[Film Cards] Showing group', currentGroupIndex);

                // Stop any previous poster rotation immediately (don't wait for next interval tick).
                if (this._posterRotationIntervalId) {
                    try {
                        clearInterval(this._posterRotationIntervalId);
                    } catch (_) {
                        // ignore
                    }
                    this._posterRotationIntervalId = null;
                }
                const groupData = groups[currentGroupIndex];
                console.log('[Film Cards] Creating card for group:', groupData.name);
                currentCard = card;
                if (isCinema()) {
                    window.SpotlightCard.show(container, currentCard);
                } else {
                    container.innerHTML = '';
                    container.appendChild(currentCard);
                }

                // Start poster rotation for this group's card
                this._posterRotationIntervalId = this.startPosterRotation(
                    currentCard,
                    groupData,
                    posterRotationSeconds
                );
            };

            // Initial display
            console.log('[Film Cards] Starting initial display');
            showGroup();

            // Rotate to next group
            const startGroupRotation = () => {
                clearInterval(this._groupRotationIntervalId);
                const timer = setInterval(async () => {
                    if (window.__posterramaPaused || window.__posterramaPoweredOff) return;
                    currentGroupIndex = (currentGroupIndex + 1) % groups.length;
                    const list = groups;
                    const card = createCard();
                    // The old card stays while there are no pictures for a new one
                    if (!(await hasPictures(card))) return;
                    if (timer !== this._groupRotationIntervalId || list !== groups) return;
                    if (window.__posterramaPaused || window.__posterramaPoweredOff) return;
                    showGroup(card);
                }, cardRotationSeconds * 1000);
                this._groupRotationIntervalId = timer;
            };
            const showNextGroup = () => {
                currentGroupIndex = (currentGroupIndex + 1) % groups.length;
                showGroup();
            };
            startGroupRotation();

            this._next = () => {
                showNextGroup();
                startGroupRotation();
            };
            this._updateMedia = queue => {
                const rebuilt = buildGroups(queue);
                if (!rebuilt) return;
                activeMode = rebuilt.mode;
                groups = rebuilt.groups;
                currentGroupIndex = -1; // The next rotation starts with the first new group
            };

            // Track all films from all groups
            groups.forEach(groupData => {
                groupData.films.forEach(film => {
                    currentPosters.push(film);
                    usedPosters.add(film.key || film.id);
                });
            });

            return { currentPosters, usedPosters };
        },

        /**
         * Group films by director
         * @param {array} films - Array of film objects
         * @param {number} minSize - Minimum group size
         * @returns {Map} Map of director name to group data
         */
        groupByDirector(mediaQueue, minSize) {
            const groupMap = new Map();

            console.log('[Film Cards] Grouping', mediaQueue.length, 'films by director');

            const validItems = mediaQueue.filter(item => item != null);
            console.log('[Film Cards] Valid items after filtering:', validItems.length);

            validItems.forEach(item => {
                // Get directors array (can have multiple directors)
                const directorsDetailed = named(item.directorsDetailed);
                // Use first director as primary
                const [directorName] = named(item.directors).map(nameOf);
                if (!directorName) return;
                const directorDetailed = directorsDetailed.find(d => d.name === directorName);

                if (!groupMap.has(directorName)) {
                    groupMap.set(directorName, {
                        name: directorName,
                        films: [],
                        backdrop: null,
                        photo: directorDetailed?.thumbUrl || null,
                        genres: new Set(),
                    });
                }

                const groupData = groupMap.get(directorName);
                groupData.films.push(item);

                // Store director photo from first film with thumbnail
                if (!groupData.photo && directorDetailed?.thumbUrl) {
                    groupData.photo = directorDetailed.thumbUrl;
                }

                // Use backdrop from highest rated film
                if (!groupData.backdrop || (item.rating && item.rating > 7.5)) {
                    groupData.backdrop =
                        item.backgroundUrl || item.backdropUrl || item.backgroundArt;
                }

                // Collect genres
                if (item.genres && Array.isArray(item.genres)) {
                    item.genres.forEach(g => groupData.genres.add(g));
                }
            });

            // Filter by minimum group size
            const filtered = new Map();
            groupMap.forEach((data, name) => {
                if (data.films.length >= minSize) {
                    filtered.set(name, data);
                }
            });

            console.log(
                `[Film Cards] Directors: ${groupMap.size} total, ${filtered.size} after min size filter (${minSize})`
            );

            // Log directors with potentially incomplete collections
            const largeGroups = Array.from(filtered.values())
                .filter(g => g.films.length >= 5)
                .sort((a, b) => b.films.length - a.films.length)
                .slice(0, 10);
            if (largeGroups.length > 0) {
                console.log(
                    '[Film Cards] Top directors:',
                    largeGroups.map(g => `${g.name} (${g.films.length} films)`).join(', ')
                );
            }

            return filtered;
        },

        /**
         * Group films by genre
         * @param {array} films - Array of film objects
         * @param {number} minSize - Minimum group size
         * @returns {Map} Map of genre name to group data
         */
        groupByGenre(mediaQueue, minSize) {
            const groupMap = new Map();

            console.log('[Film Cards] Grouping', mediaQueue.length, 'films by genre');

            const validItems = mediaQueue.filter(item => item != null);

            validItems.forEach(item => {
                // Use first genre as primary
                const [genreName] = named(item.genres).map(nameOf);
                if (!genreName) return;

                if (!groupMap.has(genreName)) {
                    groupMap.set(genreName, {
                        name: genreName,
                        films: [],
                        backdrop: null,
                        genres: new Set([genreName]),
                    });
                }

                const groupData = groupMap.get(genreName);
                groupData.films.push(item);

                // Use backdrop from highest rated film
                if (!groupData.backdrop || (item.rating && item.rating > 7.5)) {
                    groupData.backdrop =
                        item.backgroundUrl || item.backdropUrl || item.backgroundArt;
                }
            });

            // Filter by minimum group size
            const filtered = new Map();
            groupMap.forEach((data, name) => {
                if (data.films.length >= minSize) {
                    filtered.set(name, data);
                }
            });

            console.log(
                `[Film Cards] Genres: ${groupMap.size} total, ${filtered.size} after min size filter (${minSize})`
            );

            // Log top genres
            const largeGroups = Array.from(filtered.values())
                .filter(g => g.films.length >= 5)
                .sort((a, b) => b.films.length - a.films.length)
                .slice(0, 10);
            if (largeGroups.length > 0) {
                console.log(
                    '[Film Cards] Top genres:',
                    largeGroups.map(g => `${g.name} (${g.films.length} films)`).join(', ')
                );
            }

            return filtered;
        },

        /**
         * Group films by actor
         * @param {array} films - Array of film objects
         * @param {number} minSize - Minimum group size
         * @returns {Map} Map of actor name to group data
         */
        groupByActor(mediaQueue, minSize) {
            const groupMap = new Map();

            console.log('[Film Cards] Grouping', mediaQueue.length, 'films by actor');

            const validItems = mediaQueue.filter(item => item != null);

            validItems.forEach(item => {
                // Process ALL cast members (not just first one) to get complete actor filmographies
                named(item.cast).forEach(actor => {
                    const actorName = nameOf(actor);

                    if (!groupMap.has(actorName)) {
                        groupMap.set(actorName, {
                            name: actorName,
                            films: [],
                            backdrop: null,
                            photo: actor.thumbUrl || null,
                            genres: new Set(),
                        });
                    }

                    const groupData = groupMap.get(actorName);
                    groupData.films.push(item);

                    // Store actor photo from first film with thumbnail
                    if (!groupData.photo && actor.thumbUrl) {
                        groupData.photo = actor.thumbUrl;
                    }

                    // Use backdrop from highest rated film
                    if (!groupData.backdrop || (item.rating && item.rating > 7.5)) {
                        groupData.backdrop =
                            item.backgroundUrl || item.backdropUrl || item.backgroundArt;
                    }

                    // Collect genres
                    if (item.genres && Array.isArray(item.genres)) {
                        item.genres.forEach(g => groupData.genres.add(g));
                    }
                });
            });

            // Filter by minimum group size
            const filtered = new Map();
            groupMap.forEach((data, name) => {
                if (data.films.length >= minSize) {
                    filtered.set(name, data);
                }
            });

            console.log(
                `[Film Cards] Actors: ${groupMap.size} total, ${filtered.size} after min size filter (${minSize})`
            );

            // Log top actors
            const largeGroups = Array.from(filtered.values())
                .filter(g => g.films.length >= 5)
                .sort((a, b) => b.films.length - a.films.length)
                .slice(0, 10);
            if (largeGroups.length > 0) {
                console.log(
                    '[Film Cards] Top actors:',
                    largeGroups.map(g => `${g.name} (${g.films.length} films)`).join(', ')
                );
            }

            return filtered;
        },

        /**
         * Group films by collection
         * @param {array} films - Array of film objects
         * @param {number} minSize - Minimum group size
         * @returns {Map} Map of collection name to group data
         */
        groupByCollection(mediaQueue, minSize) {
            const groupMap = new Map();

            console.log('[Film Cards] Grouping', mediaQueue.length, 'films by collection');

            const validItems = mediaQueue.filter(item => item != null);

            validItems.forEach(item => {
                const collections = item.collections || [];
                if (collections.length === 0) return;

                // Process all collections for this film
                collections.forEach(collection => {
                    const collectionName = collection.name;
                    if (!collectionName) return;

                    if (!groupMap.has(collectionName)) {
                        groupMap.set(collectionName, {
                            name: collectionName,
                            films: [],
                            backdrop: null,
                            genres: new Set(),
                        });
                    }

                    const groupData = groupMap.get(collectionName);
                    groupData.films.push(item);

                    // Use backdrop from highest rated film
                    if (!groupData.backdrop || (item.rating && item.rating > 7.5)) {
                        groupData.backdrop =
                            item.backgroundUrl || item.backdropUrl || item.backgroundArt;
                    }

                    // Collect genres
                    if (item.genres && Array.isArray(item.genres)) {
                        item.genres.forEach(g => groupData.genres.add(g));
                    }
                });
            });

            // Filter by minimum group size
            const filtered = new Map();
            groupMap.forEach((data, name) => {
                if (data.films.length >= minSize) {
                    filtered.set(name, data);
                }
            });

            console.log(
                `[Film Cards] Collections: ${groupMap.size} total, ${filtered.size} after min size filter (${minSize})`
            );

            // Log top collections
            const largeGroups = Array.from(filtered.values())
                .filter(g => g.films.length >= 3)
                .sort((a, b) => b.films.length - a.films.length)
                .slice(0, 10);
            if (largeGroups.length > 0) {
                console.log(
                    '[Film Cards] Top collections:',
                    largeGroups.map(g => `${g.name} (${g.films.length} films)`).join(', ')
                );
            }

            return filtered;
        },

        /**
         * Create a single film card
         * @param {object} groupData - Group data with films
         * @param {string} groupBy - Group type (director/genre/actor/collection)
         * @param {string} accentColor - Hex color for cinematic filter effect
         * @returns {HTMLElement} Card element
         */
        createFilmCard(groupData, groupBy, accentColor = '#b40f0f') {
            // Detect portrait orientation
            const isPortrait = window.innerHeight > window.innerWidth;
            const isPreview = this._isPreview === true;

            const card = document.createElement('div');
            card.className = 'film-card';
            card.style.cssText = `
                width: 100%;
                height: 100%;
                background: linear-gradient(135deg, #1a0a0a 0%, #2a0505 100%);
                border-radius: 24px;
                overflow: hidden;
                position: relative;
                box-sizing: border-box;
                display: flex;
                flex-direction: ${isPortrait ? 'column' : 'row'};
                opacity: 0;
                transform: scale(0.92);
                animation: filmCardFadeIn 0.7s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
            `;

            // FIRST: Select which posters will be shown (shuffled)
            // In preview, keep the same grid density as the real display.
            // Reducing maxPosters makes each poster tile extremely large.
            const maxPosters = isCinema() ? window.SpotlightCard.columns() : isPortrait ? 5 : 8;
            const postersToShow = [];
            const usedIds = new Set();
            const targetCount = Math.min(maxPosters, groupData.films.length);

            if (groupData.films.length > 0) {
                const shuffled = [...groupData.films].sort(() => Math.random() - 0.5);

                for (const film of shuffled) {
                    if (postersToShow.length >= targetCount) break;

                    const filmId = film.id || film.key || film.posterUrl;
                    if (!usedIds.has(filmId)) {
                        postersToShow.push(film);
                        usedIds.add(filmId);
                    }
                }
            }

            // Use backdrop from FIRST poster in the grid (leftmost)
            // Falls back to groupData.backdrop if no films available
            const backdropUrl =
                postersToShow.length > 0 && postersToShow[0].backgroundUrl
                    ? postersToShow[0].backgroundUrl
                    : groupData.backdrop;

            if (isCinema())
                return this.createCinemaCard(
                    groupData,
                    groupBy,
                    accentColor,
                    postersToShow,
                    backdropUrl
                );

            // Background layer: Two versions of the same backdrop
            if (backdropUrl) {
                if (isPortrait) {
                    // Portrait: Top section with deep red cinematic effect (35%)
                    const redContainer = document.createElement('div');
                    redContainer.style.cssText = `
                        position: absolute;
                        top: 0;
                        left: 0;
                        width: 100%;
                        height: 35%;
                        overflow: hidden;
                        z-index: 0;
                    `;

                    const redPhoto = document.createElement('img');
                    redPhoto.className = 'film-card-backdrop';
                    redPhoto.src = screenImage(backdropUrl);
                    redPhoto.style.cssText = `
                        width: 100%;
                        height: 285%;
                        object-fit: cover;
                        object-position: center top;
                        ${isPreview ? '' : 'filter: grayscale(100%) contrast(1.2) brightness(0.9);'}
                    `;
                    redContainer.appendChild(redPhoto);

                    const redOverlay = document.createElement('div');
                    redOverlay.className = 'film-card-overlay';
                    // Convert hex to RGB for gradient
                    const rgb = this.hexToRgb(accentColor);
                    const darkRgb = {
                        r: Math.floor(rgb.r * 0.67),
                        g: Math.floor(rgb.g * 0.67),
                        b: Math.floor(rgb.b * 0.67),
                    };
                    redOverlay.style.cssText = `
                        position: absolute;
                        inset: 0;
                        background: linear-gradient(135deg, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.92), rgba(${darkRgb.r}, ${darkRgb.g}, ${darkRgb.b}, 0.95));
                        ${isPreview ? '' : 'mix-blend-mode: multiply;'}
                        pointer-events: none;
                    `;
                    redContainer.appendChild(redOverlay);

                    card.appendChild(redContainer);

                    // Bottom section: Original colors (65%)
                    const originalPhoto = document.createElement('img');
                    originalPhoto.className = 'film-card-backdrop';
                    originalPhoto.src = screenImage(backdropUrl);
                    originalPhoto.style.cssText = `
                        position: absolute;
                        top: 0;
                        left: 0;
                        width: 100%;
                        height: 100%;
                        object-fit: cover;
                        object-position: center;
                        clip-path: inset(35% 0 0 0);
                        z-index: 0;
                    `;
                    card.appendChild(originalPhoto);
                } else {
                    // Landscape: Left deep red cinematic (40%), right original (60%)
                    const redContainer = document.createElement('div');
                    redContainer.style.cssText = `
                        position: absolute;
                        top: 0;
                        left: 0;
                        width: 40%;
                        height: 100%;
                        overflow: hidden;
                        z-index: 0;
                    `;

                    const redPhoto = document.createElement('img');
                    redPhoto.className = 'film-card-backdrop';
                    redPhoto.src = screenImage(backdropUrl);
                    redPhoto.style.cssText = `
                        width: 250%;
                        height: 100%;
                        object-fit: cover;
                        object-position: center;
                        ${isPreview ? '' : 'filter: grayscale(100%) contrast(1.2) brightness(0.9);'}
                    `;
                    redContainer.appendChild(redPhoto);

                    const redOverlay = document.createElement('div');
                    redOverlay.className = 'film-card-overlay';
                    // Convert hex to RGB for gradient
                    const rgb = this.hexToRgb(accentColor);
                    const darkRgb = {
                        r: Math.floor(rgb.r * 0.67),
                        g: Math.floor(rgb.g * 0.67),
                        b: Math.floor(rgb.b * 0.67),
                    };
                    redOverlay.style.cssText = `
                        position: absolute;
                        inset: 0;
                        background: linear-gradient(135deg, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.92), rgba(${darkRgb.r}, ${darkRgb.g}, ${darkRgb.b}, 0.95));
                        ${isPreview ? '' : 'mix-blend-mode: multiply;'}
                        pointer-events: none;
                    `;
                    redContainer.appendChild(redOverlay);

                    card.appendChild(redContainer);

                    // Right side: Original colors (60%)
                    const originalPhoto = document.createElement('img');
                    originalPhoto.className = 'film-card-backdrop';
                    originalPhoto.src = screenImage(backdropUrl);
                    originalPhoto.style.cssText = `
                        position: absolute;
                        top: 0;
                        left: 0;
                        width: 100%;
                        height: 100%;
                        object-fit: cover;
                        object-position: center;
                        clip-path: inset(0 0 0 40%);
                        z-index: 0;
                    `;
                    card.appendChild(originalPhoto);
                }
            }

            // VIGNETTE EFFECT - Subtle cinema darkened edges
            const vignette = document.createElement('div');
            vignette.style.cssText = `
                position: absolute;
                inset: 0;
                pointer-events: none;
                z-index: 3;
                background: radial-gradient(
                    ellipse 85% 80% at center,
                    transparent 0%,
                    transparent 60%,
                    rgba(0, 0, 0, 0.15) 85%,
                    rgba(0, 0, 0, 0.25) 100%
                );
            `;
            card.appendChild(vignette);

            // On a landscape screen the round photo lies over the right side of the text
            const hasPhoto = (groupBy === 'actor' || groupBy === 'director') && groupData.photo;
            const paddingRight = hasPhoto ? 7 : 3; // vw

            // INFO SECTION - Adapts to portrait/landscape
            const infoSection = document.createElement('div');
            infoSection.style.cssText = isPortrait
                ? `
                width: 100%;
                height: 35%;
                padding: 3vh 5vw;
                display: flex;
                flex-direction: column;
                justify-content: flex-start;
                position: relative;
                z-index: 1;
            `
                : `
                width: 40%;
                height: 100%;
                padding: 3vh ${paddingRight}vw 3vh 3vw;
                display: flex;
                flex-direction: column;
                justify-content: flex-start;
                position: relative;
                z-index: 1;
            `;

            // Letters small enough for the longest word: a letter is about 0.6 times as wide as high
            const longestWord = Math.max(...groupData.name.split(/[\s-]+/).map(w => w.length), 1);
            const cardWidth = 100 - (5 * window.innerHeight) / window.innerWidth; // vw
            const nameSize = Math.min(
                4,
                (cardWidth * 0.4 - 3 - paddingRight) / (longestWord * 0.6)
            );

            // Group Name - responsive font size
            const groupName = document.createElement('div');
            groupName.textContent = groupData.name;
            groupName.style.cssText = isPortrait
                ? `
                font-size: 7vw;
                font-weight: 900;
                color: #d4af37;
                line-height: 1;
                text-shadow: 0 4px 20px rgba(0,0,0,0.9), 0 0 30px rgba(212,175,55,0.3);
                margin-bottom: 1.5vh;
                letter-spacing: -0.03em;
                position: relative;
                z-index: 2;
            `
                : `
                font-size: ${nameSize.toFixed(2)}vw;
                overflow-wrap: anywhere;
                font-weight: 900;
                color: #d4af37;
                line-height: 1;
                text-shadow: 0 4px 20px rgba(0,0,0,0.9), 0 0 30px rgba(212,175,55,0.3);
                margin-bottom: 1.5vh;
                letter-spacing: -0.03em;
                position: relative;
                z-index: 2;
            `;
            infoSection.appendChild(groupName);

            // Group Type Label
            const typeLabel = document.createElement('div');
            const typeLabelText =
                groupBy === 'director'
                    ? 'Director'
                    : groupBy === 'genre'
                      ? 'Genre'
                      : groupBy === 'actor'
                        ? 'Actor'
                        : 'Collection';
            typeLabel.textContent = typeLabelText;
            typeLabel.style.cssText = isPortrait
                ? `
                font-size: 3vw;
                color: rgba(255,255,255,0.5);
                font-weight: 600;
                text-transform: uppercase;
                letter-spacing: 0.1em;
                margin-bottom: 2vh;
                position: relative;
                z-index: 2;
            `
                : `
                font-size: 1.2vw;
                color: rgba(255,255,255,0.5);
                font-weight: 600;
                text-transform: uppercase;
                letter-spacing: 0.1em;
                margin-bottom: 2vh;
                position: relative;
                z-index: 2;
            `;
            infoSection.appendChild(typeLabel);

            // Metadata
            const metadata = document.createElement('div');
            metadata.style.cssText = `
                display: flex;
                flex-direction: column;
                gap: 0.8vh;
                margin-bottom: auto;
                position: relative;
                z-index: 2;
            `;

            // Genres (if not grouping by genre)
            if (groupBy !== 'genre' && groupData.genres.size > 0) {
                const genresArray = Array.from(groupData.genres).slice(0, 3);
                const genresRow = document.createElement('div');
                genresRow.style.cssText = isPortrait
                    ? `
                    font-size: 3.5vw;
                    color: rgba(255,255,255,0.7);
                    font-weight: 500;
                `
                    : `
                    font-size: 1.3vw;
                    color: rgba(255,255,255,0.7);
                    font-weight: 500;
                `;
                genresRow.textContent = genresArray.join(', ');
                metadata.appendChild(genresRow);
            }

            // Film count
            const filmCountRow = document.createElement('div');
            filmCountRow.style.cssText = isPortrait
                ? `
                font-size: 3.5vw;
                color: rgba(255,255,255,0.7);
                font-weight: 500;
            `
                : `
                font-size: 1.3vw;
                color: rgba(255,255,255,0.7);
                font-weight: 500;
            `;
            const word = groupData.films.every(film => film.type === 'game') ? 'Game' : 'Film';
            const count = groupData.films.length;
            filmCountRow.textContent = `${count} ${word}${count === 1 ? '' : 's'}`;
            metadata.appendChild(filmCountRow);

            // Film list (landscape only, skip on portrait)
            if (!isPortrait) {
                const filmList = document.createElement('div');
                filmList.style.cssText = `
                    font-size: 1.1vw;
                    color: rgba(255,255,255,0.6);
                    line-height: 1.6;
                    font-style: italic;
                    margin-top: 1vh;
                    padding-right: ${hasPhoto ? 0 : 2}vw;
                    word-wrap: break-word;
                    overflow-wrap: break-word;
                `;
                const filmTitles = groupData.films
                    .slice(0, 5)
                    .map(f => f.title)
                    .join(', ');
                filmList.textContent = `"${groupData.films.length > 5 ? filmTitles + '...' : filmTitles}"`;
                metadata.appendChild(filmList);
            }

            infoSection.appendChild(metadata);
            card.appendChild(infoSection);

            // POSTER SECTION
            const posterSection = document.createElement('div');
            posterSection.style.cssText = isPortrait
                ? `
                width: 100%;
                height: 65%;
                position: relative;
                z-index: 1;
            `
                : `
                width: 60%;
                height: 100%;
                position: relative;
                z-index: 1;
            `;

            // Person Photo (circular, for actor/director grouping)
            // On landscape: positioned centered on dividing line at top
            // On portrait: positioned centered on dividing line between top and bottom sections
            if (hasPhoto) {
                const actorPhoto = document.createElement('img');
                actorPhoto.src = sized(groupData.photo, window.innerWidth * 0.24);
                if (isPortrait) {
                    actorPhoto.style.cssText = `
                        position: absolute;
                        top: 35%;
                        left: 50%;
                        transform: translate(-50%, -50%);
                        width: 24vw;
                        height: 24vw;
                        border-radius: 50%;
                        object-fit: cover;
                        background: #1a1a1a;
                        border: 4px solid rgba(212, 175, 55, 0.7);
                        box-shadow: 0 16px 60px rgba(0, 0, 0, 0.95), 0 8px 30px rgba(0, 0, 0, 0.8), 0 0 80px rgba(0, 0, 0, 0.6);
                        z-index: 10;
                        opacity: 1;
                    `;
                    // For portrait, add to card (positioned absolutely on dividing line)
                    card.appendChild(actorPhoto);
                } else {
                    actorPhoto.style.cssText = `
                        position: absolute;
                        top: 3vh;
                        left: -5.5vw;
                        width: 11vw;
                        height: 11vw;
                        border-radius: 50%;
                        object-fit: cover;
                        background: #1a1a1a;
                        border: 4px solid rgba(212, 175, 55, 0.7);
                        box-shadow: 0 16px 60px rgba(0, 0, 0, 0.95), 0 8px 30px rgba(0, 0, 0, 0.8), 0 0 80px rgba(0, 0, 0, 0.6);
                        z-index: 10;
                        opacity: 1;
                    `;
                    // For landscape, add to posterSection (right side)
                    posterSection.appendChild(actorPhoto);
                }
            }

            card.appendChild(posterSection);

            // BOTTOM - Poster Grid (full width at bottom)
            const posterGrid = document.createElement('div');
            posterGrid.className = 'film-poster-grid';

            // maxPosters already defined at top of function
            const gridGap = isPortrait ? '2vw' : '1.5vw';

            posterGrid.style.cssText = isPortrait
                ? `
                position: absolute;
                bottom: 2vh;
                left: 4vw;
                right: 4vw;
                display: flex;
                gap: ${gridGap};
                z-index: 3;
            `
                : `
                position: absolute;
                bottom: 2vh;
                left: 2vw;
                right: 2vw;
                display: flex;
                gap: ${gridGap};
                z-index: 3;
            `;

            // Posters already selected at the top of this function
            const visiblePosters = postersToShow;
            visiblePosters.forEach((film, idx) => {
                const posterImg = document.createElement('img');
                posterImg.src = tileImage(film.posterUrl) || '';
                posterImg.dataset.poster = film.posterUrl || '';
                posterImg.alt = film.title || '';

                const gapsCount = maxPosters - 1;
                const gapValue = isPortrait ? 2 : 1.5;
                const posterWidth = `calc((100% - (${gapsCount} * ${gapValue}vw)) / ${maxPosters})`;

                posterImg.style.cssText = `
                    width: ${posterWidth};
                    aspect-ratio: 2/3;
                    flex-shrink: 0;
                    object-fit: cover;
                    border-radius: ${isPortrait ? '1vw' : '0.6vw'};
                    box-shadow: 0 8px 24px rgba(0,0,0,0.5);
                    opacity: 0;
                    animation: posterFadeIn 0.6s ease forwards;
                    animation-delay: ${0.3 + idx * 0.1}s;
                `;
                posterImg.onerror = () => {
                    posterImg.style.background =
                        'linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.05) 100%)';
                };
                posterGrid.appendChild(posterImg);
            });

            card.appendChild(posterGrid);

            return card;
        },

        /** The same card with a picture that fills the screen */
        createCinemaCard(groupData, groupBy, accentColor, films, backdrop) {
            const isGames = groupData.films.every(film => film.type === 'game');
            const count = groupData.films.length;
            const labels = { director: 'Director', genre: 'Genre', actor: 'Actor' };
            const isPerson = groupBy === 'director' || groupBy === 'actor';
            return window.SpotlightCard.create({
                className: 'film-card',
                gridClass: 'film-poster-grid',
                name: groupData.name,
                label: labels[groupBy] || 'Collection',
                lines: [
                    groupBy !== 'genre' && Array.from(groupData.genres).slice(0, 3).join(', '),
                    `${count} ${isGames ? 'Game' : 'Film'}${count === 1 ? '' : 's'}`,
                ],
                titles: films.slice(0, 5).map(film => film.title),
                photo: isPerson ? groupData.photo : null,
                backdrop,
                color: accentColor,
                items: films.map(film => ({
                    poster: film.posterUrl,
                    src: tileImage(film.posterUrl),
                    alt: film.title,
                })),
            });
        },

        /**
         * Start automatic poster rotation for a film card
         * @param {HTMLElement} card - The film card element
         * @param {object} groupData - Group data with films array
         * @param {number} rotationSeconds - Rotation interval in seconds
         */
        startPosterRotation(card, groupData, rotationSeconds) {
            if (!groupData.films || groupData.films.length <= 1) {
                console.log('[Film Cards] Not enough films to rotate for', groupData.name);
                return null;
            }

            const posterGrid = card.querySelector('.film-poster-grid');
            if (!posterGrid) {
                console.warn('[Film Cards] Could not find poster grid');
                return null;
            }

            const allFilms = [...groupData.films];

            const getCurrentlyVisibleIds = () => {
                const posterImgs = posterGrid.querySelectorAll('img');
                const ids = new Set();
                posterImgs.forEach(img => {
                    const src = img.dataset.poster; // As in posterUrl, whatever the size
                    if (src) ids.add(src);
                });
                return ids;
            };

            console.log(
                '[Film Cards] Starting poster rotation for',
                groupData.name,
                '-',
                allFilms.length,
                'total films'
            );

            // The background belongs to the leftmost (first) poster
            const showBackground = async backgroundUrl => {
                if (!backgroundUrl) return;
                const url = screenImage(backgroundUrl);
                if (!(await loadImage(url))) return;
                card.querySelectorAll('.film-card-backdrop, .spotlight-picture').forEach(bgImg => {
                    // Smooth transition for background change
                    setTimeout(() => {
                        bgImg.style.transition = 'opacity 0.8s ease-in-out';
                        bgImg.style.opacity = '0';

                        setTimeout(() => {
                            bgImg.src = url;
                            bgImg.style.opacity = '1';
                        }, 800);
                    }, 600); // Start after first poster transition
                });
            };

            const rotationInterval = setInterval(() => {
                if (!card.isConnected) {
                    clearInterval(rotationInterval);
                    return;
                }
                if (window.__posterramaPaused || window.__posterramaPoweredOff) return;

                const posterImgs = posterGrid.querySelectorAll('img');
                if (posterImgs.length === 0) return;

                const visibleUrls = getCurrentlyVisibleIds();
                const availableFilms = allFilms.filter(
                    (film, i) =>
                        !visibleUrls.has(film.posterUrl) &&
                        allFilms.findIndex(other => other.posterUrl === film.posterUrl) === i
                );

                if (availableFilms.length === 0) {
                    console.log('[Film Cards] All films currently visible, skipping rotation');
                    return;
                }

                // Give random positions a new film. With only a few other films the remaining
                // posters stay, so the same film is never shown twice.
                const shuffle = list =>
                    list
                        .map(item => [Math.random(), item])
                        .sort((a, b) => a[0] - b[0])
                        .map(entry => entry[1]);
                const positions = shuffle(Array.from(posterImgs.keys()));
                const nextFilms = [];
                shuffle(availableFilms)
                    .slice(0, posterImgs.length)
                    .forEach((film, i) => {
                        nextFilms[positions[i]] = film;
                    });

                posterImgs.forEach((img, idx) => {
                    const nextFilm = nextFilms[idx];
                    if (!nextFilm) return;

                    // Load the new image first, so no empty frame fades in
                    const url = tileImage(nextFilm.posterUrl) || '';
                    loadImage(url).then(loaded => {
                        if (!loaded) return;
                        setTimeout(() => {
                            // On a slow connection a later change can have used this film already
                            if (getCurrentlyVisibleIds().has(nextFilm.posterUrl)) return;
                            img.dataset.poster = nextFilm.posterUrl;
                            if (idx === 0) showBackground(nextFilm.backgroundUrl);
                            // Its first animation has ended, but would keep the opacity at 1
                            img.style.transition = 'none';
                            img.style.opacity = '1';
                            img.style.animation = 'none';
                            img.offsetHeight; // Force reflow
                            img.style.transition = 'all 0.4s cubic-bezier(0.4, 0, 0.2, 1)';
                            img.style.opacity = '0';
                            img.style.transform = 'scale(0.9)';

                            setTimeout(() => {
                                img.src = url;
                                img.alt = nextFilm.title || '';

                                setTimeout(() => {
                                    img.style.opacity = '1';
                                    img.style.transform = 'scale(1)';
                                }, 50);
                            }, 400);
                        }, idx * 150);
                    });
                });
            }, rotationSeconds * 1000);

            return rotationInterval;
        },

        /**
         * Convert hex color to RGB object
         * @param {string} hex - Hex color code (e.g. '#b40f0f')
         * @returns {object} RGB object with r, g, b properties
         */
        hexToRgb(hex) {
            const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
            return result
                ? {
                      r: parseInt(result[1], 16),
                      g: parseInt(result[2], 16),
                      b: parseInt(result[3], 16),
                  }
                : { r: 180, g: 15, b: 15 }; // Fallback to default red
        },
    };

    // Add CSS animations and film grain texture
    const style = document.createElement('style');
    style.textContent = `
        @keyframes filmCardFadeIn {
            to {
                opacity: 1;
                transform: translateY(0) scale(1);
            }
        }
        
        @keyframes posterFadeIn {
            to {
                opacity: 1;
            }
        }

        @media (prefers-reduced-motion: reduce) {
            @keyframes filmCardFadeIn {
                from {
                    transform: none;
                }
                to {
                    opacity: 1;
                    transform: none;
                }
            }
        }
        
        .film-card:not(.spotlight)::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background-image: 
                repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,0,0,.03) 2px, rgba(0,0,0,.03) 4px),
                repeating-linear-gradient(90deg, transparent, transparent 2px, rgba(0,0,0,.03) 2px, rgba(0,0,0,.03) 4px);
            background-size: 200% 200%;
            opacity: 0.15;
            z-index: 10;
            pointer-events: none;
            mix-blend-mode: overlay;
        }
        
        .film-card:not(.spotlight) {
            transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1), box-shadow 0.4s ease;
        }
        
        .film-card:not(.spotlight):hover {
            transform: translateY(-8px) scale(1.02);
            box-shadow: 0 24px 64px rgba(0,0,0,0.9), 0 0 0 1px rgba(255,255,255,0.15);
        }
        
        .film-card:not(.spotlight) img {
            transition: opacity 0.3s ease;
        }
    `;
    document.head.appendChild(style);

    // Another color from the admin, on the card that is shown
    window.addEventListener('message', event => {
        if (event.data?.type !== 'FILMCARDS_ACCENT_COLOR_UPDATE') return;
        const { r, g, b } = window.FilmCards.hexToRgb(event.data.color);
        const dark = [r, g, b].map(value => Math.floor(value * 0.67)).join(', ');
        document.querySelectorAll('.film-card-overlay').forEach(overlay => {
            overlay.style.background = `linear-gradient(135deg, rgba(${r}, ${g}, ${b}, 0.92), rgba(${dark}, 0.95))`;
        });
        document
            .querySelectorAll('.film-card.spotlight')
            .forEach(card => window.SpotlightCard.setColor(card, event.data.color));
    });
})();
