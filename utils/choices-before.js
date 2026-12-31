// The choices for Cinema that went away in 5.3, and what each of them is now. Settings that were
// stored before, for the whole server or for one screen, go on with the choice that is most like it.
const letters = { retro: 'cinematic', neon: 'modern', scifi: 'modern', bold: 'poster' };
const shadows = { neon: 'none', glow: 'none' };
const comesIn = names =>
    names.reduce((all, [now, ...old]) => {
        for (const one of old) all[one] = now;
        return all;
    }, {});
const BEFORE = {
    'poster.style': { neon: 'floating', doubleBorder: 'framed', ornate: 'framed' },
    'poster.overlay': {
        paper: 'none',
        scanlines: 'none',
        vhs: 'none',
        vintage: 'monochrome',
        oldMovie: 'grain',
    },
    'background.mode': { starfield: 'solid', curtain: 'ambient', gradient: 'blurred' },
    'globalEffects.colorFilter': { cool: 'none', warm: 'none' },
    'globalEffects.fontFamily': letters,
    'globalEffects.textEffect': shadows,
    'header.typography.fontFamily': letters,
    'footer.typography.fontFamily': letters,
    'header.typography.shadow': shadows,
    'header.typography.decoration': { frame: 'none', underline: 'none' },
    'header.typography.textEffect': comesIn([
        ['flow', 'gradient', 'gradient-rainbow'],
        ['gold', 'gradient-gold', 'gold-metallic', 'vintage', 'fire'],
        ['steel', 'gradient-silver', 'metallic', 'chrome'],
        ['glass', 'ice'],
        ['none', 'outline', 'outline-thick', 'outline-double', 'retro'],
    ]),
    'header.typography.entranceAnimation': comesIn([
        ['fade', 'fade-words', 'slide-left', 'slide-right', 'slide-top', 'slide-bottom'],
        ['fade', 'zoom', 'zoom-bounce', 'drop', 'rotate-3d', 'flip', 'float'],
        ['blur-focus', 'cinematic'],
    ]),
    'nowPlaying.timelineBorder.style': {
        dashed: 'solid',
        dotted: 'solid',
        neon: 'solid',
    },
};

/**
 * Gives the settings of Cinema the choices of now.
 * @param {any} cinema - Is changed itself
 * @returns {boolean} Whether anything was different
 */
function tidy(cinema) {
    let isChanged = false;
    const own = cinema?.presets?.customStyles;
    for (const look of Array.isArray(own) ? own : [])
        for (const part of [look, { globalEffects: look?.typography }])
            isChanged = tidy(part) || isChanged;
    const typography = cinema?.header?.typography;
    // A glow was a kind of shadow; it is the light from behind now
    const glows = ['neon', 'glow'].includes(typography?.shadow);
    if (glows && (typography.textEffect || 'none') === 'none') typography.textEffect = 'backlit';
    for (const [path, choices] of Object.entries(BEFORE)) {
        const parts = path.split('.');
        const last = parts.pop() || '';
        const place = parts.reduce((at, part) => at?.[part], cinema);
        const stored = place?.[last];
        if (typeof stored !== 'string' || !Object.hasOwn(choices, stored)) continue;
        place[last] = choices[stored];
        isChanged = true;
    }
    return isChanged;
}

module.exports = { BEFORE, tidy };
