/**
 * The look of one screen, chosen on that screen: only what is offered, only for that screen, and
 * everything in the menu is something the server takes.
 */
const ownLook = require('../../lib/own-look');
const { createDeviceRouteTestContext } = require('../test-utils/route-test-helpers');
const { allLookFields, keptFor, LOOKS, TEXTS } = require('../../public/admin-ui/look-settings.js');

describe('what can be chosen on a screen', () => {
    test.each([
        ['wallartMode.density', 'high'],
        ['wallartMode.refreshRate', 7],
        ['wallartMode.parallaxDepth.speed', 0.5],
        ['cinema.poster.frameColor', '#d4af37'],
        ['cinema.header.text', 'Coming Soon'],
        ['cinema.nowPlaying.intermission', true],
        ['transitionEffect', 'travel'],
        ['guessTheFilm', 'always'],
        ['displayRotation', 90],
        ['clockTimezone', 'Europe/Amsterdam'],
        ['clockTimezone', 'auto'],
        ['displaySchedule.on', '07:45'],
        ['displaySchedule.days', {}],
        ['cinema.header.contextHeaders.default', 'Home Cinema'],
        ['cinema.poster.cinematicTransitions.enabledTransitions', ['dissolve', 'lamp']],
        ['cinema.nowPlaying.enabled', false],
        ['cinema.nowPlaying.takeTurns', false],
    ])('%s: %s', (key, value) => {
        expect(ownLook.isAllowed(key, value)).toBe(true);
        expect(ownLook.KEYS).toContain(key);
    });

    test.each([
        ['a value that is not there', 'wallartMode.density', 'enormous'],
        ['a number out of reach', 'wallartMode.refreshRate', 11],
        ['a number as text', 'wallartMode.refreshRate', '7'],
        ['not a number', 'wallartMode.refreshRate', NaN],
        ['half a step', 'wallartMode.refreshRate', 1.5],
        ['a colour with more in it', 'cinema.poster.frameColor', '#d4af37;background:url(x)'],
        ['a text of its own', 'cinema.header.text', 'Hacked by a guest'],
        ['an address for the QR code', 'cinema.promotional.qrCode.url', 'https://example.com'],
        ['who is watching', 'cinema.nowPlaying.filterUser', 'someone'],
        ['what is playing', 'cinema.nowPlaying.enabled', true],
        ['a time that does not exist', 'displaySchedule.off', '24:10'],
        ['another day', 'displaySchedule.days', { mon: { allDayOff: true } }],
        ['a place that does not exist', 'clockTimezone', 'Mars/Olympus'],
        ['no effect at all', 'cinema.poster.cinematicTransitions.enabledTransitions', []],
        [
            'an effect twice',
            'cinema.poster.cinematicTransitions.enabledTransitions',
            ['fade', 'fade'],
        ],
        ['a strange effect', 'cinema.poster.cinematicTransitions.enabledTransitions', ['boom']],
        ['the mode', 'wallartMode.enabled', true],
        ['a group', 'wallartMode.parallaxDepth', { speed: 1 }],
        ['another setting of the server', 'serverPort', 80],
        ['the media servers', 'mediaServers', []],
        ['a filter for every screen', 'rottenTomatoesMinimumScore', 50],
        ['something that does not exist', 'cinema.nothing', true],
        ['the prototype', '__proto__.polluted', true],
        ['the prototype further on', 'cinema.__proto__.polluted', true],
        ['the constructor', 'cinema.constructor.prototype', true],
    ])('not %s', (_what, key, value) => {
        expect(ownLook.isAllowed(key, value)).toBe(false);
        expect(ownLook.problemIn({ set: { [key]: value } })).not.toBeNull();
    });

    test('every look of the menu can be stored completely', () => {
        const owner = { cinema: { nowPlaying: { enabled: true } } };
        const wrong = Object.values(LOOKS)
            .flat()
            .flatMap(({ set }) => Object.entries(set))
            .filter(([key, value]) => !ownLook.isAllowed(key, value, owner));
        expect(wrong).toEqual([]);
    });

    test('what is playing can only be turned on where the owner has it on', () => {
        const [key, choice] = [
            'cinema.nowPlaying.enabled',
            { set: { 'cinema.nowPlaying.enabled': true } },
        ];
        const on = { cinema: { nowPlaying: { enabled: true } } };
        expect([ownLook.problemIn(choice, on), ownLook.keysFor(on).includes(key)]).toEqual([
            null,
            true,
        ]);
        expect([ownLook.problemIn(choice, {}), ownLook.keysFor({}).includes(key)]).toEqual([
            key,
            false,
        ]);
    });

    // A new setting of Look is on the screens by itself, or it says here why it is not
    test('every setting of Look can be chosen on a screen, except these', () => {
        const kinds = ['switch', 'choice', 'select', 'range', 'color', 'text-choice', 'multi'];
        const missing = allLookFields()
            .map(({ field }) => field)
            .filter(one => !kinds.includes(one.type) || !ownLook.KEYS.includes(one.key))
            .map(one => one.key)
            // Who is watching what is not for whoever holds the remote
            .filter(key => !key.startsWith('cinema.nowPlaying.'));
        expect([...new Set(missing)].sort()).toEqual([
            // Free text could put anything on a screen in public
            'cinema.door.name',
            'cinema.door.open',
            'cinema.door.quiet',
            'cinema.door.seats',
            'cinema.header.contextHeaders.priorityOrder',
            'cinema.promotional.qrCode.url',
        ]);
    });

    test('and every option of every setting in it', () => {
        const wrong = allLookFields()
            .map(one => one.field)
            .filter(field => ownLook.KEYS.includes(field.key) && field.type !== 'text-choice')
            .flatMap(field => {
                const options = (field.options || []).flatMap(one =>
                    Array.isArray(one) ? [one[0]] : one.options.map(([id]) => id)
                );
                const ends = field.type === 'range' ? [field.min, field.max] : [];
                return [...options, ...ends]
                    .map(value => (field.type === 'multi' ? [value] : value))
                    .flatMap(value => Object.entries(keptFor(field, value)))
                    .filter(([key, value]) => !ownLook.isAllowed(key, value))
                    .map(([key, value]) => `${key}: ${value}`);
            });
        expect(wrong).toEqual([]);
        expect(ownLook.TEXTS).toEqual(TEXTS);
    });
});

describe('what is stored', () => {
    test('a choice stays beside what the screen had', () => {
        const stored = { times: { enabled: true }, wallartMode: { density: 'low', enabled: true } };
        const before = structuredClone(stored);
        expect(
            ownLook.changed(stored, {
                set: { 'wallartMode.density': 'high', 'cinema.poster.style': 'framed' },
            })
        ).toEqual({
            times: { enabled: true },
            wallartMode: { density: 'high', enabled: true },
            cinema: { poster: { style: 'framed' } },
        });
        expect(stored).toEqual(before);
    });

    test('another mode', () => {
        expect(ownLook.changed(undefined, { mode: 'wallart' })).toEqual({
            mode: 'wallart',
            cinemaMode: false,
            wallartMode: { enabled: true },
        });
    });

    test('like the others again: how it hangs and what the owner chose elsewhere stays', () => {
        const stored = {
            mode: 'cinema',
            cinemaMode: true,
            displayRotation: 90,
            displaySchedule: { enabled: true },
            transitionEffect: 'fade',
            wallartMode: { enabled: false, density: 'low' },
            cinema: { poster: { style: 'framed' }, nowPlaying: { filterUser: 'someone' } },
        };
        expect(ownLook.isOwn(stored)).toBe(true);
        const next = ownLook.changed(stored, { reset: true });
        expect(next).toEqual({
            displayRotation: 90,
            displaySchedule: { enabled: true },
            cinema: { nowPlaying: { filterUser: 'someone' } },
        });
        expect(ownLook.isOwn(next)).toBe(false);
        expect(ownLook.isOwn({})).toBe(false);
    });
});

describe('the address for it', () => {
    let context, me;
    const send = (choice, who = me) =>
        context
            .request()
            .post('/api/devices/own-look')
            .send({ ...who, ...choice });
    const begin = async config => {
        context = createDeviceRouteTestContext({ authenticated: false, config });
        const { body } = await context.helpers.registerDevice({ name: 'Hall' });
        me = { deviceId: body.deviceId, deviceSecret: body.secret };
    };
    const stored = async (id = me.deviceId) =>
        (await context.mocks.deviceStore.getById(id)).settingsOverride;

    test('a screen chooses for itself, and for no other', async () => {
        await begin({ mediaServers: [{ type: 'romm', enabled: true, url: 'http://games' }] });
        const other = (await context.helpers.registerDevice({ installId: 'b', hardwareId: 'b' }))
            .body;
        const first = await send().expect(200);
        expect(first.body).toMatchObject({ name: 'Hall', own: false, has: { romm: true } });
        expect(first.body.keys).toContain('wallartMode.density');

        const { body } = await send({ set: { 'wallartMode.density': 'high' }, mode: 'wallart' });
        expect(body.own).toBe(true);
        expect(await stored()).toMatchObject({ mode: 'wallart', wallartMode: { density: 'high' } });
        expect((await stored(other.deviceId))?.mode).toBeUndefined();
        await send(
            { set: { 'wallartMode.density': 'low' } },
            { deviceId: other.deviceId, deviceSecret: me.deviceSecret }
        ).expect(401);
    });

    test('one thing that is not possible, and nothing of it is stored', async () => {
        await begin({});
        const { body } = await send({
            set: { 'wallartMode.density': 'high', 'cinema.nowPlaying.filterUser': 'x' },
        }).expect(400);
        expect(body).toEqual({ error: 'not_possible', field: 'cinema.nowPlaying.filterUser' });
        expect((await stored())?.wallartMode).toBeUndefined();
        await send({ mode: 'admin' }).expect(400);
        await send({ set: ['a'] }).expect(400);
    });

    test('not for who is no screen, nor when the owner turned it off', async () => {
        await begin({ screenMenu: { enabled: false } });
        await send({}, {}).expect(401);
        await send({}, { deviceId: me.deviceId, deviceSecret: 'guess' }).expect(401);
        await send({}, { deviceId: { a: 1 }, deviceSecret: ['b'] }).expect(401);
        await send({ mode: 'cinema' }).expect(403);
        expect((await stored())?.mode).toBeUndefined();
    });
});
