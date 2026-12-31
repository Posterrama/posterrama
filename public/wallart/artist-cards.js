/**
 * Artist cards: a card for every artist, with the albums. How a card looks is in cards.js.
 */
(function () {
    'use strict';

    const listOf = value =>
        (Array.isArray(value) ? value : String(value || '').split(','))
            .map(one => (typeof one === 'string' ? one : one?.name || '').trim())
            .filter(Boolean);

    /** @returns {any[]} Artists, each with albums */
    const groupByArtist = albums => {
        const artists = new Map();
        for (const album of albums) {
            if (!album) continue;
            const name = album.artist || album.parentTitle || 'Unknown Artist';
            if (!artists.has(name)) artists.set(name, { name, photo: null, albums: [] });
            const artist = artists.get(name);
            artist.albums.push(album);
            artist.photo = artist.photo || album.artistPhoto || null;
        }
        return [...artists.values()];
    };

    const contentOf = ({ name, photo, albums }) => {
        const genres = albums.flatMap(album => [
            ...listOf(album.artistGenres),
            ...listOf(album.genre),
            ...listOf(album.genres),
            ...listOf(album.artistStyles),
        ]);
        return {
            name,
            label: 'Artist',
            count: `${albums.length} album${albums.length === 1 ? '' : 's'}`,
            photo,
            genres: [...new Set(genres)],
            films: albums.map(album => ({
                title: album.album || album.title || '',
                year: album.year,
                line: String(album.year || ''),
                poster: album.posterUrl,
                back: photo || album.backgroundUrl || album.backdropUrl,
            })),
        };
    };

    window.ArtistCards = {
        _run: null,
        contentOf,
        groupByArtist,

        /** The next artist right away (remote control) */
        next() {
            this._run?.next();
        },

        /** Another media list, from the next artist on */
        updateMedia(mediaQueue) {
            const artists = this._build?.(mediaQueue);
            if (artists?.length) this._run?.update(artists);
        },

        stop() {
            this._run?.stop();
            this._run = null;
            this._build = null;
        },

        /**
         * @param {{container: HTMLElement, mediaQueue?: any[], appConfig?: any}} params
         * @returns {{currentPosters: any[], usedPosters: Set<any>}}
         */
        initialize({ container, mediaQueue = [], appConfig = {} }) {
            this.stop(); // A rebuild must not leave the timers of the card before
            const music = appConfig?.wallartMode?.musicMode || {};
            this._build = queue =>
                groupByArtist(queue)
                    .map(artist => [Math.random(), artist])
                    .sort((a, b) => a[0] - b[0])
                    .map(([, artist]) => artist);
            const artists = container ? this._build(mediaQueue) : [];
            if (!artists.length) return { currentPosters: [], usedPosters: new Set() };
            this._run = window.PosterCards.run({
                container,
                className: 'artist-card',
                look: music.artistCards?.look || 'cover',
                square: true,
                groups: artists,
                contentOf,
                cardSeconds: music.artistRotationSeconds ?? 60,
                turnSeconds: music.albumRotationSeconds ?? 15,
            });
            const currentPosters = artists.flatMap(artist => artist.albums);
            const usedPosters = new Set(currentPosters.map(album => album.key || album.id));
            return { currentPosters, usedPosters };
        },
    };
})();
