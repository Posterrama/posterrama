/**
 * What is playing on a Zidoo, over the HTTP interface of its own Control Center on port 9529. Written
 * from what the maker and others tell about it; not tried on a real player.
 *
 * It only asks. A film that is in the player's own library has its name and poster there; for others
 * only the name of the file is known.
 */

const crypto = require('crypto');
const { ZIDOO, playerId } = require('../lib/players');
const { imageUrl } = require('../lib/playing-images');
const { titleOfFile } = require('../lib/file-title');
const { qualityFromSize } = require('../utils/video-quality');
const { askPlayer } = require('./playerRequest');

const OK = 200;
const PLAYING = 1;
const KEEP = 100;
// The library of the player is asked once for a film, and does not hold up what plays
const LIBRARY_MS = 3000;
const FOUND_FOR_MS = 60 * 60 * 1000;
const MISSED_FOR_MS = 5 * 60 * 1000;

/** In this order: the names have each other in them
 * @type {Array<[RegExp, string]>} */
const SOUND = [
    [/true-?hd/i, 'Dolby TrueHD'],
    [/dts.?x\b/i, 'DTS:X'],
    [/dts.?hd.?(ma|master)/i, 'DTS-HD MA'],
    [/dts.?hd/i, 'DTS-HD'],
    [/dts/i, 'DTS'],
    [/e-?ac-?3|dd\+|ddp|digital ?(\+|plus)/i, 'Dolby Digital+'],
    [/ac-?3|dolby digital/i, 'Dolby Digital'],
    [/flac/i, 'FLAC'],
    [/pcm/i, 'PCM'],
    [/aac/i, 'AAC'],
];

const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
const whole = value => (Number(value) > 0 ? Math.round(Number(value)) : 0);
const idOf = value => (/^\d{1,12}$/.test(String(value ?? '')) ? String(value) : null);

/** @type {Map<string, {until: number, about: any}>} */
const kept = new Map();

/**
 * What the player's own library knows about a file, or nothing
 * @param {any} server
 * @param {string} path
 */
async function askLibrary(server, path) {
    if (!path) return {};
    const key = `${server.name}\n${path}`;
    const before = kept.get(key);
    if (before && before.until > Date.now()) return before.about;
    const about = await askPlayer(
        server,
        // It wants the slashes of the path as they are
        `/ZidooPoster/v2/getAggregationOfFile?path=${encodeURIComponent(path).replace(/%2F/g, '/')}`,
        { timeoutMs: LIBRARY_MS }
    ).then(
        ({ data }) => (data && typeof data === 'object' ? data : {}),
        () => ({})
    );
    const isFound = !!(about.movie || about.episode);
    kept.delete(key);
    kept.set(key, { until: Date.now() + (isFound ? FOUND_FOR_MS : MISSED_FOR_MS), about });
    if (kept.size > KEEP) kept.delete(kept.keys().next().value ?? '');
    return about;
}

/** Name, year and the numbers of the pictures */
function fromLibrary({ movie, episode, season }) {
    const about = one => ({ ...one?.aggregation, ...one });
    const yearOf = one =>
        Number(/^(\d{4})/.exec(String(about(one).releaseDate || ''))?.[1]) || null;
    if (episode) {
        const [part, whole] = [about(episode), about(season)];
        const series = String(whole.tvName || '').trim();
        const name = String(part.name || '').trim() || series;
        if (!series || !name) return null;
        return {
            type: 'episode',
            title: name,
            // The year of an episode is not that of its series, and the library is searched for that
            year: null,
            series,
            season: whole.seasonNumber,
            episode: part.episodeNumber,
            // The series first, then the season that this episode is in
            picture: idOf(whole.parentId) || idOf(whole.id) || idOf(part.parentId),
        };
    }
    const title = String(about(movie).name || '').trim();
    if (!title) return null;
    return { type: 'movie', title, year: yearOf(movie), picture: idOf(movie.id) };
}

/** " DTS-HD MA 7.1 48.0KHz (1/5)" */
function soundOf(text) {
    const [, channels] = /\b(\d\.[01])\b(?!\s*k?hz)/i.exec(String(text || '')) || [];
    const [, name] = SOUND.find(([known]) => known.test(String(text || ''))) || [];
    return { audioCodec: name || null, audioChannels: (name && channels) || null };
}

function toSession(server, video, known) {
    const { title: called, path, output } = video;
    // The address of a stream says nothing about the film, such as /emby/videos/33370/stream.bluray
    const isStream = /^https?:|\/videos\/[^/]+\/stream\b/i.test(path);
    const file = titleOfFile((!isStream && path) || called);
    const found = known || {
        type: file.series ? 'episode' : 'movie',
        ...file,
        title: file.title || String(called || '').trim(),
        picture: null,
    };
    if (!found.title) return null;
    const isEpisode = found.type === 'episode';
    const season = Number(found.season);
    const picture = kind =>
        found.picture &&
        // Numbers are used again after the library was made anew, so the title counts too
        imageUrl(
            server,
            `/ZidooPoster/v2/${kind}?id=${found.picture}`,
            `${found.series || ''}\n${found.title}`
        );
    // What goes to the screen: a film in SDR can be shown in HDR, but not one that fills it with 4K
    const isWide = whole(video.width) > 1920;
    const range = isWide ? String(output || '') : '';
    const hasDolbyVision = /dolby ?vision|\bDV\b/i.test(range);
    return {
        ratingKey: `${ZIDOO}-${hash(path || called)}`,
        type: found.type,
        title: found.title,
        year: found.year || null,
        grandparentTitle: isEpisode ? found.series : null,
        parentTitle: isEpisode && season > 0 ? `Season ${season}` : null,
        parentIndex: isEpisode && season >= 0 ? season : undefined,
        index: isEpisode && Number(found.episode) >= 0 ? Number(found.episode) : undefined,
        posterUrl: picture('getPoster') || null,
        backdropUrl: picture('getBackdrop') || null,
        resolution: qualityFromSize(video.width, video.height),
        width: whole(video.width) || null,
        ...soundOf(video.audioInfo),
        hasHDR: hasDolbyVision || /\bHDR|\bHLG\b/i.test(range),
        hasDolbyVision,
        duration: whole(video.duration),
        viewOffset: whole(video.currentPosition),
        state: Number(video.status) === PLAYING ? 'playing' : 'paused',
        playerId: playerId(ZIDOO, server),
        playerTitle: server.label,
        serverName: server.label,
        _source: ZIDOO,
    };
}

/** @returns {Promise<any[]>} What is playing now, at most one */
async function readZidoo(server) {
    const { data } = await askPlayer(server, '/ZidooVideoPlay/getPlayStatus');
    if (typeof data?.status !== 'number')
        throw Object.assign(new Error('Not Zidoo'), { status: 404 });
    // 806 and others: nothing plays, or it is on its way to something else
    if (data.status !== OK || !data.video) return [];
    const video = {
        ...data.video,
        title: String(data.video.title || ''),
        path: String(data.video.path || ''),
    };
    const isThere = (video.title || video.path) && (whole(video.duration) || whole(video.width));
    // Paused has another number per version, and so has nothing at all: then there is no film either
    if (Number(video.status) !== PLAYING && !isThere) return [];
    const session = toSession(server, video, fromLibrary(await askLibrary(server, video.path)));
    return session ? [session] : [];
}

/** @returns {Promise<{model: string}>} */
async function testZidoo(server) {
    const { data } = await askPlayer(server, '/ZidooControlCenter/getModel');
    if (data?.status !== OK || !data.model)
        throw Object.assign(new Error('Not Zidoo'), { status: 404 });
    return { model: String(data.model) };
}

module.exports = { readZidoo, testZidoo };
