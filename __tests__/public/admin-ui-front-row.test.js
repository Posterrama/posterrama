/**
 * System, Front Row: filling in the licence, and what the page says when something is not right.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

const ADDRESS = '/api/admin/front-row';
let leave;
const open = async (now, answers = {}, page = 'front-row') => {
    const load = openAdmin();
    serve({
        ...answers,
        '/api/admin/config': { body: { config: {}, env: {}, frontRow: now.available } },
        [ADDRESS]: { body: now },
        '/api/': { body: {} },
    });
    const app = { go() {}, title() {}, badge() {} };
    const view = await load('system').show(document.getElementById('main'), app, [page]);
    leave = view?.leave;
    await flush(50);
};
const text = () => document.querySelector('.side-content').textContent;
const press = async label => {
    [...document.querySelectorAll('button')].find(one => one.textContent.trim() === label).click();
    await flush(50);
};

beforeEach(() => jest.resetModules());
afterEach(() => {
    leave?.();
    closeAdmin();
});

test('is not there as long as it is not for sale', async () => {
    await open({ available: false }, {}, 'help');
    expect(document.querySelector('nav').textContent).not.toContain('Front Row');
});

test('sends the licence with the three details, and then asks for the file', async () => {
    const sent = [];
    await open(
        { available: true, state: 'none' },
        {
            [`${ADDRESS}/licence`]: body => {
                sent.push(body);
                return {
                    available: true,
                    state: 'no-file',
                    licence: { id: 'PR-2026-000042', name: 'Robin Vale', updatesUntil: null },
                };
            },
        }
    );
    document.querySelector('textarea').value = 'the licence';
    const inputs = [...document.querySelectorAll('.side-content input.input')];
    ['Robin Vale', 'robin@example.com', 'PR-1042'].forEach((value, i) => (inputs[i].value = value));
    await press('Turn on Front Row');
    expect(sent).toEqual([
        {
            licence: 'the licence',
            name: 'Robin Vale',
            mail: 'robin@example.com',
            order: 'PR-1042',
        },
    ]);
    expect(text()).toContain('Now choose the file of Front Row');
    expect(text()).toContain('all new versions');
});

test('says what is wrong next to the button, and keeps what was typed', async () => {
    await open(
        { available: true, state: 'none' },
        {
            [`${ADDRESS}/licence`]: {
                status: 400,
                body: { error: 'These details do not belong to this licence', field: 'owner' },
            },
        }
    );
    document.querySelector('textarea').value = 'the licence';
    await press('Turn on Front Row');
    expect(document.querySelector('.error').textContent).toBe(
        'These details do not belong to this licence'
    );
    expect(document.querySelector('textarea').value).toBe('the licence');
});

test('when the extras stopped, it says that the screens go on', async () => {
    await open({
        available: true,
        state: 'off',
        problem: 'Front Row stopped after an error',
        licence: { id: 'PR-2026-000042', name: 'Robin Vale', updatesUntil: '2027-12-29' },
    });
    expect(text()).toContain('Your screens show what they always show');
    expect(text()).toContain('new versions until 29 December 2027');
});

test('the extras come by themselves: it waits for them, and says when they did not come', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    const step = async ms => {
        await jest.advanceTimersByTimeAsync(ms);
    };
    const licence = { id: 'PR-2026-000042', name: 'Robin Vale', updatesUntil: null };
    const now = { available: true, state: 'no-file', licence, fetches: true, busy: true };
    try {
        const opened = open(now);
        await step(100);
        await opened;
        expect(text()).toContain('on their way to your server');
        expect(text()).not.toContain('Choose');
        Object.assign(now, { busy: false, problem: 'The extras could not be downloaded' });
        await step(1100);
        expect(text()).toContain('The extras could not be downloaded. Your screens show');
        expect(text()).toContain('Try again');
    } finally {
        jest.useRealTimers();
    }
});

test('a newer version that did not work here: it says so, also after looking again', async () => {
    const licence = { id: 'PR-2026-000042', name: 'Robin Vale', updatesUntil: '2027-12-29' };
    const now = { available: true, state: 'on', version: '1.0.0', licence, fetches: true };
    const problem = 'Version 1.1.0 did not work on your server, so version 1.0.0 stays on';
    const looked = { ...now, problem };
    // The settings of the extras are a script of their own, which is not here
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    await open(looked, { [`${ADDRESS}/look`]: () => looked });
    expect(text()).toContain(`${problem}.`);
    expect(text()).not.toContain('They come by themselves');
    await press('Look now');
    expect(document.body.textContent).not.toContain('You have the newest version');
    delete looked.problem;
    await press('Look now');
    expect(document.body.textContent).toContain(
        'You have the newest version that belongs to your licence'
    );
    quiet.mockRestore();
});
