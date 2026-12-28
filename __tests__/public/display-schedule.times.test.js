/**
 * When a screen is on according to its on and off times
 */
const { scheduleAt, nextOn, clockText } = require('../../public/display-schedule');

const ZONE = 'Europe/Amsterdam';
const daily = { enabled: true, on: '08:00', off: '23:00' };

// 'on until 2026-12-28T23:00', by the clock of the zone. The moment is given in UTC.
function at(schedule, moment, zone = ZONE) {
    const { on, next } = scheduleAt(schedule, zone, Date.parse(moment));
    return `${on ? 'on' : 'off'} until ${next === null ? 'ever' : clockText(next, zone)}`;
}

test('without a schedule, or with one that is off, the screen is always on', () => {
    expect(at(undefined, '2026-12-28T03:00Z')).toBe('on until ever');
    expect(at(null, '2026-12-28T03:00Z')).toBe('on until ever');
    expect(at({ ...daily, enabled: false }, '2026-12-28T03:00Z')).toBe('on until ever');
});

test.each([
    ['2026-12-28T06:59:59Z', 'off until 2026-12-28T08:00'],
    ['2026-12-28T07:00:00Z', 'on until 2026-12-28T23:00'],
    ['2026-12-28T21:59:59Z', 'on until 2026-12-28T23:00'],
    ['2026-12-28T22:00:00Z', 'off until 2026-12-29T08:00'],
    ['2026-12-31T23:30:00Z', 'off until 2027-01-01T08:00'],
])('every day the same times: %s', (moment, expected) => {
    expect(at(daily, moment)).toBe(expected);
});

test.each([
    ['2026-12-28T16:59Z', 'off until 2026-12-28T18:00'],
    ['2026-12-28T17:00Z', 'on until 2026-12-29T01:00'],
    ['2026-12-28T23:30Z', 'on until 2026-12-29T01:00'], // half past midnight
    ['2026-12-29T00:00Z', 'off until 2026-12-29T18:00'],
])('off after midnight: %s', (moment, expected) => {
    expect(at({ enabled: true, on: '18:00', off: '01:00' }, moment)).toBe(expected);
});

test('off at midnight', () => {
    const schedule = { enabled: true, on: '08:00', off: '00:00' };
    expect(at(schedule, '2026-12-28T22:59Z')).toBe('on until 2026-12-29T00:00');
    expect(at(schedule, '2026-12-28T23:00Z')).toBe('off until 2026-12-29T08:00');
});

test('the same time for on and off is on day and night', () => {
    expect(at({ enabled: true, on: '08:00', off: '08:00' }, '2026-12-28T03:00Z')).toBe(
        'on until ever'
    );
    // On one day only: until the times of the next day
    const saturday = { ...daily, days: { sat: { on: '10:00', off: '10:00' } } };
    expect(at(saturday, '2027-01-02T12:00Z')).toBe('on until 2027-01-03T23:00');
});

describe('days with other times', () => {
    // 28 December 2026 is a Monday
    const weekend = {
        ...daily,
        days: {
            fri: { on: '18:00', off: '01:00' },
            sat: { allDayOff: true },
            sun: { on: '10:00' },
        },
    };

    test.each([
        ['2026-12-31T22:30Z', 'off until 2027-01-01T18:00'], // Thursday evening
        ['2027-01-01T23:30Z', 'on until 2027-01-02T01:00'], // the Friday evening goes on
        ['2027-01-02T12:00Z', 'off until 2027-01-03T10:00'], // nothing on Saturday
        ['2027-01-03T12:00Z', 'on until 2027-01-03T23:00'], // the general time to go off
    ])('%s', (moment, expected) => {
        expect(at(weekend, moment)).toBe(expected);
    });

    test('on for one day a week', () => {
        const off = { allDayOff: true };
        const days = { mon: off, tue: off, wed: off, thu: off, fri: off, sat: off };
        expect(at({ ...daily, days }, '2026-12-27T22:30Z')).toBe('off until 2027-01-03T08:00');
        expect(at({ ...daily, days: { ...days, sun: off } }, '2026-12-27T22:30Z')).toBe(
            'off until ever'
        );
    });

    test('an evening that runs into the next morning goes on without a gap', () => {
        const schedule = { ...daily, days: { fri: { on: '18:00', off: '09:00' } } };
        expect(at(schedule, '2027-01-01T20:00Z')).toBe('on until 2027-01-02T23:00');
    });
});

describe('summer and winter time', () => {
    // Amsterdam: 29 March 2026 02:00 becomes 03:00, 25 October 2026 03:00 becomes 02:00
    test('the times stay the same on the clock', () => {
        expect(at(daily, '2026-03-28T22:30Z')).toBe('off until 2026-03-29T08:00');
        expect(scheduleAt(daily, ZONE, Date.parse('2026-03-28T22:30Z')).next).toBe(
            Date.parse('2026-03-29T06:00Z')
        );
        expect(scheduleAt(daily, ZONE, Date.parse('2026-10-24T21:30Z')).next).toBe(
            Date.parse('2026-10-25T07:00Z')
        );
    });

    test('a time that is skipped moves along with the clock', () => {
        const schedule = { enabled: true, on: '18:00', off: '02:30' };
        expect(at(schedule, '2026-03-29T00:59Z')).toBe('on until 2026-03-29T03:30');
        expect(at(schedule, '2026-03-29T01:30Z')).toBe('off until 2026-03-29T18:00');
    });

    test('a time that comes twice counts once', () => {
        const schedule = { enabled: true, on: '18:00', off: '02:30' };
        expect(scheduleAt(schedule, ZONE, Date.parse('2026-10-24T22:00Z')).next).toBe(
            Date.parse('2026-10-25T00:30Z')
        );
        // The second time it is half past two
        expect(at(schedule, '2026-10-25T01:29Z')).toBe('off until 2026-10-25T18:00');
        const morning = { enabled: true, on: '02:30', off: '12:00' };
        expect(at(morning, '2026-10-25T01:10Z')).toBe('on until 2026-10-25T12:00');
    });

    test('every minute around the change gives an answer that agrees with the next change', () => {
        const schedule = { enabled: true, on: '02:15', off: '01:45' };
        for (const start of ['2026-03-28T20:00Z', '2026-10-24T20:00Z']) {
            let before = scheduleAt(schedule, ZONE, Date.parse(start));
            for (let i = 1; i < 12 * 60; i++) {
                const now = Date.parse(start) + i * 60000;
                const plan = scheduleAt(schedule, ZONE, now);
                expect(plan.next).toBeGreaterThan(now);
                expect(plan.on !== before.on).toBe(now === before.next);
                before = plan;
            }
        }
    });
});

test('the time zone decides, and an unknown one is that of the device', () => {
    expect(at(daily, '2026-12-28T13:30Z', 'America/New_York')).toBe('on until 2026-12-28T23:00');
    expect(at(daily, '2026-12-28T12:30Z', 'America/New_York')).toBe('off until 2026-12-28T08:00');
    expect(at(daily, '2026-12-28T04:00Z', 'Asia/Kolkata')).toBe('on until 2026-12-28T23:00');
    const now = Date.parse('2026-12-28T13:30Z');
    expect(scheduleAt(daily, 'Nowhere/Land', now)).toEqual(scheduleAt(daily, 'auto', now));
    const own = new Date(scheduleAt(daily, 'auto', now).next);
    expect([own.getHours() % 15, own.getMinutes()]).toEqual([8, 0]); // 08:00 or 23:00 here
});

test('missing or wrong times fall back to 08:00 and 23:00', () => {
    expect(at({ enabled: true }, '2026-12-28T03:00Z')).toBe('off until 2026-12-28T08:00');
    expect(at({ enabled: true, on: '25:00', off: '' }, '2026-12-28T12:00Z')).toBe(
        'on until 2026-12-28T23:00'
    );
});

test('a screen that is turned off during the day goes on again the next morning', () => {
    const next = nextOn(daily, ZONE, Date.parse('2026-12-28T12:00Z'));
    expect(clockText(next, ZONE)).toBe('2026-12-29T08:00');
    expect(nextOn({ ...daily, off: '08:00' }, ZONE, Date.parse('2026-12-28T12:00Z'))).toBe(null);
});
