/**
 * Radarr, Sonarr and Lidarr: films, series and albums that are on their way.
 *
 * Reads the calendar, and the status for testing the connection. When somebody asks for a film in
 * the app on the phone, it also looks up films, profiles and folders in Radarr, and adds that one
 * film (lib/wanted.js). It changes nothing else. The API key travels in a header, never in an
 * address, and stays with the server that it belongs to.
 *
 * https://radarr.video/docs/api, https://sonarr.tv/docs/api and https://lidarr.audio/docs/api
 */
const nodeFetch = require('node-fetch');
const { executeWithRetry } = require('../utils/source-error-handler');
const { youtubeId } = require('../utils/youtube');
const {
    resolveServerBase,
    isArtworkUrl,
    insecureAgent,
} = require('../routes/helpers/image-origin');

const REQUEST_TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Lidarr still has the first version of the API */
const apiOf = type => (type === 'lidarr' ? '/api/v1' : '/api/v3');

/** An error with the status of the answer, for the retries and for the words on the admin page */
const failed = (message, status) =>
    Object.assign(new Error(message), status ? { response: { status } } : {});

/** A day as 2027-01-15, where the server is */
const dayOf = date =>
    [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map(part => String(part).padStart(2, '0'))
        .join('-');

class ArrSource {
    /**
     * @param {{type: string, name?: string, url: string, apiKey: string, insecureHttps?: boolean}} server
     * @param {{daysAhead?: number, now?: () => Date}} [options]
     */
    constructor(server, { daysAhead = 60, now = () => new Date() } = {}) {
        this.server = server;
        this.daysAhead = daysAhead;
        this.now = now;
    }

    /**
     * @param {string} path - Below /api/v3, or /api/v1 for Lidarr
     * @param {Record<string, string>} [query]
     * @param {any} [body] - With this it is a POST
     * @returns {Promise<any>}
     */
    async request(path, query = {}, body = undefined) {
        const base = resolveServerBase(this.server);
        if (!base) throw Object.assign(new Error('Invalid URL'), { code: 'ERR_INVALID_URL' });
        const start = new URL(`${base.basePath}${apiOf(this.server.type)}${path}`, base.origin);
        start.search = new URLSearchParams(query).toString();

        const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        let url = start;
        for (let hop = 0; ; hop++) {
            let response;
            try {
                response = await nodeFetch(url.href, {
                    method: body ? 'POST' : 'GET',
                    headers: {
                        'X-Api-Key': this.server.apiKey,
                        Accept: 'application/json',
                        ...(body && { 'Content-Type': 'application/json' }),
                    },
                    body: body && JSON.stringify(body),
                    redirect: 'manual',
                    signal,
                    ...(url.protocol === 'https:' && base.insecure ? { agent: insecureAgent } : {}),
                });
            } catch (error) {
                if (!signal.aborted) throw error;
                throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' });
            }
            if (response.status >= 300 && response.status < 400) {
                response.body?.destroy?.();
                const next = new URL(response.headers.get('location') || '', url);
                // The key stays with the server that it belongs to
                const sameServer =
                    next.origin === url.origin ||
                    (next.hostname === url.hostname && next.protocol === 'https:');
                if (hop >= MAX_REDIRECTS || !sameServer) throw failed('Sent elsewhere', 404);
                url = next;
                continue;
            }
            if (!response.ok) {
                response.body?.destroy?.();
                throw failed(`The server answered with status ${response.status}`, response.status);
            }
            try {
                return await response.json();
            } catch (error) {
                if (signal.aborted)
                    throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' });
                throw failed('Not an answer of the API', 404);
            }
        }
    }

    /**
     * @returns {Promise<{name: string, version: string}>}
     */
    async testConnection() {
        const status = await this.request('/system/status');
        const name = String(status?.appName || '');
        if (name.toLowerCase() !== this.server.type) {
            throw Object.assign(failed('Another program answers', 404), { appName: name });
        }
        return { name, version: String(status.version || '') };
    }

    /** @param {string} path @private */
    async list(path, query = {}) {
        const answer = await this.request(path, query);
        if (!Array.isArray(answer)) throw failed('Not a list', 404);
        return answer;
    }

    /**
     * Only Radarr: films by a title, or one by "tmdb:123", which is how Radarr numbers them
     * @param {string} term
     * @returns {Promise<any[]>} As Radarr tells them; the ones in its list have an id
     */
    async lookUp(term) {
        const films = await this.list('/movie/lookup', { term });
        return films.filter(
            one => one?.title && Number.isSafeInteger(one.tmdbId) && one.tmdbId > 0
        );
    }

    /**
     * Only Radarr: the quality profiles and folders that a new film can have
     * @returns {Promise<{profiles: Array<{id: number, name: string}>, folders: string[]}>}
     */
    async placesForFilms() {
        const [profiles, folders] = await Promise.all([
            this.list('/qualityprofile'),
            this.list('/rootfolder'),
        ]);
        return {
            profiles: profiles
                .filter(one => Number.isInteger(one?.id))
                .map(({ id, name }) => ({ id, name: String(name || id) })),
            // Radarr also lists a disk that is not there now
            folders: folders
                .filter(one => typeof one?.path === 'string' && one.accessible !== false)
                .map(({ path }) => path),
        };
    }

    /**
     * Only Radarr: put a film in its list, and let it look for it at once
     * @param {any} film - From lookUp()
     * @param {{profile: number, folder: string}} choice - From placesForFilms()
     */
    async addFilm({ title, tmdbId, year }, { profile, folder }) {
        await this.request(
            '/movie',
            {},
            {
                title,
                tmdbId,
                year,
                qualityProfileId: profile,
                rootFolderPath: folder,
                monitored: true,
                // Not a recording made in a cinema
                minimumAvailability: 'released',
                addOptions: { searchForMovie: true },
            }
        );
    }

    /**
     * What comes in the next days and is not there yet, the first date first.
     * @returns {Promise<any[]>} Titles in the shape of the playlist
     */
    async fetchComing() {
        const now = this.now();
        const query = {
            // Films have a day, episodes a time
            start: `${dayOf(now)}T00:00:00Z`,
            end: `${dayOf(new Date(now.getTime() + this.daysAhead * DAY_MS))}T23:59:59Z`,
            unmonitored: 'false',
        };
        if (this.server.type === 'sonarr') {
            query.start = now.toISOString();
            query.includeSeries = 'true';
        }
        if (this.server.type === 'lidarr') query.includeArtist = 'true';
        const entries = await executeWithRetry(
            async () => {
                const answer = await this.request('/calendar', query);
                if (!Array.isArray(answer)) throw failed('Not a calendar', 404);
                return answer;
            },
            { source: this.server.type, operation: 'fetchCalendar', params: {} }
        );
        const one = this.server.type === 'lidarr' ? this.album : this.film;
        const items =
            this.server.type === 'sonarr'
                ? this.series(entries, now)
                : entries.map(entry => one.call(this, entry, query)).filter(Boolean);
        return items.sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));
    }

    /** @private */
    film(movie, { start, end }) {
        if (!movie?.title || movie.hasFile || movie.monitored === false) return null;
        const [first, last] = [start, end].map(date => date.slice(0, 10));
        // A film that has been in the cinema can still be on its way to the shops
        const next = [
            ['cinema', movie.inCinemas],
            ['digital', movie.digitalRelease],
            ['physical', movie.physicalRelease],
        ]
            .map(([kind, date]) => ({ kind, day: String(date || '').slice(0, 10) }))
            .filter(({ day }) => /^\d{4}-\d\d-\d\d$/.test(day) && day >= first && day <= last)
            .sort((a, b) => a.day.localeCompare(b.day))[0];
        if (!next) return null;
        return this.item(movie, {
            key: `radarr_${movie.tmdbId || movie.id}`,
            type: 'movie',
            releaseDate: next.day,
            releaseKind: next.kind,
        });
    }

    /** @private */
    album(album, { start, end }) {
        if (!album?.title || album.monitored === false) return null;
        // One song can be there long before the rest
        if (album.statistics?.percentOfTracks >= 100) return null;
        const day = String(album.releaseDate || '').slice(0, 10);
        if (!/^\d{4}-\d\d-\d\d$/.test(day) || day < start.slice(0, 10) || day > end.slice(0, 10))
            return null;
        const artist = album.artist?.artistName || '';
        const item = this.item(
            { ...album, year: Number(day.slice(0, 4)) },
            {
                key: `lidarr_${album.foreignAlbumId || album.id}`,
                type: 'music',
                releaseDate: day,
                releaseKind: 'album',
            }
        );
        return (
            item && {
                ...item,
                artist,
                album: album.title,
                tagline: artist,
                backgroundUrl: this.cover(album.artist || {}, 'fanart'),
                runtime: Math.round(album.duration / 60000) || null,
            }
        );
    }

    /**
     * One title per series: its first episode that is still to come.
     * @private
     */
    series(episodes, now) {
        const first = new Map();
        for (const episode of episodes) {
            const date = new Date(episode?.airDateUtc || '');
            if (!episode?.series?.title || episode.hasFile || episode.monitored === false) continue;
            if (Number.isNaN(date.getTime()) || date < now) continue;
            const id = episode.seriesId ?? episode.series.id;
            const known = first.get(id);
            if (!known || date < known.date) first.set(id, { episode, date });
        }
        return [...first.values()]
            .map(({ episode, date }) =>
                this.item(episode.series, {
                    key: `sonarr_${episode.series.tvdbId || episode.series.id}`,
                    type: 'show',
                    releaseDate: date.toISOString(),
                    releaseKind: 'episode',
                    releaseSeason: episode.seasonNumber,
                    releaseEpisode: episode.episodeNumber,
                })
            )
            .filter(Boolean);
    }

    /**
     * @param {any} title - A film of Radarr, a series of Sonarr or an album of Lidarr
     * @param {any} about - What is different for each kind
     * @private
     */
    item(title, about) {
        const posterUrl = this.cover(title, about.type === 'music' ? 'cover' : 'poster');
        // Without a poster there is nothing to show
        if (!posterUrl) return null;
        const ids = { imdb: title.imdbId, tmdb: title.tmdbId, tvdb: title.tvdbId };
        const { ratings } = title;
        const rating = Number(ratings?.imdb?.value || ratings?.tmdb?.value || ratings?.value) || 0;
        return {
            ...about,
            comingSoon: true,
            title: title.title,
            posterUrl,
            thumbnailUrl: posterUrl,
            backgroundUrl: this.cover(title, 'fanart'),
            clearLogoUrl: this.cover(title, 'clearlogo'),
            tagline: '',
            overview: title.overview || '',
            year: title.year || null,
            rating: rating ? Math.round(rating * 10) / 10 : null,
            contentRating: title.certification || null,
            runtime: title.runtime || null,
            genres: Array.isArray(title.genres) ? title.genres : [],
            studio: title.studio || title.network || null,
            imdbUrl: /^tt\d+$/.test(title.imdbId || '')
                ? `https://www.imdb.com/title/${title.imdbId}/`
                : null,
            // Radarr knows the trailer of most films
            youtubeTrailerId: youtubeId(title.youTubeTrailerId),
            guids: Object.entries(ids)
                .filter(([, id]) => id)
                .map(([source, id]) => ({ source, id: String(id) })),
            rottenTomatoes: null,
            source: this.server.type,
        };
    }

    /**
     * An image through our own /image route: from TheTVDB when it is there, otherwise the
     * copy that the program itself keeps.
     * @private
     */
    cover(title, kind) {
        const image = (title.images || []).find(one => one?.coverType?.toLowerCase() === kind);
        if (!image) return null;
        if (image.remoteUrl && isArtworkUrl(image.remoteUrl)) {
            return `/image?url=${encodeURIComponent(image.remoteUrl)}`;
        }
        const own =
            /\/MediaCover\/(Albums\/)?(\d+\/[\w-]+\.(?:jpg|png|gif))(\?lastWrite=\d+)?/i.exec(
                image.url || ''
            );
        if (!own) return null;
        // Lidarr has pictures of albums and of artists
        const folder = this.server.type !== 'lidarr' ? '' : own[1] ? 'album/' : 'artist/';
        const path = `${apiOf(this.server.type)}/mediacover/${folder}${own[2]}${own[3] || ''}`;
        return `/image?server=${encodeURIComponent(this.server.name || '')}&path=${encodeURIComponent(path)}`;
    }
}

module.exports = ArrSource;
