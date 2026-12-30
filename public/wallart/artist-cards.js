/**
 * Artist Cards Module - Unique card-based layout for music artists
 * Shows artist photos with metadata and rotating album covers
 */

(function () {
    'use strict';

    // Images at the size they are shown here
    const sized = (url, width, height) =>
        window.PosterramaCore?.sizedImage
            ? window.PosterramaCore.sizedImage(url, width, height)
            : url;
    // As on the film cards: 'classic', or 'cinema' with a picture that fills the screen
    let look = 'classic';
    const isCinema = () => look === 'cinema' && !!window.SpotlightCard;
    const isPortraitScreen = () => window.innerHeight > window.innerWidth;
    const screenImage = url =>
        isCinema()
            ? window.SpotlightCard.screenImage(url)
            : sized(url, window.innerWidth, window.innerHeight);
    // Width of one of the tiles at the bottom: five on a portrait screen, else eight
    const tileWidth = () =>
        isCinema()
            ? window.SpotlightCard.tileWidth()
            : window.innerWidth * (isPortraitScreen() ? 0.168 : 0.107);
    const tileImage = url => sized(url, tileWidth(), tileWidth()); // Covers are square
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
        const images = [...card.querySelectorAll('.artist-album-grid img')];
        const loaded = await Promise.all(images.map(img => loadImage(img.getAttribute('src'))));
        return loaded.filter(Boolean).length * 2 >= images.length;
    };

    const DEFAULT_COLOR = '#143c8c'; // Deep blue

    window.ArtistCards = {
        _artistRotationIntervalId: null,
        _albumRotationIntervalId: null,
        _next: null,
        _updateMedia: null,
        _accentColor: DEFAULT_COLOR,

        // Show the next artist right away (remote control)
        next() {
            if (this._next) this._next();
        },

        // Use a refreshed media list from the next artist on
        updateMedia(mediaQueue) {
            if (this._updateMedia) this._updateMedia(mediaQueue);
        },

        stop() {
            clearInterval(this._artistRotationIntervalId);
            clearInterval(this._albumRotationIntervalId);
            this._artistRotationIntervalId = null;
            this._albumRotationIntervalId = null;
            window.SpotlightCard?.stop();
            this._next = null;
            this._updateMedia = null;
        },

        /**
         * Initialize artist cards display
         * @param {object} params - Configuration parameters
         * @returns {object} State object with currentPosters and usedPosters
         */
        initialize(params) {
            // A rebuild must not leave the timers of the previous layout running
            this.stop();
            console.log('[Artist Cards] Initialize called with:', {
                hasContainer: !!params.container,
                mediaCount: params.mediaQueue?.length || 0,
                hasConfig: !!params.appConfig,
            });

            const { container, mediaQueue = [], appConfig = {} } = params;

            if (!container || !mediaQueue.length) {
                console.log('[Artist Cards] Early return - no container or media');
                return { currentPosters: [], usedPosters: new Set() };
            }

            const settings = appConfig?.wallartMode?.musicMode?.artistCards;
            look = settings?.look === 'cinema' ? 'cinema' : 'classic';
            this.setAccentColor(settings?.accentColor);

            // Group albums by artist, and shuffle artists randomly so we see different ones each session
            const buildArtists = queue =>
                Array.from(this.groupByArtist(queue).values()).sort(() => Math.random() - 0.5);
            let artists = buildArtists(mediaQueue);
            console.log('[Artist Cards] Grouped into', artists.length, 'artists');

            if (artists.length === 0) {
                console.warn('[Artist Cards] No artists found after grouping');
                return { currentPosters: [], usedPosters: new Set() };
            }

            // Clear container and set up single card layout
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

            // Get artist rotation interval from config (default 60 seconds)
            const rotationSeconds = appConfig?.wallartMode?.musicMode?.artistRotationSeconds ?? 60;
            console.log('[Artist Cards] Artist rotation interval:', rotationSeconds, 'seconds');

            // Show 1 artist at a time
            let currentArtistIndex = 0;
            let currentCard = null;

            const createCard = () =>
                this.createArtistCard(artists[currentArtistIndex], this._accentColor);

            const showArtist = (card = createCard()) => {
                console.log('[Artist Cards] Showing artist', currentArtistIndex);
                clearInterval(this._albumRotationIntervalId);
                const artistData = artists[currentArtistIndex];
                console.log('[Artist Cards] Creating card for artist:', artistData.name);
                currentCard = card;
                if (isCinema()) {
                    window.SpotlightCard.show(container, currentCard);
                } else {
                    container.innerHTML = '';
                    container.appendChild(currentCard);
                }

                // Start album rotation for this artist's card
                this.startAlbumRotation(currentCard, artistData);
            };

            // Initial display
            console.log('[Artist Cards] Starting initial display');
            showArtist();

            // Rotate to next artist using config interval
            const showNextArtist = () => {
                currentArtistIndex = (currentArtistIndex + 1) % artists.length;
                showArtist();
            };
            const startArtistRotation = () => {
                clearInterval(this._artistRotationIntervalId);
                const timer = setInterval(async () => {
                    if (window.__posterramaPaused || window.__posterramaPoweredOff) return;
                    currentArtistIndex = (currentArtistIndex + 1) % artists.length;
                    const list = artists;
                    const card = createCard();
                    // The old card stays while there are no pictures for a new one
                    if (!(await hasPictures(card))) return;
                    if (timer !== this._artistRotationIntervalId || list !== artists) return;
                    if (window.__posterramaPaused || window.__posterramaPoweredOff) return;
                    showArtist(card);
                    this.setAccentColor(this._accentColor); // It can have changed in the meantime
                }, rotationSeconds * 1000);
                this._artistRotationIntervalId = timer;
            };
            startArtistRotation();

            this._next = () => {
                showNextArtist();
                startArtistRotation();
            };
            this._updateMedia = queue => {
                const rebuilt = buildArtists(queue);
                if (rebuilt.length === 0) return;
                artists = rebuilt;
                currentArtistIndex = -1; // The next rotation starts with the first new artist
            };

            // Track all albums from all artists
            artists.forEach(artistData => {
                artistData.albums.forEach(album => {
                    currentPosters.push(album);
                    usedPosters.add(album.key || album.id);
                });
            });

            return { currentPosters, usedPosters };
        },

        /**
         * Group albums by artist
         * @param {array} albums - Array of album objects
         * @returns {Map} Map of artist name to artist data
         */
        groupByArtist(mediaQueue) {
            const artistMap = new Map();

            console.log('[Artist Cards] Grouping', mediaQueue.length, 'albums');

            // Filter out null/undefined items first
            const validItems = mediaQueue.filter(item => item != null);
            console.log('[Artist Cards] Valid items after filtering:', validItems.length);

            validItems.forEach(item => {
                const artistName = item.artist || item.parentTitle || 'Unknown Artist';

                if (!artistMap.has(artistName)) {
                    artistMap.set(artistName, {
                        name: artistName,
                        albums: [],
                        photo: item.artistPhoto || null, // Only use artistPhoto, not backdrop
                        genres: new Set(),
                        styles: new Set(),
                    });
                } else {
                    // Update photo if we didn't have one yet
                    const existingData = artistMap.get(artistName);
                    if (!existingData.photo && item.artistPhoto) {
                        existingData.photo = item.artistPhoto;
                    }
                }

                const artistData = artistMap.get(artistName);
                artistData.albums.push(item);

                // Collect genres from item
                if (item.genre) {
                    const genres = item.genre.split(',').map(g => g.trim());
                    genres.forEach(g => artistData.genres.add(g));
                }

                // Collect genres from artist metadata
                if (item.artistGenres && Array.isArray(item.artistGenres)) {
                    item.artistGenres.forEach(g => artistData.genres.add(g));
                }

                // Collect styles from artist metadata
                if (item.artistStyles && Array.isArray(item.artistStyles)) {
                    item.artistStyles.forEach(s => artistData.styles.add(s));
                }
            });

            // Log album counts per artist
            artistMap.forEach((data, name) => {
                if (data.albums.length > 5) {
                    console.log(`[Artist Cards] ${name}: ${data.albums.length} albums`);
                }
            });

            return artistMap;
        },

        /**
         * Create a single artist card
         * @param {object} artistData - Artist data with albums
         * @param {string} accentColor - Hex color for overlay (default #143c8c)
         * @returns {HTMLElement} Card element
         */
        createArtistCard(artistData, accentColor = DEFAULT_COLOR) {
            if (isCinema()) return this.createCinemaCard(artistData, accentColor);
            // Detect portrait orientation (9:16 or similar)
            const isPortrait = window.innerHeight > window.innerWidth;

            const card = document.createElement('div');
            card.className = 'artist-card';
            card.style.cssText = `
                width: 100%;
                height: 100%;
                background: transparent;
                border-radius: 24px;
                overflow: hidden;
                position: relative;
                box-sizing: border-box;
                display: flex;
                flex-direction: ${isPortrait ? 'column' : 'row'};
                opacity: 0;
                transform: scale(0.92);
                animation: cardFadeIn 0.7s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
            `;

            // Background layer: Two versions of the same photo. Without an artist photo an album
            // cover is better than a black card.
            const photo =
                artistData.photo || artistData.albums.map(album => album.posterUrl).find(Boolean);
            if (photo) {
                if (isPortrait) {
                    // Portrait: Top section with blue monochrome effect
                    const blueContainer = document.createElement('div');
                    blueContainer.style.cssText = `
                        position: absolute;
                        top: 0;
                        left: 0;
                        width: 100%;
                        height: 35%;
                        overflow: hidden;
                        z-index: 0;
                    `;

                    // Grayscale photo
                    const bluePhoto = document.createElement('img');
                    bluePhoto.src = screenImage(photo);
                    bluePhoto.style.cssText = `
                        width: 100%;
                        height: 285%;
                        object-fit: cover;
                        object-position: center top;
                        filter: grayscale(100%) contrast(1.1);
                    `;
                    blueContainer.appendChild(bluePhoto);

                    // Accent color overlay
                    const blueOverlay = document.createElement('div');
                    blueOverlay.className = 'artist-card-overlay';
                    blueOverlay.style.cssText = `
                        position: absolute;
                        inset: 0;
                        background: ${this.overlayGradient(accentColor)};
                        mix-blend-mode: multiply;
                        pointer-events: none;
                    `;
                    blueContainer.appendChild(blueOverlay);

                    card.appendChild(blueContainer);

                    // Bottom section: Original colors (65%)
                    const originalPhoto = document.createElement('img');
                    originalPhoto.src = screenImage(photo);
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
                    // Landscape: Left side blue monochrome (40%), right side original (60%)
                    const blueContainer = document.createElement('div');
                    blueContainer.style.cssText = `
                        position: absolute;
                        top: 0;
                        left: 0;
                        width: 40%;
                        height: 100%;
                        overflow: hidden;
                        z-index: 0;
                    `;

                    // Grayscale photo
                    const bluePhoto = document.createElement('img');
                    bluePhoto.src = screenImage(photo);
                    bluePhoto.style.cssText = `
                        width: 250%;
                        height: 100%;
                        object-fit: cover;
                        object-position: center;
                        filter: grayscale(100%) contrast(1.1);
                    `;
                    blueContainer.appendChild(bluePhoto);

                    // Accent color overlay
                    const blueOverlay = document.createElement('div');
                    blueOverlay.className = 'artist-card-overlay';
                    blueOverlay.style.cssText = `
                        position: absolute;
                        inset: 0;
                        background: ${this.overlayGradient(accentColor)};
                        mix-blend-mode: multiply;
                        pointer-events: none;
                    `;
                    blueContainer.appendChild(blueOverlay);

                    card.appendChild(blueContainer);

                    // Right side: Original colors (60%)
                    const originalPhoto = document.createElement('img');
                    originalPhoto.src = screenImage(photo);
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
                padding: 3vh 3vw;
                display: flex;
                flex-direction: column;
                justify-content: flex-start;
                position: relative;
                z-index: 1;
            `;

            // Artist Name - responsive font size
            const artistName = document.createElement('div');
            artistName.textContent = artistData.name;
            artistName.style.cssText = isPortrait
                ? `
                font-size: 7vw;
                font-weight: 900;
                color: #fff;
                line-height: 1;
                text-shadow: 0 4px 20px rgba(0,0,0,0.7);
                margin-bottom: 1.5vh;
                letter-spacing: -0.03em;
                position: relative;
                z-index: 2;
            `
                : `
                font-size: 4vw;
                font-weight: 900;
                color: #fff;
                line-height: 1;
                text-shadow: 0 4px 20px rgba(0,0,0,0.7);
                margin-bottom: 1.5vh;
                letter-spacing: -0.03em;
                position: relative;
                z-index: 2;
            `;
            infoSection.appendChild(artistName);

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

            // Genres - responsive font size
            if (artistData.genres.size > 0) {
                const genresArray = Array.from(artistData.genres).slice(0, 3);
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

            // Album count - responsive font size
            const albumCountRow = document.createElement('div');
            albumCountRow.style.cssText = isPortrait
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
            const albumWord = artistData.albums.length === 1 ? 'Album' : 'Albums';
            albumCountRow.textContent = `${artistData.albums.length} ${albumWord}`;
            metadata.appendChild(albumCountRow);

            // Album list - responsive font size (skip on portrait to save space)
            if (!isPortrait) {
                const albumList = document.createElement('div');
                albumList.style.cssText = `
                    font-size: 1.1vw;
                    color: rgba(255,255,255,0.6);
                    line-height: 1.6;
                    font-style: italic;
                    margin-top: 1vh;
                    padding-right: 2vw;
                    word-wrap: break-word;
                    overflow-wrap: break-word;
                `;
                const albumTitles = artistData.albums
                    .slice(0, 5)
                    .map(a => a.title)
                    .join(', ');
                albumList.textContent = `"${artistData.albums.length > 5 ? albumTitles + '...' : albumTitles}"`;
                metadata.appendChild(albumList);
            }

            infoSection.appendChild(metadata);
            card.appendChild(infoSection);

            // PHOTO SECTION - Original photo visible
            const photoSection = document.createElement('div');
            photoSection.style.cssText = isPortrait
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
            card.appendChild(photoSection);

            // BOTTOM - Album Covers Grid (full width at bottom, over both panels)
            const albumGrid = document.createElement('div');
            albumGrid.className = 'artist-album-grid';

            // Adjust album grid for portrait: fewer albums, larger covers
            const maxAlbums = isPortrait ? 5 : 8;
            const gridGap = isPortrait ? '2vw' : '1.5vw';

            albumGrid.style.cssText = isPortrait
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

            // Show up to maxAlbums covers (pick UNIQUE albums, randomized)
            const albumsToShow = [];
            const usedIds = new Set(); // Track unique IDs to prevent duplicates
            const targetCount = Math.min(maxAlbums, artistData.albums.length);

            if (artistData.albums.length === 0) {
                // No albums - will show empty placeholders
            } else {
                // Pick random UNIQUE albums up to target count
                const shuffled = [...artistData.albums].sort(() => Math.random() - 0.5);

                // Pick albums ensuring each is unique by ID
                for (const album of shuffled) {
                    if (albumsToShow.length >= targetCount) break;

                    const albumId = album.id || album.key || album.posterUrl;
                    if (!usedIds.has(albumId)) {
                        albumsToShow.push(album);
                        usedIds.add(albumId);
                    }
                }
            }

            const visibleAlbums = albumsToShow;
            visibleAlbums.forEach((album, idx) => {
                const albumCover = document.createElement('img');
                albumCover.src = tileImage(album.posterUrl) || '';
                albumCover.dataset.poster = album.posterUrl || '';
                albumCover.alt = album.title || '';

                // Calculate width based on number of albums and gaps
                const gapsCount = maxAlbums - 1;
                const gapValue = isPortrait ? 2 : 1.5;
                const coverWidth = `calc((100% - (${gapsCount} * ${gapValue}vw)) / ${maxAlbums})`;

                albumCover.style.cssText = `
                    width: ${coverWidth};
                    aspect-ratio: 1;
                    flex-shrink: 0;
                    object-fit: cover;
                    border-radius: ${isPortrait ? '1vw' : '0.6vw'};
                    box-shadow: 0 8px 24px rgba(0,0,0,0.5);
                    opacity: 0;
                    animation: albumFadeIn 0.6s ease forwards;
                    animation-delay: ${0.3 + idx * 0.1}s;
                `;
                albumCover.onerror = () => {
                    albumCover.style.background =
                        'linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.05) 100%)';
                };
                albumGrid.appendChild(albumCover);
            });

            card.appendChild(albumGrid);

            return card;
        },

        /** The same card with a picture that fills the screen */
        createCinemaCard(artistData, accentColor) {
            // Without a photo of the artist an album cover is better than a black card
            const photo =
                artistData.photo || artistData.albums.map(album => album.posterUrl).find(Boolean);
            const seen = new Set();
            const albums = artistData.albums
                .map(album => [Math.random(), album])
                .sort((a, b) => a[0] - b[0])
                .map(entry => entry[1])
                .filter(album => {
                    const id = album.id || album.key || album.posterUrl;
                    return !seen.has(id) && seen.add(id);
                })
                .slice(0, window.SpotlightCard.columns());
            const count = artistData.albums.length;
            return window.SpotlightCard.create({
                className: 'artist-card',
                gridClass: 'artist-album-grid',
                name: artistData.name,
                lines: [
                    Array.from(artistData.genres).slice(0, 3).join(', '),
                    `${count} ${count === 1 ? 'Album' : 'Albums'}`,
                ],
                titles: albums.slice(0, 5).map(album => album.title),
                backdrop: photo,
                color: accentColor,
                items: albums.map(album => ({
                    poster: album.posterUrl,
                    src: tileImage(album.posterUrl),
                    alt: album.title,
                })),
            });
        },

        /**
         * Start automatic album rotation for an artist card
         * @param {HTMLElement} card - The artist card element
         * @param {object} artistData - Artist data with albums array
         */
        startAlbumRotation(card, artistData) {
            // Don't rotate if only 1 album (nothing to rotate to)
            if (!artistData.albums || artistData.albums.length <= 1) {
                console.log('[Artist Cards] Not enough albums to rotate for', artistData.name);
                return;
            }

            const albumGrid = card.querySelector('.artist-album-grid');
            if (!albumGrid) {
                console.warn('[Artist Cards] Could not find album grid');
                return;
            }

            const allAlbums = [...artistData.albums];

            // Track currently visible album IDs to ensure uniqueness
            const getCurrentlyVisibleIds = () => {
                const albumCovers = albumGrid.querySelectorAll('img');
                const ids = new Set();
                albumCovers.forEach(img => {
                    const src = img.dataset.poster; // As in posterUrl, whatever the size
                    // Extract album identifier from src
                    if (src) ids.add(src);
                });
                return ids;
            };

            console.log(
                '[Artist Cards] Starting album rotation for',
                artistData.name,
                '-',
                allAlbums.length,
                'total albums'
            );

            // Get album rotation interval from config (default 15 seconds)
            const albumRotationSeconds =
                window.appConfig?.wallartMode?.musicMode?.albumRotationSeconds ?? 15;
            console.log('[Artist Cards] Album rotation interval:', albumRotationSeconds, 'seconds');

            // Rotate albums at configured interval
            const rotationInterval = setInterval(() => {
                // Stop if card is removed from DOM
                if (!card.isConnected) {
                    clearInterval(rotationInterval);
                    return;
                }
                if (window.__posterramaPaused || window.__posterramaPoweredOff) return;

                const albumCovers = albumGrid.querySelectorAll('img');
                if (albumCovers.length === 0) return;

                // Get currently visible album URLs to avoid duplicates
                const visibleUrls = getCurrentlyVisibleIds();

                // Build pool of albums NOT currently visible
                const availableAlbums = allAlbums.filter(
                    album => !visibleUrls.has(album.posterUrl)
                );

                // If not enough different albums available, skip rotation
                // (e.g., only 2 albums and both are showing)
                if (availableAlbums.length === 0) {
                    console.log('[Artist Cards] All albums currently visible, skipping rotation');
                    return;
                }

                // Give random positions a new album. With only a few other albums the remaining
                // covers stay, so the same album is never shown twice.
                const shuffle = list =>
                    list
                        .map(item => [Math.random(), item])
                        .sort((a, b) => a[0] - b[0])
                        .map(entry => entry[1]);
                const positions = shuffle(Array.from(albumCovers.keys()));
                const nextAlbums = [];
                shuffle(availableAlbums)
                    .slice(0, albumCovers.length)
                    .forEach((album, i) => {
                        nextAlbums[positions[i]] = album;
                    });

                // Animate each album cover with staggered timing
                albumCovers.forEach((img, idx) => {
                    const nextAlbum = nextAlbums[idx];
                    if (!nextAlbum) return;

                    // Load the new image first, so no empty frame fades in
                    const url = tileImage(nextAlbum.posterUrl) || '';
                    loadImage(url).then(loaded => {
                        if (!loaded) return;
                        setTimeout(() => {
                            // On a slow connection a later change can have used this album already
                            if (getCurrentlyVisibleIds().has(nextAlbum.posterUrl)) return;
                            img.dataset.poster = nextAlbum.posterUrl;
                            // Its first animation has ended, but would keep the opacity at 1
                            img.style.transition = 'none';
                            img.style.opacity = '1';
                            img.style.animation = 'none';
                            img.offsetHeight; // Force reflow
                            // Smooth fade out with scale
                            img.style.transition = 'all 0.4s cubic-bezier(0.4, 0, 0.2, 1)';
                            img.style.opacity = '0';
                            img.style.transform = 'scale(0.9)';

                            // Change source and fade in
                            setTimeout(() => {
                                img.src = url;
                                img.alt = nextAlbum.title || '';

                                // Reset transform and fade in
                                setTimeout(() => {
                                    img.style.opacity = '1';
                                    img.style.transform = 'scale(1)';
                                }, 50);
                            }, 400);
                        }, idx * 150); // Stagger by 150ms per cover
                    });
                });
            }, albumRotationSeconds * 1000); // Use configured interval
            this._albumRotationIntervalId = rotationInterval;
        },

        /**
         * Set the color of the card that is shown and of the ones that follow
         * @param {string} [color] - Hex color string
         */
        setAccentColor(color) {
            this._accentColor = color || DEFAULT_COLOR;
            document
                .querySelectorAll('.artist-card.spotlight')
                .forEach(card => window.SpotlightCard.setColor(card, this._accentColor));
            document.querySelectorAll('.artist-card-overlay').forEach(overlay => {
                overlay.style.background = this.overlayGradient(this._accentColor);
            });
        },

        overlayGradient(color) {
            const { r, g, b } = this.hexToRgb(color);
            const dark = [r, g, b].map(value => Math.floor(value * 0.67)).join(', ');
            return `linear-gradient(135deg, rgba(${r}, ${g}, ${b}, 0.75), rgba(${dark}, 0.80))`;
        },

        /**
         * Convert hex color to RGB object
         * @param {string} hex - Hex color string (e.g. '#143c8c')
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
                : { r: 20, g: 60, b: 140 }; // Default Deep Blue
        },
    };

    // Add CSS animations
    const style = document.createElement('style');
    style.textContent = `
        @keyframes cardFadeIn {
            to {
                opacity: 1;
                transform: translateY(0) scale(1);
            }
        }
        
        @keyframes albumFadeIn {
            to {
                opacity: 1;
            }
        }

        @media (prefers-reduced-motion: reduce) {
            @keyframes cardFadeIn {
                from {
                    transform: none;
                }
                to {
                    opacity: 1;
                    transform: none;
                }
            }
        }
        
        .artist-card:not(.spotlight) {
            transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1), box-shadow 0.4s ease;
        }
        
        .artist-card:not(.spotlight):hover {
            transform: translateY(-8px) scale(1.02);
            box-shadow: 0 24px 64px rgba(0,0,0,0.9), 0 0 0 1px rgba(255,255,255,0.15);
        }
        
        .artist-card:not(.spotlight) img {
            transition: opacity 0.3s ease;
        }
    `;
    document.head.appendChild(style);
})();
