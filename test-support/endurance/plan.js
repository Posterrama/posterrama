/** When which fault comes. Times in minutes that the computer was awake. */

const FAULTS = [
    'media server gone',
    'screens lose their network',
    'media server slow',
    'library changes',
    'media server errors',
    'media server silent',
];
const RESTART = 'server restarts';
const CRASH = 'server crashes';

/**
 * A long test has its restarts in the beginning and near the end: memory that leaks only shows
 * when the server runs for long without one.
 * @param {number} minutes - Of the whole test
 * @returns {Array<{at: number, name: string, minutes: number}>}
 */
function planFaults(minutes) {
    if (minutes < 180) {
        const names =
            minutes < 5
                ? ['media server errors', 'screens lose their network', RESTART]
                : [...FAULTS, RESTART, CRASH];
        const space = (minutes * 0.75) / names.length;
        return names.map((name, i) => ({
            at: minutes * 0.15 + i * space,
            name,
            minutes: Math.min(5, space * 0.3),
        }));
    }
    const restarts = [
        { at: 60, name: RESTART, minutes: 0.2 },
        { at: 120, name: CRASH, minutes: 0.2 },
        { at: minutes - 60, name: RESTART, minutes: 0.2 },
    ];
    const others = [];
    for (let at = 20; at < minutes - 30; at += 40) {
        if (restarts.some(one => at > one.at - 25 && at < one.at + 15)) continue;
        others.push({ at, name: FAULTS[others.length % FAULTS.length], minutes: 8 });
    }
    return [...restarts, ...others].sort((a, b) => a.at - b.at);
}

module.exports = { CRASH, FAULTS, RESTART, planFaults };
