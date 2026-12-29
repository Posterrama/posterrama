const { EventEmitter } = require('events');
const { createUpdates, LOOK, PAGE } = require('../../desktop/src/updates');

function setUp({ newer = null, problem = null, answers = [], canInstall = true } = {}) {
    const did = [];
    const updater = Object.assign(new EventEmitter(), {
        checkForUpdates: async () => {
            if (problem) throw problem;
            return { isUpdateAvailable: !!newer, updateInfo: { version: newer || '5.0.0' } };
        },
        downloadUpdate: async () => {
            updater.emit('download-progress', { percent: 41.6 });
            did.push(updates.item.label);
        },
        quitAndInstall: () => did.push('install'),
    });
    const updates = createUpdates({
        updater,
        version: '5.0.0',
        canInstall,
        ask: async ({ message }) => {
            did.push(message);
            return answers.shift() ?? 0;
        },
        openPage: url => did.push(url),
        beforeInstall: async () => did.push('server stopped'),
        notInstalled: () => did.push('server started'),
        changed: () => {},
    });
    return { did, updater, updates };
}

test('installs a newer version after a yes, with the server stopped', async () => {
    const { did, updates } = setUp({ newer: '5.1.0' });
    await updates.check();
    expect(did).toEqual([
        'Posterrama 5.1.0 is here',
        'Downloading the new version: 42%',
        'server stopped',
        'install',
    ]);
});

test('later: nothing happens, and the menu remembers it', async () => {
    const { did, updates } = setUp({ newer: '5.1.0', answers: [1] });
    await updates.check();
    expect(did).toEqual(['Posterrama 5.1.0 is here']);
    expect(updates.item).toEqual({ label: 'Install version 5.1.0…', enabled: true });
});

test('without a signature it opens the download page', async () => {
    const { did, updates } = setUp({ newer: '5.1.0', canInstall: false });
    await updates.check();
    expect(did).toEqual(['Posterrama 5.1.0 is here', PAGE]);
});

test('a release without a program is no newer version', async () => {
    const problem = Object.assign(new Error('Cannot find latest-mac.yml'), {
        code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND',
    });
    const { did, updates } = setUp({ problem });
    await updates.check();
    expect(did).toEqual(['You have the latest version']);
    expect(updates.item.label).toBe(LOOK);
});

test('says it when looking did not work, and is silent about it by itself', async () => {
    const { did, updates } = setUp({ problem: new Error('No connection'), answers: [1] });
    await updates.quietly();
    expect(did).toEqual([]);
    await updates.check();
    expect(did).toEqual(['The new version could not be fetched']);
    expect(updates.item).toEqual({ label: LOOK, enabled: true });
});

test('the server comes back when the new version cannot be installed', async () => {
    const { did, updater, updates } = setUp({ newer: '5.1.0', answers: [0, 1] });
    updater.quitAndInstall = () => {
        throw new Error('No');
    };
    await updates.check();
    expect(did.slice(-3)).toEqual([
        'server stopped',
        'server started',
        'The new version could not be fetched',
    ]);
});

test('looking by itself only changes the menu', async () => {
    const { did, updates } = setUp({ newer: '5.1.0' });
    await updates.quietly();
    expect(did).toEqual([]);
    expect(updates.item.label).toBe('Install version 5.1.0…');
});
