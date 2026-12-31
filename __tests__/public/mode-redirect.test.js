/** Going to the page of the mode that is set, when another one was opened */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');
const { checkModeRedirect, getActiveMode } = require('../../public/mode-redirect.js');

const NAMES = ['window', 'document', 'localStorage'];
const before = {};
let went;

const visit = async url => {
    const { window } = new JSDOM('<!DOCTYPE html><body></body>', { url });
    went = [];
    global.document = window.document;
    global.localStorage = window.localStorage;
    // The address of jsdom cannot be watched, so the page gets one of its own
    global.window = {
        location: {
            href: url,
            search: new URL(url).search,
            pathname: new URL(url).pathname,
            origin: new URL(url).origin,
            replace: to => went.push(to),
        },
    };
    global.window.self = global.window.top = global.window;
    global.fetch = async () => ({ ok: true, json: async () => ({ cinemaMode: true }) });
    await checkModeRedirect('screensaver');
};

beforeEach(() => {
    for (const name of [...NAMES, 'fetch']) before[name] = global[name];
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
    for (const [name, value] of Object.entries(before)) global[name] = value;
    jest.restoreAllMocks();
});

test('a link with a pairing code keeps the code on the way to another mode', async () => {
    await visit('http://tv.test/screensaver?pair=123456&pairToken=abc&other=1');
    expect(went).toEqual(['http://tv.test/cinema?pair=123456&pairToken=abc']);
});

test('without a code the address stays plain', async () => {
    await visit('http://tv.test/screensaver');
    expect(went).toEqual(['http://tv.test/cinema']);
});

test('this check and the page itself choose the same mode, or a screen goes back and forth', () => {
    const context = { window: { location: { pathname: '/', origin: 'http://tv.test' } }, URL };
    vm.runInNewContext(
        fs.readFileSync(path.join(__dirname, '../../public/core.js'), 'utf8'),
        context
    );
    for (const mode of [undefined, 'cinema', 'Wallart', 'screensaver', 'something', 3])
        for (const cinemaMode of [undefined, false, true])
            for (const enabled of [undefined, false, true]) {
                const config = { mode, cinemaMode, wallartMode: { enabled } };
                expect([config, getActiveMode(config)]).toEqual([
                    config,
                    context.window.PosterramaCore.getActiveMode(config),
                ]);
            }
    expect(getActiveMode({ mode: 'screensaver', wallartMode: { enabled: true } })).toBe(
        'screensaver'
    );
});
