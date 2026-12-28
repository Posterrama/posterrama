/**
 * Remembers for one screen what works, and since when: to tell how long it took until everything
 * was right again after a fault.
 */
function createChecks(names, now = Date.now) {
    const state = Object.fromEntries(
        names.map(name => [name, { goodAt: 0, badAt: 0, rightSince: 0, why: 'not seen yet' }])
    );
    return {
        note(name, good, why = '') {
            const check = state[name];
            const at = now();
            if (good) {
                if (!check.rightSince) check.rightSince = at;
                check.goodAt = at;
                check.why = '';
            } else {
                check.badAt = at;
                check.rightSince = 0;
                check.why = why;
            }
        },
        /** What does not work now: ['poster: status 302'] */
        wrong: () =>
            names
                .filter(name => !state[name].rightSince)
                .map(name => `${name}: ${state[name].why}`),
        works: name => state[name].rightSince > 0,
        /**
         * When everything was right again after a moment: the moment itself when nothing was wrong.
         * null while something is wrong, or was not seen working since that moment.
         */
        rightAgainAfter(moment) {
            const all = Object.values(state);
            if (!all.every(check => check.rightSince && check.goodAt > moment)) return null;
            return Math.max(moment, ...all.map(check => check.rightSince));
        },
        /** What we still wait for */
        waitingFor: moment =>
            names.filter(name => !state[name].rightSince || state[name].goodAt <= moment),
    };
}

module.exports = { createChecks };
