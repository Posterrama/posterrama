/**
 * What is playing on Kodi, and starting a film there, over its own JSON-RPC (turned on in Kodi under
 * Services, Control).
 *
 * https://kodi.wiki/view/JSON-RPC_API/v12
 */

const crypto = require('crypto');
const { KODI, playerId } = require('../lib/players');
const { imageUrl } = require('../lib/playing-images');
const { qualityFromSize } = require('../utils/video-quality');
const { titleOfFile } = require('../lib/file-title');
const { plain } = require('../lib/coming-soon');
const { askPlayer } = require('./playerRequest');

const PLAYER = { id: 'player', name: 'Kodi' };
const TYPES = { episode: 'episode', song: 'track', musicvideo: 'clip' };
const ITEM_FIELDS = [
    'title',
    'year',
    'thumbnail',
    'fanart',
    'art',
    'showtitle',
    'season',
    'episode',
    'album',
    'artist',
    'runtime',
    'plot',
    'tagline',
    'genre',
    'director',
    'studio',
    'mpaa',
    'rating',
    'streamdetails',
];
const AUDIO = {
    ac3: 'Dolby Digital',
    eac3: 'Dolby Digital+',
    truehd: 'Dolby TrueHD',
    dca: 'DTS',
    dtshd_ma: 'DTS-HD MA',
};

/**
 * Several questions in one request
 * @param {any} server
 * @param {Array<[string, Object?]>} calls - Method and parameters
 * @returns {Promise<any[]>} The results; undefined for a question that Kodi does not know
 */
async function rpc(server, calls) {
    const { data } = await askPlayer(server, '/jsonrpc', {
        body: calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params })),
    });
    if (!Array.isArray(data)) throw Object.assign(new Error('Not Kodi'), { status: 404 });
    return calls.map((_, id) => data.find(one => one?.id === id)?.result);
}

const first = value => (Array.isArray(value) ? value[0] : value) || null;
const milliseconds = time =>
    (((time?.hours || 0) * 60 + (time?.minutes || 0)) * 60 + (time?.seconds || 0)) * 1000 +
    (time?.milliseconds || 0);

/** Kodi gives an address of its own for every picture; its default icons are no poster */
const picture = (server, ...images) => {
    const image = images.find(one => /^image:\/\/(?!Default\w*\.png)./.test(one || ''));
    return image ? imageUrl(server, `/image/${encodeURIComponent(image)}`) : null;
};

function specsOf({ video, audio } = /** @type {any} */ ({})) {
    const [picture, sound] = [video?.[0], audio?.[0]];
    const channels = Number(sound?.channels) || 0;
    const codec = String(sound?.codec || '').toLowerCase();
    const range = String(picture?.hdrtype || '').toLowerCase();
    return {
        resolution: picture ? qualityFromSize(picture.width, picture.height) : null,
        width: picture?.width || null,
        videoCodec: picture?.codec || null,
        aspectRatio: picture?.aspect ? Number(picture.aspect).toFixed(2) : null,
        audioCodec: AUDIO[codec] || codec.toUpperCase() || null,
        audioChannels: !channels
            ? null
            : channels >= 8
              ? '7.1'
              : channels >= 6
                ? '5.1'
                : `${channels}.0`,
        hasHDR: !!range,
        hasDolbyVision: range === 'dolbyvision',
    };
}

/** What Kodi tells, in the form that the sessions of Plex have */
function toSession(server, item, properties) {
    const file = item.title ? null : titleOfFile(item.label);
    const type = TYPES[item.type] || (file?.series ? 'episode' : 'movie');
    const { title, year } = file || item;
    if (!title) return null;
    const series = item.showtitle || file?.series;
    const season = file ? file.season : item.season;
    const art = item.art || {};
    const isTrack = type === 'track';
    const artist = first(item.artist);
    const poster = isTrack
        ? picture(server, art['album.thumb'], item.thumbnail, art.thumb)
        : picture(server, art['tvshow.poster'], art['season.poster'], art.poster);
    const isPaused = properties.speed === 0;
    return {
        ratingKey: `kodi-${item.type}-${item.id > 0 ? item.id : crypto.createHash('sha256').update(title).digest('hex').slice(0, 24)}`,
        type,
        title,
        year: Number(year) || null,
        grandparentTitle: (type === 'episode' && series) || (isTrack && artist) || null,
        parentTitle:
            (type === 'episode' && season > 0 && `Season ${season}`) ||
            (isTrack && item.album) ||
            null,
        parentIndex: type === 'episode' ? season : undefined,
        index: type === 'episode' ? (file ? file.episode : item.episode) : undefined,
        posterUrl: poster,
        // A picture from the film itself, for when there is nothing better
        otherPicture: isTrack ? null : picture(server, item.thumbnail, art.thumb),
        backdropUrl: picture(server, art.fanart, art['tvshow.fanart'], item.fanart),
        song: isTrack ? [title, artist].filter(Boolean).join(' · ') : null,
        tagline: item.tagline || null,
        summary: item.plot || null,
        genres: item.genre || [],
        directors: item.director || [],
        studio: first(item.studio),
        contentRating: String(item.mpaa || '').replace(/^Rated\s+/i, '') || null,
        rating: Number(item.rating) || null,
        ...(isTrack ? {} : specsOf(item.streamdetails)),
        duration: milliseconds(properties.totaltime) || (Number(item.runtime) || 0) * 1000,
        viewOffset: milliseconds(properties.time),
        state: isPaused ? 'paused' : 'playing',
        playerId: playerId(KODI, PLAYER),
        playerTitle: PLAYER.name,
        serverName: server.label,
        _source: KODI,
    };
}

/** @returns {Promise<any[]>} What is playing now, at most one */
async function readKodi(server) {
    const [active] = await rpc(server, [['Player.GetActivePlayers']]);
    // Not a slide show of photos
    const players = (active || []).filter(one => ['video', 'audio'].includes(one?.type));
    const player = players.find(one => one.type === 'video') || players[0];
    if (!player) return [];
    const { playerid } = player;
    const ask = properties =>
        rpc(server, [
            ['Player.GetItem', { playerid, properties }],
            ['Player.GetProperties', { playerid, properties: ['time', 'totaltime', 'speed'] }],
        ]);
    let [answer, state] = await ask(ITEM_FIELDS);
    // An older Kodi refuses the whole question for one field that it does not know
    if (!answer) [answer, state] = await ask(['title', 'year', 'thumbnail', 'fanart', 'showtitle']);
    const session = answer?.item && toSession(server, answer.item, state || {});
    return session ? [session] : [];
}

/** @returns {Promise<{version: string}>} */
async function testKodi(server) {
    const [application] = await rpc(server, [
        ['Application.GetProperties', { properties: ['name', 'version'] }],
    ]);
    const { major, minor } = application?.version || {};
    if (major === undefined) throw Object.assign(new Error('Not Kodi'), { status: 404 });
    return { version: `${major}.${minor || 0}` };
}

/**
 * The film in the library of Kodi itself, by its title and year
 * @param {any} server
 * @param {{title: string, year?: number|null}} film
 * @returns {Promise<number|null>} The number that Kodi gave it
 */
async function findKodiFilm(server, { title, year }) {
    const [answer] = await rpc(server, [
        [
            'VideoLibrary.GetMovies',
            {
                properties: ['title', 'year'],
                filter: { field: 'title', operator: 'is', value: title },
            },
        ],
    ]);
    const found = (Array.isArray(answer?.movies) ? answer.movies : []).filter(
        one => Number.isInteger(one?.movieid) && plain(one.title || one.label) === plain(title)
    );
    // A film can be shown at a festival the year before, so one year apart is the same film
    const apart = one => Math.abs(Number(one.year) - Number(year));
    if (year)
        return (
            found.filter(one => apart(one) <= 1).sort((a, b) => apart(a) - apart(b))[0]?.movieid ??
            null
        );
    // Without a year two films with one title cannot be told apart
    return found.length === 1 ? found[0].movieid : null;
}

/**
 * @param {any} server
 * @param {number} movieid - From findKodiFilm()
 * @param {number} [from] - In milliseconds
 */
async function startKodiFilm(server, movieid, from = 0) {
    const seconds = Math.floor(from / 1000);
    const resume = {
        hours: Math.floor(seconds / 3600),
        minutes: Math.floor(seconds / 60) % 60,
        seconds: seconds % 60,
    };
    const wish = { item: { movieid }, ...(from && { options: { resume } }) };
    const [answer] = await rpc(server, [['Player.Open', wish]]);
    if (answer !== 'OK') throw new Error('Kodi did not start the film');
}

const kodiPlayer = () => ({ id: playerId(KODI, PLAYER), name: PLAYER.name, source: KODI });

module.exports = { readKodi, testKodi, findKodiFilm, startKodiFilm, kodiPlayer };
