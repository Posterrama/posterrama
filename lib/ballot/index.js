/**
 * One vote among guests: which film do we watch? Opened from the app on the phone, that may close
 * while people vote. The outcome is for that phone and for the page of the guests.
 *
 * Kept in memory: a vote lasts an evening.
 */

const { randomInt } = require('crypto');

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const CODE_LENGTH = 8;
const LEAST_FILMS = 2;
const MOST_FILMS = 8;
const MOST_VOTERS = 60;
const LONGEST_NAME = 18;
const LASTS = 12 * 60 * 60 * 1000;
// Eight of them, as text, fit in the 10 MB that a request may be
const BIGGEST_PICTURE = 900 * 1024;

class BallotError extends Error {}

const clean = (text, most) =>
    typeof text === 'string'
        ? [...text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()].slice(0, most).join('')
        : '';

/** Only a real JPEG, because every guest gets it */
function pictureOf(text) {
    if (!text) return null;
    if (typeof text !== 'string' || text.length > (BIGGEST_PICTURE * 4) / 3 + 4)
        throw new BallotError('A picture is too large');
    const data = Buffer.from(text, 'base64');
    if (data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff)
        throw new BallotError('A picture is not a JPEG');
    return data;
}

/**
 * @param {{clock?: () => number}} [options]
 */
function createBallot({ clock = Date.now } = {}) {
    let vote = null;

    const current = () => {
        if (vote && clock() - vote.openedAt > LASTS) vote = null;
        return vote;
    };
    const must = () => {
        if (!current()) throw new BallotError('There is no vote');
        return vote;
    };
    const countsOf = () =>
        vote.films.map((_, i) => [...vote.voters.values()].filter(v => v.picks.includes(i)).length);

    /** For the phone that opened it */
    const status = () =>
        current() && {
            code: vote.code,
            path: `/ballot/${vote.code}`,
            openedAt: vote.openedAt,
            films: vote.films.map(({ title, about, key }) => ({ title, about, key })),
            voters: [...vote.voters].map(([id, one]) => ({ id, ...one })),
            winner: vote.winner,
            isKnown: vote.isKnown,
        };

    return {
        status,
        open(films) {
            if (!Array.isArray(films) || films.length < LEAST_FILMS || films.length > MOST_FILMS)
                throw new BallotError(`Choose ${LEAST_FILMS} to ${MOST_FILMS} films`);
            const next = films.map(one => {
                const title = clean(one?.title, 200);
                if (!title) throw new BallotError('A film has no title');
                return {
                    title,
                    about: clean(one.about, 120),
                    key: clean(one.key, 200),
                    picture: pictureOf(one.picture),
                };
            });
            const code = Array.from(
                { length: CODE_LENGTH },
                () => LETTERS[randomInt(LETTERS.length)]
            ).join('');
            vote = {
                code,
                films: next,
                voters: new Map(),
                winner: null,
                isKnown: false,
                openedAt: clock(),
            };
            return status();
        },
        /** The films with the most votes; luck decides between equals */
        choose() {
            must();
            if (!vote.voters.size) throw new BallotError('Nobody has voted yet');
            if (vote.winner === null) {
                const counts = countsOf();
                const best = counts.flatMap((n, i) => (n === Math.max(...counts) ? [i] : []));
                vote.winner = best[randomInt(best.length)];
            }
            return status();
        },
        /** The guests hear it when the host has seen it, and not before */
        reveal() {
            if (must().winner === null) throw new BallotError('There is no winner yet');
            vote.isKnown = true;
            return status();
        },
        close() {
            vote = null;
        },
        /** For who has the code; null when it is another one or over */
        guest: code => (current()?.code === code ? vote : null),
        /**
         * @param {string} code
         * @param {{id?: any, name?: any, picks?: any}} choice
         * @returns {boolean} Whether it counts
         */
        cast(code, { id, name, picks }) {
            if (current()?.code !== code || vote.winner !== null) return false;
            if (typeof id !== 'string' || !/^[\w-]{8,48}$/.test(id) || !Array.isArray(picks))
                return false;
            if (!vote.voters.has(id) && vote.voters.size >= MOST_VOTERS) return false;
            const chosen = vote.films.flatMap((_, i) => (picks.includes(i) ? [i] : []));
            if (!chosen.length) return false;
            vote.voters.set(id, { name: clean(name, LONGEST_NAME), picks: chosen });
            return true;
        },
    };
}

module.exports = { createBallot, BallotError };
