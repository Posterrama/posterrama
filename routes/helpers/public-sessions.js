const { chosenPlayers, chosenLibraries } = require('../../lib/players');

/**
 * Playback sessions for displays without an admin login. They show what is playing, not who is
 * watching or on which device.
 */

// Everything the cinema display reads, minus user, player and network details
const PUBLIC_FIELDS = [
    'ratingKey',
    'key',
    'type',
    'title',
    'grandparentTitle',
    'parentTitle',
    'parentIndex',
    'index',
    'year',
    'thumb',
    'art',
    'grandparentThumb',
    'posterUrl',
    'backdropUrl',
    'duration',
    'viewOffset',
    'progressPercent',
    'rating',
    'audienceRating',
    'audienceRatingImage',
    'contentRating',
    'tagline',
    'summary',
    'genres',
    'addedAt',
    'originallyAvailableAt',
    'videoResolution',
    'width',
    'resolution',
    'videoCodec',
    'audioCodec',
    'audioChannels',
    'aspectRatio',
    'hasHDR',
    'hasDolbyVision',
    'serverName',
    'song',
    'isStill',
];

/**
 * All Now Playing settings that are in use: global, per profile and per device
 */
function collectNowPlayingSettings({ config, profiles = [], devices = [] }) {
    return [
        config?.cinema?.nowPlaying,
        ...profiles.flatMap(profile => [
            profile?.settings?.cinemaNowPlaying,
            profile?.settings?.cinema?.nowPlaying,
        ]),
        ...devices.flatMap(device => [
            device?.settingsOverride?.cinemaNowPlaying,
            device?.settingsOverride?.cinema?.nowPlaying,
        ]),
    ].filter(settings => settings && typeof settings === 'object');
}

/**
 * Decide what displays may see
 * @returns {{enabled: boolean, usernames: Set<string>, chosen: {players: Set<string>, libraries: Set<string>}}}
 *   Whether Now Playing is on anywhere, and the user names, players and libraries that a display
 *   filters on
 */
function getDisplayAccess({ config, profiles = [], devices = [] }) {
    const settings = collectNowPlayingSettings({ config, profiles, devices });
    return {
        enabled: settings.some(entry => entry.enabled === true),
        usernames: new Set(
            [
                ...settings.map(entry => entry.filterUser),
                ...devices.map(device => device?.plexUsername),
            ].filter(name => typeof name === 'string' && name)
        ),
        chosen: {
            players: new Set(settings.flatMap(chosenPlayers)),
            libraries: new Set(settings.flatMap(chosenLibraries)),
        },
    };
}

/**
 * Reduce a session to what a display needs
 * @param {Object} session - Session from one of the pollers
 * @param {string} source - Where the session comes from
 * @param {Set<string>} [usernames] - Names that may be kept because a display filters on them
 * @param {{players?: Set<string>, libraries?: Set<string>}} [chosen] - The same for these
 * @returns {Object} Session without personal details
 */
function toPublicSession(session, source, usernames = new Set(), chosen = {}) {
    const result = {};
    for (const field of PUBLIC_FIELDS) {
        if (session[field] !== undefined) result[field] = session[field];
    }
    result.state = session.state || session.playerState || session.Player?.state || 'unknown';
    result.username = usernames.has(session.username) ? session.username : null;
    if (chosen.players?.has(session.playerId)) result.playerId = session.playerId;
    if (chosen.libraries?.has(session.library)) result.library = session.library;
    result._source = source;
    return result;
}

module.exports = { getDisplayAccess, toPublicSession };
