/**
 * The verdict of the endurance test: made-up measurements of a day, with and without a leak
 */
const { format, summarize, trend } = require('../../scripts/lib/endurance-report');
const { createChecks } = require('../../test-support/endurance/checks');
const { CRASH, RESTART, planFaults } = require('../../test-support/endurance/plan');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 0, 5, 12);

/** Always the same row of numbers between -1 and 1 */
function createNoise(seed = 7) {
    let state = seed;
    return () => {
        state = (state * 16807) % 2147483647;
        return (state / 2147483647) * 2 - 1;
    };
}

/**
 * A day of samples. `memory` gives the memory in use by hours since the start of the server
 * @param {{hours?: number, restartAt?: number, memory?: (hours: number) => number,
 *   pageMemory?: (hours: number) => number, change?: (sample: any, minute: number) => any}} [options]
 */
function makeDay({
    hours = 24,
    restartAt = 2,
    memory = () => 75,
    pageMemory = () => 4,
    change = sample => sample,
} = {}) {
    const noise = createNoise();
    const rows = [
        {
            type: 'start',
            at: START,
            version: '1.2.3',
            options: { minutes: hours * 60, warmupMinutes: 60, restartMb: 850 },
        },
    ];
    for (let minute = 1; minute <= hours * 60; minute++) {
        const at = START + minute * MINUTE;
        const life = minute < restartAt * 60 ? 1 : 2;
        const alive = minute / 60 - (life === 2 ? restartAt : 0);
        const inUse = memory(alive);
        rows.push(
            change(
                {
                    type: 'sample',
                    at,
                    life,
                    fault: null,
                    server: {
                        clean: { at: at - (at % (10 * MINUTE)), heapMb: inUse + noise() * 1.5 },
                        rssMb: inUse + 100 + noise() * 25,
                        externalMb: 10 + noise() * 3,
                        files: 40 + Math.round(noise() * 8),
                        sockets: 20 + Math.round(noise() * 6),
                        timers: 12 + Math.round(noise() * 2),
                    },
                    requests: { count: 300, median: 3 + noise(), p95: 12 + noise() * 4 },
                    errors: {},
                    wrong: [],
                    pages: [
                        {
                            name: 'wall',
                            loads: 1,
                            heapMb: pageMemory(minute / 60) + noise() * 0.3,
                            nodes: 300 + Math.round(noise() * 20),
                            listeners: 40,
                        },
                    ],
                    folders: { sessions: { files: 3 }, logs: { mb: 4 }, other: { mb: 0.1 } },
                },
                minute
            )
        );
    }
    rows.push({ type: 'stop', at: START + hours * HOUR, reason: 'finished' });
    return rows;
}

const valueOf = (list, name) => list.find(one => one.name === name);

describe('verdict of the endurance test', () => {
    test('a day without anything special is healthy', () => {
        const summary = summarize(makeDay());
        expect(summary.problems).toEqual([]);
        expect(summary.verdict).toBe('healthy');
        expect(summary.life).toMatchObject({ starts: 2 });
        expect(summary.life.hours).toBeCloseTo(22, 1);
    });

    test('catches a leak in the server, also when a restart hid it', () => {
        const summary = summarize(makeDay({ memory: hours => 75 + hours * 0.6 }));
        expect(valueOf(summary.server, 'memory in use')).toMatchObject({ verdict: 'growing' });
        expect(valueOf(summary.server, 'memory in use').perHour).toBeCloseTo(0.6, 1);
        expect(summary.verdict).toBe('not healthy');
        expect(format(summary)).toMatch(/Server: memory in use keeps growing, 14(\.\d)? MB a day/);
    });

    test('catches a leak that grows in steps', () => {
        const steps = hours => 75 + Math.floor(hours / 3) * 2;
        const { server } = summarize(makeDay({ memory: steps }));
        expect(valueOf(server, 'memory in use').verdict).toBe('growing');
    });

    test('catches a leak in a page', () => {
        const { problems } = summarize(makeDay({ pageMemory: hours => 4 + hours * 0.25 }));
        expect(problems).toEqual([
            expect.stringMatching(/^Page wall: memory in use keeps growing/),
        ]);
    });

    test('catches connections that are never closed', () => {
        const change = (sample, minute) => {
            sample.server.sockets += Math.floor(minute / 40);
            return sample;
        };
        const { problems } = summarize(makeDay({ change }));
        expect(problems).toEqual([expect.stringMatching(/^Server: connections keeps growing/)]);
    });

    test('a cache that fills up is no leak, and neither is a peak at the end', () => {
        const fills = summarize(makeDay({ memory: hours => 75 + 30 * (1 - Math.exp(-hours / 2)) }));
        expect(fills.verdict).toBe('healthy');
        const peak = summarize(makeDay({ memory: hours => (hours > 21.5 ? 160 : 75) }));
        expect(peak.verdict).toBe('healthy');
    });

    test('says so when a test was too short to know', () => {
        const summary = summarize(makeDay({ hours: 1, restartAt: 0.5 }));
        expect(summary.verdict).toBe('too short to say');
        expect(valueOf(summary.server, 'memory in use').verdict).toBe('too short');
        expect(trend([], { min: 1 })).toMatchObject({ verdict: 'too short', from: null });
    });

    test('a fault that was not recovered from is a problem', () => {
        const rows = makeDay();
        rows.push(
            { type: 'fault', at: START + HOUR, id: 1, name: 'media server gone' },
            { type: 'fault-result', id: 1, result: 'recovered', recoveryMs: 21000 },
            { type: 'fault', at: START + 2 * HOUR, id: 2, name: 'media server gone' },
            { type: 'fault-result', id: 2, result: 'not recovered', waitingFor: ['wall (poster)'] }
        );
        const summary = summarize(rows);
        expect(summary.problems).toEqual([
            'Not right again after "media server gone": wall (poster)',
        ]);
        expect(format(summary)).toMatch(
            /media server gone +1 of 2 recovered, usually 21 s, longest 21 s, 1 not recovered/
        );
    });

    test('sleep of the computer is told and does not count as running or as a fault', () => {
        const rows = makeDay({
            change: (sample, minute) => {
                if (minute > 600) sample.at += 7 * HOUR;
                if (minute > 600 && minute < 603)
                    Object.assign(sample, { afterSleep: true, wrong: ['wall: heartbeat'] });
                return sample;
            },
        });
        const from = START + 10 * HOUR;
        rows[rows.length - 1].at += 7 * HOUR;
        rows.push(
            { type: 'gap', from, to: from + 7 * HOUR },
            { type: 'fault', at: from - 60000, id: 1, name: 'library changes' },
            { type: 'fault-result', id: 1, result: 'not counted, the computer slept' }
        );
        const summary = summarize(rows);
        expect(summary.verdict).toBe('healthy');
        expect(summary.awakeHours).toBeCloseTo(24, 1);
        expect(format(summary)).toContain('The computer slept 1 times, 7 hours in all');
    });

    test('screens without a poster and failed requests count, but not during a fault', () => {
        const failing = (fault, computerLoad = 0.5) =>
            summarize(
                makeDay({
                    change: (sample, minute) =>
                        minute % 20
                            ? sample
                            : {
                                  ...sample,
                                  fault,
                                  computerLoad,
                                  wrong: ['wall: poster'],
                                  errors: { poster: 9 },
                              },
                })
            );
        expect(failing('media server gone').problems).toEqual([]);
        // Nor when the computer is busy with something else
        expect(failing(null, 15).problems).toEqual([]);
        expect(failing(null, 15).overloaded).toBe(72);
        expect(failing(null).problems).toEqual([
            expect.stringMatching(/requests failed without a fault/),
            expect.stringMatching(/^A screen was not right in 72 of 1440/),
        ]);
    });

    test('a server that stops by itself or becomes slow is a problem', () => {
        const rows = makeDay({
            change: (sample, minute) => {
                if (minute > 1000) sample.requests.median += 60;
                return sample;
            },
        });
        rows.push({ type: 'crash', at: START, why: 'code 1' });
        expect(summarize(rows).problems).toEqual([
            'The server stopped by itself (code 1)',
            expect.stringMatching(/^Answers became slower: from 3/),
        ]);
    });
});

describe('what is right again after a fault', () => {
    let clock;
    let checks;
    beforeEach(() => {
        clock = 100;
        checks = createChecks(['poster', 'heartbeat'], () => clock);
        checks.note('poster', true);
        checks.note('heartbeat', true);
    });

    test('waits for everything to be seen again', () => {
        clock = 210;
        checks.note('poster', true);
        expect(checks.rightAgainAfter(200)).toBeNull();
        expect(checks.waitingFor(200)).toEqual(['heartbeat']);
        clock = 220;
        checks.note('heartbeat', true);
        // Nothing was wrong at any moment
        expect(checks.rightAgainAfter(200)).toBe(200);
    });

    test('counts until the last thing that was wrong works', () => {
        clock = 150;
        checks.note('poster', false, 'status 302');
        expect(checks.wrong()).toEqual(['poster: status 302']);
        clock = 230;
        checks.note('heartbeat', true);
        checks.note('poster', false, 'status 302');
        expect(checks.rightAgainAfter(200)).toBeNull();
        clock = 260;
        checks.note('poster', true);
        clock = 290;
        checks.note('poster', true);
        expect(checks.rightAgainAfter(200)).toBe(260);
    });
});

describe('plan of the faults', () => {
    test('a day has one long stretch without a restart, with every fault in it', () => {
        const plan = planFaults(24 * 60);
        const restarts = plan.filter(one => [RESTART, CRASH].includes(one.name));
        const between = restarts.slice(1).map((one, i) => one.at - restarts[i].at);
        expect(Math.max(...between)).toBeGreaterThan(20 * 60);
        expect(new Set(plan.map(one => one.name)).size).toBe(8);
        // Never two at the same time, and all of them over before the end
        plan.forEach((one, i) => {
            expect(one.at + one.minutes).toBeLessThan((plan[i + 1]?.at ?? 24 * 60) - 5);
        });
    });

    test.each([1, 10, 60, 300])('a test of %i minutes has room for its faults', minutes => {
        const plan = planFaults(minutes);
        expect(plan.length).toBeGreaterThanOrEqual(3);
        expect(plan.at(-1).at + plan.at(-1).minutes).toBeLessThan(minutes);
    });
});
