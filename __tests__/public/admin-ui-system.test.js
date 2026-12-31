/** The System page of the admin: what it says when the server or GitHub does not go along */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

let page, root, view;
const app = { go() {}, title() {}, version: '4.9.0' };

beforeAll(() => {
    page = openAdmin()('system');
});
afterAll(closeAdmin);
afterEach(() => {
    view?.leave();
    view = null;
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

const open = async (path, answers) => {
    const asked = serve(answers);
    root = document.createElement('main');
    document.body.append(root);
    view = await page.show(root, app, path);
    await flush();
    return asked;
};
const press = async (name, where = document) => {
    const found = [...where.querySelectorAll('button')].find(
        one => (one.getAttribute('aria-label') || one.textContent).trim() === name
    );
    if (!found) throw new Error(`No button "${name}"`);
    found.click();
    await flush();
};
const said = () => document.body.textContent;

test('a topic that could not be opened says so, and opens when it is tried again', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const idle = { '/api/admin/api-key/status': { body: {} } };
    await open(['help'], idle);
    let down = true;
    serve({
        '/api/admin/config-backups/schedule': () => {
            if (down) throw new TypeError('Failed to fetch');
            return { enabled: true, time: '02:30', retention: 5, retentionDays: 0 };
        },
        '/api/admin/config-backups': () => [],
    });
    await view.open(['backups']);
    expect(root.textContent).toContain('Backups could not be opened');
    expect(root.textContent).not.toContain('Loading');

    down = false;
    // Clicking the same topic in the list
    await view.open(['backups']);
    await flush();
    expect(root.textContent).toContain('There are no backups yet.');
});

describe('versions', () => {
    const latest = {
        currentVersion: '4.9.0',
        latestVersion: '4.9.0',
        hasUpdate: false,
        container: false,
    };
    const answers = (check, more = {}) => ({
        '/api/admin/update-check': { body: check },
        '/api/admin/update/status': { body: { phase: 'idle', startTime: null, isUpdating: false } },
        '/api/admin/update/backups': { body: [] },
        ...more,
    });

    test('without GitHub it does not claim that this is the latest', async () => {
        const asked = await open(
            ['updates'],
            answers({ ...latest, error: 'Could not connect to GitHub to check for updates' })
        );
        expect(root.textContent).toContain('Version 4.9.0');
        expect(root.textContent).toContain('GitHub could not be asked for new versions.');
        expect(root.textContent).not.toContain('latest version');
        // The button really asks again
        await press('Look again', root);
        expect(asked.map(([, url]) => url)).toContain('/api/admin/update-check?again=1');
    });

    test('with GitHub it does', async () => {
        await open(['updates'], answers(latest));
        expect(root.textContent).toContain('This is the latest version.');
    });

    test.each([
        [true, 'install.sh | bash', 'Copy'],
        [false, 'npm rebuild', 'Get Node.js'],
    ])(
        'says how to upgrade Node.js, with the installer: %s',
        async (installer, command, action) => {
            const nodeUpgrade = { version: '22.13.0', needed: 24, installer };
            await open(['updates'], answers({ ...latest, nodeUpgrade }));
            expect(root.textContent).toContain('Node.js 24 is needed soon');
            expect(root.textContent).toContain('runs on Node.js 22.13.0 here');
            expect(root.querySelector('pre').textContent).toContain(command);
            expect(root.querySelector('.block .btn').textContent).toBe(action);
            expect(root.textContent).toContain('This is the latest version.');
        }
    );

    test.each([
        ['', 'You use version 4.9.0, the latest one.'],
        ['no answer', 'You use version 4.9.0. GitHub could not be asked for new ones.'],
    ])('the overview, with error "%s"', async (error, text) => {
        await open(['overview'], {
            '/api/admin/status': { body: { disk: {}, uptimeSeconds: 5 } },
            '/api/admin/performance': { body: { cpu: { percent: 1 }, memory: {} } },
            '/api/admin/config': { body: { config: {}, server: {} } },
            '/api/admin/update-check': { body: { ...latest, error } },
            '/api/': { body: {} },
        });
        expect(root.querySelector('.note').textContent).toBe(text);
        expect(root.textContent).toContain('Names and logos belong to their owners.');
    });

    test('says that a restart is needed for as long as it is', async () => {
        const message = 'Version 5.0.0 is installed. Restart Posterrama to use it.';
        const status = more => ({
            '/api/admin/update/status': { body: { phase: 'completed', message, ...more } },
        });
        await open(['updates'], answers(latest, status({ restartNeeded: true })));
        expect(root.querySelector('.note').textContent).toBe(message);
        await open(['updates'], answers(latest, status()));
        expect(root.textContent).not.toContain(message);
    });

    test('the end of the previous update is not taken for that of a new one', async () => {
        const old = {
            phase: 'error',
            message: 'Update failed: disk full',
            startTime: '2026-01-01T00:00:00.000Z',
            isUpdating: false,
        };
        let status = old;
        await open(
            ['updates'],
            answers(
                { ...latest, latestVersion: '5.0.0', hasUpdate: true },
                {
                    '/api/admin/update/status': () => status,
                    '/api/admin/update/start': { body: { success: true } },
                }
            )
        );
        expect(root.textContent).toContain('disk full');

        await press('Install 5.0.0', root);
        await flush(1700);
        expect(root.textContent).toContain('Preparing');
        expect(root.textContent).not.toContain('disk full');

        status = {
            phase: 'validation',
            progress: 50,
            message: 'Validating download...',
            startTime: '2026-02-02T00:00:00.000Z',
            isUpdating: true,
        };
        await flush(1700);
        expect(root.querySelector('h3').textContent).toBe('Checking the download');
    }, 15000);
});

test('the share that is answered from a copy is a percentage already', async () => {
    await open(['storage'], {
        '/api/admin/config': { body: { config: {} } },
        '/api/admin/cache-stats': { body: { cachePerformance: { combinedHitRatio: 0.8 } } },
    });
    expect(root.textContent).toContain('Answered from a copy1%');
});

test.each([
    [0, 'Nothing to remove'],
    [2, '2 backups removed'],
])('removing old backups says how many: %d', async (deleted, text) => {
    await open(['backups'], {
        '/api/admin/config-backups/schedule': {
            body: { enabled: true, time: '02:30', retention: 5, retentionDays: 0 },
        },
        '/api/admin/config-backups/cleanup': { body: { deleted, kept: 1 } },
        '/api/admin/config-backups': { body: [] },
    });
    await press('Remove old ones', root);
    await press('Remove', document.querySelector('dialog'));
    expect(said()).toContain(text);
});

test('why there are many pictures ends well when there are none', async () => {
    const tiers = count => ({
        body: { analysis: { qualityTiers: { medium: { count, totalMB: 1 } } } },
    });
    const answers = count => ({
        '/api/admin/cache/analyze': tiers(count),
        '/api/admin/cache/images': { body: { images: [], files: [], pagination: {} } },
        '/api/': { body: { images: [], files: [], pagination: {} } },
    });
    await open(['storage', 'pictures'], answers(0));
    await press('Why so many?', root);
    expect(root.textContent).toContain('a large TV.');
    expect(root.textContent).not.toContain('These are now stored');
    serve(answers(3));
    await press('Why so many?', root);
    expect(root.textContent).toContain('These are now stored:');
});

test('screens on their own, the same or always different is one choice of three', async () => {
    let stored = { syncEnabled: false };
    const saved = [];
    const answers = () => ({
        '/api/admin/config': (sent, method) => {
            if (method === 'GET') return { config: stored, env: {} };
            saved.push(sent.config);
            return {};
        },
    });
    const line = () => root.querySelector('[data-key=syncEnabled]');
    const chosen = () => line().querySelector('[aria-pressed=true]').textContent;
    await open(['behaviour'], answers());
    expect(chosen()).toBe('Each on its own');

    await press('Always different', line());
    expect(line().textContent).toContain('No two of your screens show the same poster');
    await press('Save');
    expect(saved.pop().syncEnabled).toBe('different');
    await press('The same together', line());
    expect(line().textContent).toContain('change at the same moment');
    await press('Undo');
    expect(chosen()).toBe('Always different');

    view.leave();
    root.remove();
    // Without a choice it is as it always was
    stored = {};
    await open(['behaviour'], answers());
    expect(chosen()).toBe('The same together');
});
