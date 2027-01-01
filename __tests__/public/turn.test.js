/**
 * Turning the whole picture (displayRotation), in a simulated browser: the page around the picture,
 * the picture itself, and following the settings. How it looks can only be seen in a real browser.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const pageWithout = require('../../test-support/pageWithout');
const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const URL_OF = '/cinema?a=1';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const ALWAYS_OFF = Object.fromEntries(DAYS.map(day => [day, { allDayOff: true }]));

let left; // How often a page started again; jsdom cannot, and says so
function open({ remembered, own, url = URL_OF, storage = true } = {}) {
    left = 0;
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', () => left++);
    const { window } = new JSDOM(
        `<!DOCTYPE html><html><head><meta charset="UTF-8"><script>${read('turn.js')}</script>` +
            '<script>window.ran = true</script></head><body><p>picture</p></body></html>',
        {
            runScripts: 'dangerously',
            url: `https://example.test${url}`,
            virtualConsole,
            beforeParse(win) {
                win.Date.now = () => Date.now();
                if (remembered) win.localStorage.setItem('posterrama-turn', remembered);
                if (own) win.localStorage.setItem('posterrama-turn-own', JSON.stringify(own));
                if (!storage)
                    Object.defineProperty(win, 'localStorage', {
                        get() {
                            throw new Error('SecurityError');
                        },
                    });
            },
        }
    );
    return window;
}
/** The page inside the turned frame */
function openInside(turn) {
    const { window } = open();
    window.__posterramaShell = { turn };
    const frame = window.document.createElement('iframe');
    window.document.body.append(frame);
    const inside = frame.contentWindow;
    Object.defineProperty(inside.screen, 'orientation', {
        configurable: true,
        value: { type: 'landscape-primary' },
    });
    inside.Date.now = () => Date.now();
    inside.eval(read('turn.js'));
    return { window, inside };
}

test.each(['cinema.html', 'wallart.html', 'screensaver.html', 'no-media.html'])(
    '%s turns before any other script starts',
    page => {
        const { document } = new JSDOM(read(page)).window;
        expect(document.querySelector('script').getAttribute('src')).toMatch(/^\/turn\.js/);
        expect(document.querySelector('script').defer).toBe(false);
    }
);

test.each([undefined, '0', '45', 'nonsense'])('with %s remembered nothing changes', remembered => {
    const window = open({ remembered });
    expect(window.ran).toBe(true);
    expect(window.document.querySelector('iframe')).toBeNull();
    expect(window.document.body.innerHTML).toBe('<p>picture</p>');
});

test.each([
    ['90', 'width:100vh;height:100vw'],
    ['180', 'width:100vw;height:100vh'],
    ['270', 'width:100vh;height:100vw'],
])('turned %s, the page is shown in one frame of that size', (remembered, size) => {
    const window = open({ remembered });
    // Real browsers read everything after this as text; jsdom does not
    expect(window.document.querySelectorAll('plaintext')).toHaveLength(1);
    const frames = window.document.querySelectorAll('iframe');
    expect(frames).toHaveLength(1);
    expect(frames[0].getAttribute('src')).toBe(`${URL_OF}&turned=${remembered}`);
    const style = window.document.querySelector('style').textContent;
    expect(style).toContain(size);
    expect(style).toContain(`rotate(${remembered}deg)`);
});

test('a frame that the browser gives back empty is filled again', () => {
    jest.useFakeTimers();
    const window = open({ remembered: '90' });
    const replace = jest.fn();
    let href = 'about:blank';
    const inside = {
        location: {
            replace,
            get href() {
                return href;
            },
        },
    };
    Object.defineProperty(window.document.querySelector('iframe'), 'contentWindow', {
        value: inside,
    });
    window.setInterval = setInterval;
    window.eval(read('turn.js'));
    const frames = window.document.querySelectorAll('iframe');
    Object.defineProperty(frames[frames.length - 1], 'contentWindow', { value: inside });
    jest.advanceTimersByTime(5000);
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('turned=90'));
    replace.mockClear();
    href = 'https://example.test/cinema?turned=90';
    jest.advanceTimersByTime(15000);
    expect(replace).not.toHaveBeenCalled();
    jest.useRealTimers();
    window.close();
});

test('a preview is never turned: the admin shows it the way the screen hangs', () => {
    const window = open({ remembered: '90', url: '/cinema?preview=1' });
    expect(window.ran).toBe(true);
    expect(window.PosterramaTurn.follow({ displayRotation: 180 })).toBe(false);
});

describe('following the settings', () => {
    const memory = window => window.localStorage.getItem('posterrama-turn');

    test('another turn is remembered and starts the page again', () => {
        const window = open();
        expect(window.PosterramaTurn.follow({ displayRotation: 0 })).toBe(false);
        expect(window.PosterramaTurn.follow({})).toBe(false);
        expect(window.PosterramaTurn.follow(null)).toBe(false);
        expect(left).toBe(0);
        expect(window.PosterramaTurn.follow({ displayRotation: 90 })).toBe(true);
        expect(memory(window)).toBe('90');
        expect(left).toBe(1);
    });

    test('from inside the frame the page around it starts again', () => {
        const { window, inside } = openInside(90);
        expect(inside.PosterramaTurn).toMatchObject({ now: 90, inside: true });
        expect(inside.PosterramaTurn.follow({ displayRotation: 90 })).toBe(false);
        expect(inside.PosterramaTurn.follow({})).toBe(true);
        expect(memory(window)).toBe('0');
        expect(left).toBe(1);
    });

    test('a browser that remembers nothing does not keep starting again', () => {
        const window = open({ storage: false });
        expect(window.ran).toBe(true);
        expect(window.PosterramaTurn.follow({ displayRotation: 90 })).toBe(false);
        expect(left).toBe(0);
    });
});

describe('chosen on the screen itself', () => {
    const START = 1_800_000_000_000;
    const own = window => JSON.parse(window.localStorage.getItem('posterrama-turn-own'));
    /** The next page of the same browser */
    const next = ({ localStorage }, now) => {
        const kept = { ...localStorage };
        const { window } = openInside(now);
        for (const [key, value] of Object.entries(kept)) window.localStorage.setItem(key, value);
        const frame = window.document.querySelector('iframe:last-of-type').contentWindow;
        return { window, inside: frame };
    };
    beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(START));
    afterEach(() => jest.restoreAllMocks());

    test('it turns at once, whatever the server says, and stays after a yes', () => {
        const window = open();
        expect(window.PosterramaTurn.tryOut(45)).toBe(false);
        expect(window.PosterramaTurn.tryOut(90)).toBe(true);
        expect(left).toBe(1);
        const { inside } = next(window, 90);
        const turn = inside.PosterramaTurn;
        expect(turn.chosen()).toMatchObject({ turn: 90, until: START + 60000 });
        expect(turn.follow({ displayRotation: 0 })).toBe(false);
        expect(turn.ask(15000)).toBe(START + 15000);
        turn.confirm();
        expect(own(inside)).toEqual({ turn: 90 });
        expect(turn.follow({ displayRotation: 0 })).toBe(false);
        // Now the server has it, which also had an older answer on its way
        turn.handOver();
        expect(own(inside)).toBeNull();
        expect(turn.follow({ displayRotation: 0 })).toBe(false);
        Date.now.mockReturnValue(START + 10000);
        expect(turn.follow({ displayRotation: 0 })).toBe(true);
    });

    test('a no turns it back to how it was, also when that was chosen here', () => {
        const window = open();
        window.PosterramaTurn.tryOut(270);
        const turned = next(window, 270).inside;
        turned.PosterramaTurn.undo();
        expect(turned.localStorage.getItem('posterrama-turn')).toBe('0');
        expect(own(turned)).toBeNull();
        expect(left).toBe(1);

        const { inside } = openInside(90);
        inside.PosterramaTurn.confirm();
        inside.PosterramaTurn.tryOut(270);
        const again = next(inside, 270).inside;
        again.PosterramaTurn.undo();
        expect(own(again)).toEqual({ turn: 90 });
        expect(again.localStorage.getItem('posterrama-turn')).toBe('90');
    });

    test.each([
        ['nobody answered', START + 60001],
        ['the clock of the TV was set back', START - 86400000],
    ])('%s while the TV was off: it starts as it was', (_, now) => {
        Date.now.mockReturnValue(now);
        const trial = { turn: 90, until: START + 60000, before: 0, kept: false };
        const window = open({ remembered: '90', own: trial });
        expect(window.ran).toBe(true);
        expect(window.document.querySelector('iframe')).toBeNull();
        expect(own(window)).toBeNull();
    });

    test('without an answer the page around the picture turns it back, whatever is in it', () => {
        jest.spyOn(Date, 'now').mockRestore();
        const trial = { turn: 90, until: Date.now() + 100, before: 0, kept: false };
        const window = open({ remembered: '90', own: trial });
        expect(window.document.querySelector('iframe')).not.toBeNull();
        return new Promise(resolve => setTimeout(resolve, 700)).then(() => {
            expect(window.localStorage.getItem('posterrama-turn')).toBe('0');
            expect(left).toBe(1);
            window.close();
        });
    });

    test('a browser that remembers nothing, and a preview, do not turn', () => {
        expect(open({ storage: false }).PosterramaTurn.tryOut(90)).toBe(false);
        expect(open({ url: '/cinema?preview=1' }).PosterramaTurn.tryOut(90)).toBe(false);
        expect(left).toBe(0);
    });

    test('the server hears it as soon as it knows this screen, and not before', async () => {
        const { inside } = openInside(90);
        inside.PosterramaTurn.confirm();
        let status = 500;
        inside.fetch = jest.fn(async url =>
            url.includes('own-look')
                ? { ok: status === 200, status }
                : { ok: true, json: async () => ({ displayRotation: 0 }) }
        );
        const asked = () => inside.fetch.mock.calls.filter(([url]) => url.includes('own-look'));
        inside.eval(read('core.js'));
        const core = inside.PosterramaCore;
        await core.fetchConfig();
        expect(asked()).toHaveLength(0);

        inside.PosterramaDevice = { getState: () => ({ deviceId: 'me', deviceSecret: 'secret' }) };
        await core.handOverTurn();
        expect(own(inside)).toEqual({ turn: 90 });
        status = 200;
        await core.handOverTurn();
        expect(JSON.parse(asked()[1][1].body)).toEqual({
            deviceId: 'me',
            deviceSecret: 'secret',
            set: { displayRotation: 90 },
        });
        expect(own(inside)).toBeNull();
        await core.handOverTurn();
        expect(asked()).toHaveLength(2);
    });
});

describe('inside the frame', () => {
    test.each([
        [90, 'portrait-primary'],
        [180, 'landscape-primary'],
        [270, 'portrait-primary'],
    ])('turned %i a lying screen says %s', (turn, type) => {
        expect(openInside(turn).inside.screen.orientation.type).toBe(type);
    });

    test('it is a display, no preview', () => {
        const { inside } = openInside(90);
        inside.eval(read('core.js'));
        expect(inside.PosterramaCore.isPreviewMode()).toBe(false);
        // So it follows its on and off times
        inside.localStorage.setItem(
            'posterrama.displaySchedule',
            JSON.stringify({ schedule: { enabled: true, days: ALWAYS_OFF }, zone: 'UTC' })
        );
        inside.eval(read('display-schedule.js'));
        expect(inside.__posterramaPoweredOff).toBe(true);
        // Any other frame still is one
        const other = open();
        const frame = other.document.createElement('iframe');
        other.document.body.append(frame);
        frame.contentWindow.eval(read('turn.js') + read('core.js'));
        expect(frame.contentWindow.PosterramaCore.isPreviewMode()).toBe(true);
    });
});

test('the page without posters follows the settings of its own screen', async () => {
    const { window } = new JSDOM(pageWithout(read('no-media.html'), 'script[src]'), {
        runScripts: 'outside-only',
        url: 'https://example.test/no-media.html',
        virtualConsole: new VirtualConsole(),
    });
    window.localStorage.setItem('posterrama.device.id', 'hall');
    window.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ displayRotation: 90 }) }));
    window.eval(read('turn.js'));
    window.eval(read('no-media.js'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(window.fetch.mock.calls).toHaveLength(1);
    expect(window.fetch.mock.calls[0][1].headers['X-Device-Id']).toBe('hall');
    expect(window.localStorage.getItem('posterrama-turn')).toBe('90');
    window.close();
});

test('settings for all screens only turn this one when its own answer says so', async () => {
    const window = open();
    window.localStorage.setItem('posterrama.device.id', 'hall');
    let own = 0;
    window.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ displayRotation: own }),
    }));
    window.eval(read('core.js'));
    const settle = () => new Promise(resolve => setTimeout(resolve, 20));

    window.applySettings({ displayRotation: 90 });
    await settle();
    expect(window.fetch.mock.calls[0][1].headers['X-Device-Id']).toBe('hall');
    expect(left).toBe(0);

    own = 90;
    window.applySettings({ displayRotation: 90 });
    await settle();
    expect(left).toBe(1);
    expect(window.localStorage.getItem('posterrama-turn')).toBe('90');
});
