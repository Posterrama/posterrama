// Reading the library: following it after a change, and saying in words what came out of it.
import { h, field, button, toast, warn, working, formDialog } from './ui.js';
import { range } from './controls.js';
import { get, post, loadSettings, saveSettings, restart } from './api.js';

/** At most this many of one server at a time, unless something else is chosen */
export const LIMITS = {
    movies: { def: 300, min: 10, max: 2000, label: 'Films' },
    shows: { def: 100, min: 10, max: 1000, label: 'Series' },
};
export const limitsOf = config =>
    Object.fromEntries(
        Object.entries(LIMITS).map(([key, { def }]) => [
            key,
            Number(config?.libraryLimits?.[key]) || def,
        ])
    );

const number = n => n.toLocaleString('en-US');
const and = list => list.join(' and ');
const name = (key, n) => (key === 'shows' ? 'series' : n === 1 ? 'film' : 'films');

/** "300 of 925 films and 80 series"; empty when nothing is known */
export function howMany(available = {}, used = {}) {
    return and(
        Object.keys(LIMITS)
            .map(key => {
                const all = available?.[key];
                const now = Math.min(used?.[key] ?? all, all ?? Infinity);
                if (!Number.isFinite(now) || !(all || now)) return '';
                return now < all
                    ? `${number(now)} of ${number(all)} ${name(key, all)}`
                    : `${number(now)} ${name(key, now)}`;
            })
            .filter(Boolean)
    );
}

/** The numbers of all servers together, from the answer of the server: { available, used } */
export function countsOf(answer) {
    const { libraryCounts, available, used } = answer || {};
    if (!libraryCounts?.length) return { available, used };
    const sum = what =>
        Object.fromEntries(
            Object.keys(LIMITS).map(key => [
                key,
                libraryCounts.reduce((total, one) => total + (one[key]?.[what] || 0), 0),
            ])
        );
    return { available: sum('available'), used: sum('used') };
}

const SOURCES = { 'Local Directory': 'your own files' };
const SERVERS = { plex: 'Plex', jellyfin: 'Jellyfin', romm: 'RomM' };

/** What the titles are: the ones of the media servers, and how many came from somewhere else */
function partsOf(total, { available, used }) {
    const parts = howMany(available, used);
    const known = Object.keys(LIMITS).reduce(
        (sum, key) =>
            sum + Math.min(used?.[key] ?? available?.[key] ?? 0, available?.[key] ?? Infinity),
        0
    );
    if (!parts || known === total) return parts;
    // Limited to fewer titles: the parts would not add up
    if (known > total) return '';
    return `${parts.replace(' and ', ', ')} and ${number(total - known)} from elsewhere`;
}

/** What a reading of the library gave: { text, bad } */
export function outcome(answer) {
    const total = Number(answer?.itemCount) || 0;
    const parts = partsOf(total, countsOf(answer));
    const now = total
        ? `There ${total === 1 ? 'is' : 'are'} now ${number(total)} ${total === 1 ? 'title' : 'titles'}${parts ? `: ${parts}` : ''}.`
        : 'There are no titles now.';
    const failed = (answer?.failedSources || []).map(one => SOURCES[one] || one);
    const lost = (answer?.missingLibraries || []).map(
        one => `“${one.name}” is not found in ${SERVERS[one.type] || one.server} any more.`
    );
    return {
        text: [failed.length && `Could not reach ${and(failed)}.`, ...lost, now]
            .filter(Boolean)
            .join(' '),
        bad: !!(failed.length || lost.length || !total),
    };
}

export function sayOutcome(answer) {
    const { text, bad } = outcome(answer);
    if (bad) warn(text);
    else toast(text, { time: 7000 });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Read the library; when the server restarts in between, ask again as soon as it is back */
async function read() {
    try {
        return await post('/api/admin/refresh-media');
    } catch (error) {
        if (error.status !== 0) throw error;
        for (let tries = 0; ; tries++) {
            await wait(2000);
            const back = await get('/health').catch(() => null);
            if (back) return post('/api/admin/refresh-media');
            if (tries > 30) throw error;
        }
    }
}

let latest;
/**
 * After saving, when the server reads the library again: say so, wait for it, and say what there
 * is now. `counted` updates the numbers on the page.
 */
export async function reading(counted) {
    const mine = (latest = {});
    const done = working('Saved. Now reading your library…');
    try {
        const answer = await read();
        // A later change is being read already: that one tells
        if (mine !== latest) return;
        await counted?.(answer);
        sayOutcome(answer);
    } catch (error) {
        if (mine === latest && !error.silent)
            warn(`Saved, but your library could not be read: ${error.message}`);
    } finally {
        done();
    }
}

/** After saving: some changes only work after a restart, and the server says which */
export async function finish(answer, text, counted) {
    if (answer?.restartRequired) return restart({ text });
    if (answer?.mediaRefreshing) return void reading(counted);
    toast('Saved');
}

const SCORE = 'rottenTomatoesMinimumScore';
/** Which films and series come by, on every screen: how many at a time, and how good */
export async function askLimits(counted) {
    const { config } = await loadSettings(true);
    const now = limitsOf(config);
    const inputs = {};
    // Kept as a percentage, shown the way ratings are
    let score = (Number(config[SCORE]) || 0) / 10;
    const said = h('output', {});
    const sayScore = () => (said.textContent = score ? `${score} of 10` : 'Every rating');
    sayScore();
    return formDialog({
        title: 'What comes by',
        content: () => [
            h(
                'p',
                {},
                'A big library is not used all at once: that would be too much for a small computer or a television. Posterrama picks this many at random from Plex, and as many from Jellyfin. Each time it reads your library it picks others.'
            ),
            Object.entries(LIMITS).map(([key, { label, min, max, def }]) => {
                inputs[key] = h('input', {
                    type: 'number',
                    class: 'input',
                    required: true,
                    inputmode: 'numeric',
                    min,
                    max,
                    step: 1,
                    value: now[key],
                });
                return field(label, inputs[key], `From ${min} to ${number(max)}. Normally ${def}.`);
            }),
            h(
                'div',
                { class: 'field' },
                h('div', { class: 'top' }, h('b', {}, 'Only films rated from'), said),
                range({
                    'aria-label': 'Only films rated from',
                    min: 0,
                    max: 10,
                    step: 0.5,
                    value: score,
                    onInput: event => {
                        score = Number(event.target.value);
                        sayScore();
                    },
                }),
                h(
                    'div',
                    { class: 'help' },
                    'By Rotten Tomatoes. Films below this do not come by on any screen; films without a rating stay.'
                )
            ),
        ],
        submit: async () => {
            const libraryLimits = Object.fromEntries(
                Object.keys(LIMITS).map(key => [key, Number(inputs[key].value)])
            );
            const change = { libraryLimits, [SCORE]: Math.round(score * 10) };
            await finish(await saveSettings(change), undefined, counted);
        },
    });
}

export const limitsButton = counted =>
    button('What comes by', { onClick: () => askLimits(counted) });
