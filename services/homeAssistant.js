/**
 * What the media players in Home Assistant are playing, over its REST API: an Apple TV, a
 * Chromecast, a Sonos. Only reads the players that were chosen. The one thing it does there is
 * turning on a scene or script that somebody chose for film night.
 *
 * https://developers.home-assistant.io/docs/api/rest and
 * https://developers.home-assistant.io/docs/core/entity/media-player
 */

const crypto = require('crypto');
const { HOME_ASSISTANT, isEntity, isLight, playerId } = require('../lib/players');
const { imageUrl } = require('../lib/playing-images');
const { askPlayer } = require('./playerRequest');

const PLAYING = { playing: 'playing', paused: 'paused', buffering: 'playing' };
const PICTURE = '/api/media_player_proxy/';
const ALL_STATES_MS = 15000;
const TURN_ON_MS = 15000;

const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);

/** "media_player.film_room" when it has no other name */
const nameOf = ({ entity_id: id, attributes }) =>
    attributes?.friendly_name || String(id).split('.')[1].replace(/_/g, ' ');

/** "The Paper Lantern (2019)": some players put the year in the title */
function splitTitle(text) {
    const [, title, year] = /^(.+?)\s*\(((?:19|20)\d\d)\)$/.exec(String(text || '').trim()) || [];
    return title ? { title, year: Number(year) } : { title: String(text || '').trim(), year: null };
}

/**
 * The address of the picture. Home Assistant puts a key in it, which is not needed with our token,
 * so only the part that says which picture it is stays. A picture from elsewhere on the internet is
 * asked from Home Assistant too.
 */
function pictureOf(server, entity) {
    const { entity_picture: picture, entity_picture_local: local } = entity.attributes || {};
    const own = [local, picture].find(one => String(one || '').startsWith(PICTURE));
    // Anything else is a picture of the player, not of what is playing
    if (!own && !/^https?:/i.test(picture || '')) return null;
    const which = own && new URL(own, 'http://home').searchParams.get('cache');
    return imageUrl(
        server,
        `${PICTURE}${entity.entity_id}?cache=${encodeURIComponent(which || hash(own || picture))}`
    );
}

function typeOf({ media_content_type: kind, media_series_title: series, ...more }) {
    if (series || ['tvshow', 'episode'].includes(kind)) return 'episode';
    if (['music', 'track', 'album', 'playlist', 'podcast'].includes(kind)) return 'track';
    if (more.media_artist && more.media_album_name) return 'track';
    return 'movie';
}

/**
 * The state of one player, in the form that the sessions of Plex have
 * @param {any} server
 * @param {any} entity - From /api/states
 * @param {number} now - The clock of Home Assistant
 */
function toSession(server, entity, now) {
    const about = entity?.attributes || {};
    const state = PLAYING[entity?.state];
    const type = typeOf(about);
    const { title, year } = splitTitle(about.media_title || about.media_series_title);
    // On, but it does not tell with what
    if (!state || !title) return null;
    const series = splitTitle(about.media_series_title);
    const isTrack = type === 'track';
    const artist = about.media_artist || about.media_album_artist || null;
    const duration = (Number(about.media_duration) || 0) * 1000;
    // The position is of a moment ago
    const since = Date.parse(about.media_position_updated_at || '');
    const passed = state === 'playing' && entity.state !== 'buffering' && since ? now - since : 0;
    const position = (Number(about.media_position) || 0) * 1000 + Math.max(0, passed);
    const season = Number(about.media_season);
    return {
        ratingKey: `ha-${hash(JSON.stringify([type, title, series.title, artist, about.media_season, about.media_episode]))}`,
        type,
        title,
        year: series.year || year,
        grandparentTitle: (type === 'episode' && series.title) || (isTrack && artist) || null,
        parentTitle:
            (type === 'episode' && season > 0 && `Season ${season}`) ||
            (isTrack && about.media_album_name) ||
            null,
        parentIndex: season > 0 ? season : undefined,
        index: Number(about.media_episode) || undefined,
        // Something with a maker, such as a video of a channel, is no film from a library
        isElsewhere: isTrack || (type === 'movie' && !!artist),
        posterUrl: null,
        otherPicture: pictureOf(server, entity),
        song: isTrack ? [title, artist].filter(Boolean).join(' · ') : null,
        genres: [],
        duration,
        viewOffset: Math.round(duration ? Math.min(duration, position) : position),
        state,
        playerId: playerId(HOME_ASSISTANT, { id: entity.entity_id }),
        playerTitle: nameOf(entity),
        serverName: server.label,
        _source: HOME_ASSISTANT,
    };
}

/**
 * @returns {Promise<{sessions: any[], players: any[]}>} What is playing, and what the chosen players
 *   are called
 */
async function readHomeAssistant(server) {
    const answers = await Promise.all(
        server.entities.map(id =>
            askPlayer(server, `/api/states/${id}`).catch(error => {
                // A player that was taken away is not a problem of Home Assistant
                if (error.status === 404) return null;
                throw error;
            })
        )
    );
    const found = answers.filter(answer => isEntity(answer?.data?.entity_id));
    return {
        sessions: found.map(({ data, date }) => toSession(server, data, date)).filter(Boolean),
        players: found.map(({ data }) => ({
            id: playerId(HOME_ASSISTANT, { id: data.entity_id }),
            name: nameOf(data),
            source: HOME_ASSISTANT,
        })),
    };
}

async function listThe(isOne, server) {
    const { data } = await askPlayer(server, '/api/states', { timeoutMs: ALL_STATES_MS });
    if (!Array.isArray(data)) throw Object.assign(new Error('Not Home Assistant'), { status: 404 });
    return data
        .filter(one => isOne(one?.entity_id))
        .map(one => ({ id: one.entity_id, name: nameOf(one) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** @returns {Promise<Array<{id: string, name: string}>>} Every media player, by name */
const listHomeAssistantPlayers = server => listThe(isEntity, server);

/** @returns {Promise<Array<{id: string, name: string}>>} Every scene and script, by name */
const listHomeAssistantScenes = server => listThe(isLight, server);

/**
 * @param {any} server
 * @param {string} id - A scene or a script, nothing else
 */
async function turnOnScene(server, id) {
    if (!isLight(id)) throw new Error('Not a scene or script');
    await askPlayer(server, `/api/services/${id.split('.')[0]}/turn_on`, {
        body: { entity_id: id },
        // It answers when the lamps have changed
        timeoutMs: TURN_ON_MS,
        isText: true,
    });
}

module.exports = {
    readHomeAssistant,
    listHomeAssistantPlayers,
    listHomeAssistantScenes,
    turnOnScene,
};
