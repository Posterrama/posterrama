/**
 * What is playing on a Dune HD, over its "IP control" on port 80, and on the players that are made
 * with it: those of R_volution, and the Zappiti Neo. Written from the overview that Dune HD publishes
 * (protocol version 5); not tried on a real player. The overview does not have `playback_state`,
 * `playback_url` and the size of the video: those are known from what others made for these players.
 * That R_volution and Zappiti answer in the same way is an assumption.
 *
 *     GET /cgi-bin/do?cmd=status
 *
 * Only this one, and `get_file` for the picture that it names. Everything else would operate it.
 */

const crypto = require('crypto');
const { playerId } = require('../lib/players');
const { imageUrl } = require('../lib/playing-images');
const { titleOfFile } = require('../lib/file-title');
const { qualityFromSize } = require('../utils/video-quality');
const { askPlayer } = require('./playerRequest');

const STATUS = '/cgi-bin/do?cmd=status';
const MAX_CAPTION = 500;
const PICTURE = /\.(jpe?g|png|gif|bmp)$/i;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
const seconds = value => Math.max(0, Number(value) || 0) * 1000;

const readable = text =>
    text.replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|(\w+));/gi, (all, number, hex, name) => {
        if (name) return ENTITIES[name] ?? all;
        const code = number ? Number(number) : Number.parseInt(hex, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });

/**
 * @param {string} text - <command_result><param name="…" value="…"/>…</command_result>
 * @returns {Object<string, string>|null} Null when it is something else
 */
function parseStatus(text) {
    if (!/<command_result\b/.test(text)) return null;
    const status = Object.create(null);
    for (const [, name, double, single] of text.matchAll(
        /<param\s+name=["'](\w+)["']\s+value=(?:"([^"]*)"|'([^']*)')/g
    ))
        status[name] = readable(double ?? single);
    return status;
}

async function ask(server) {
    const { data } = await askPlayer(server, STATUS, { isText: true });
    const status = parseStatus(data);
    if (!status?.player_state) throw Object.assign(new Error('Not Dune HD'), { status: 404 });
    return status;
}

/** "Paper%20Lantern.mkv": a network address can be written like this */
const decoded = text => {
    try {
        return decodeURIComponent(text);
    } catch (_) {
        return text;
    }
};

/** From the name of the file, or from what the player shows: whichever knows the year */
function aboutOf(url, caption) {
    const isStream = /^(https?|udp|rtp|rtsp|rtmp|mms|igmp):/i.test(url);
    const file = titleOfFile(isStream ? '' : /^\w+:\/\//.test(url) ? decoded(url) : url);
    // "Paper Lantern.mkv (4 of 21)"
    const shown = titleOfFile(caption.replace(/\s*\(\d+ of \d+\)\s*$/i, ''));
    if (!shown.title || file.year || file.series) return file;
    return shown.year || shown.series || !file.title ? shown : file;
}

function toSession(server, status) {
    const url = status.playback_url || '';
    const caption = (status.playback_caption || '').slice(0, MAX_CAPTION).trim();
    const { title, year, series, season, episode } = aboutOf(url, caption);
    if (!title) return null;
    const picture = status.playback_picture || '';
    // Only a file on the player itself, and only a picture. Others can be anywhere on the internet.
    const isPicture = PICTURE.test(picture) && !/^https?:/i.test(picture);
    const isPaused = status.playback_state === 'paused' || status.playback_speed === '0';
    return {
        ratingKey: `${server.type}-${hash(url || caption)}`,
        type: series ? 'episode' : 'movie',
        title,
        year: year || null,
        grandparentTitle: series || null,
        parentTitle: series && season ? `Season ${season}` : null,
        parentIndex: series ? season : undefined,
        index: series ? episode : undefined,
        posterUrl: null,
        // It can be a poster, but the logo of a channel too: your own library goes first
        otherPicture: isPicture
            ? imageUrl(
                  server,
                  `/cgi-bin/do?cmd=get_file&path=${encodeURIComponent(picture)}`,
                  `${series || ''}\n${title}`
              )
            : null,
        backdropUrl: null,
        resolution: qualityFromSize(status.playback_video_width, status.playback_video_height),
        width: Number(status.playback_video_width) || null,
        duration: seconds(status.playback_duration),
        viewOffset: seconds(status.playback_position),
        state: isPaused ? 'paused' : 'playing',
        playerId: playerId(server.type, server),
        playerTitle: server.label,
        serverName: server.label,
        _source: server.type,
    };
}

/** @returns {Promise<any[]>} What is playing now, at most one */
async function readDune(server) {
    const status = await ask(server);
    // Also when its own menu is over the film
    const isPlayer =
        /_playback$/.test(status.player_state) ||
        (status.player_state === 'osd_screen' &&
            ['playing', 'paused'].includes(status.playback_state));
    if (!isPlayer || status.playback_state === 'stopped' || status.is_video === '0') return [];
    const session = toSession(server, status);
    return session ? [session] : [];
}

/** @returns {Promise<{model: string, isOn: boolean}>} */
async function testDune(server) {
    const status = await ask(server);
    return { model: status.product_name || '', isOn: status.player_state !== 'standby' };
}

module.exports = { readDune, testDune, parseStatus };
