/**
 * Ask Radarr for a film that is not in the library, only because somebody asks for it in the app on
 * the phone. The connection is the one of "Coming soon", also while those films are not shown.
 */

const logger = require('../utils/logger');
const ArrSource = require('../sources/arr');
const { connectionProblem } = require('./connection-problem');
const { radarrServer } = require('./coming-soon');

const MOST = 12;

/** What cannot be done; the route answers with it */
class WantedError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const isKnown = film => Number(film.id) > 0;
/** Known to Radarr, but somebody turned it off there: it will never come */
const isOff = film => isKnown(film) && film.monitored === false && !isThere(film);
const isThere = film => film.hasFile === true || Number(film.movieFileId) > 0;

/** @param {any} film - As Radarr tells it. Its pictures stay behind: they come from elsewhere */
const toFilm = film => ({
    id: film.tmdbId,
    title: String(film.title),
    year: Number(film.year) || 0,
    minutes: Number(film.runtime) || 0,
    genres: (Array.isArray(film.genres) ? film.genres : []).map(String),
    about: String(film.overview || ''),
    state: !isKnown(film) || isOff(film) ? 'new' : isThere(film) ? 'there' : 'waiting',
});

/** @param {any} config - Application configuration */
function createWanted(config) {
    /** Asks Radarr something, and says in plain words what went wrong */
    async function asking(work) {
        const server = radarrServer(config);
        if (!server) throw new WantedError(400, 'Connect Radarr first');
        try {
            return await work(new ArrSource(server));
        } catch (error) {
            if (error instanceof WantedError) throw error;
            logger.warn('[Wanted] Radarr did not do it', {
                status: error?.response?.status,
                code: error?.code,
            });
            throw new WantedError(
                502,
                connectionProblem(error, {
                    name: 'Radarr',
                    secret: 'API key',
                    address: server.url.replace(/^https?:\/\//i, ''),
                    canTrust: true,
                })
            );
        }
    }

    return {
        /** What there is to choose from */
        async choices() {
            if (!radarrServer(config)) return { isSet: false, profiles: [], folders: [] };
            return { isSet: true, ...(await asking(radarr => radarr.placesForFilms())) };
        },
        /** @param {string} title */
        search: title =>
            asking(async radarr => ({
                films: (await radarr.lookUp(title)).slice(0, MOST).map(toFilm),
            })),
        /**
         * @param {{id: number, profile?: number, folder?: string}} wish - Without a profile or
         *   folder the first one of Radarr
         */
        add: ({ id, profile, folder }) =>
            asking(async radarr => {
                const find = async () =>
                    (await radarr.lookUp(`tmdb:${id}`)).find(one => one.tmdbId === id);
                const film = await find();
                if (!film) throw new WantedError(404, 'Radarr does not know this film');
                const done = { ok: true, title: String(film.title) };
                if (isOff(film))
                    throw new WantedError(
                        400,
                        'This film is in Radarr, but not monitored. Turn that on in Radarr'
                    );
                if (isKnown(film)) return done;
                const { profiles, folders } = await radarr.placesForFilms();
                if (!profiles.length || !folders.length)
                    throw new WantedError(
                        400,
                        'Radarr has no folder or profile for films yet. Make one in its settings'
                    );
                const chosen = profile ?? profiles[0].id;
                const place = folder ?? folders[0];
                if (!profiles.some(one => one.id === chosen))
                    throw new WantedError(400, 'Radarr does not have this profile any more');
                if (!folders.includes(place))
                    throw new WantedError(400, 'Radarr does not have this folder any more');
                try {
                    await radarr.addFilm(film, { profile: chosen, folder: place });
                } catch (error) {
                    // Somebody else was first, or it was added while the answer got lost
                    const now = await find().catch(() => undefined);
                    if (!now || !isKnown(now)) {
                        if (error.response?.status !== 400) throw error;
                        throw new WantedError(
                            502,
                            'Radarr did not add this film. Try it in Radarr'
                        );
                    }
                }
                return done;
            }),
    };
}

module.exports = { WantedError, createWanted };
