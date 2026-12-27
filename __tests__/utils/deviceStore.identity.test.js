const fs = require('fs');
const os = require('os');
const path = require('path');

describe('which device registers', () => {
    const original = process.env.DEVICES_STORE_PATH;
    let dir;
    let store;
    beforeEach(() => {
        jest.resetModules();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-identity-'));
        process.env.DEVICES_STORE_PATH = path.join(dir, 'devices.json');
        store = require('../../utils/deviceStore');
    });
    afterEach(() => {
        if (original === undefined) delete process.env.DEVICES_STORE_PATH;
        else process.env.DEVICES_STORE_PATH = original;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const register = async (installId, name = '') =>
        (await store.registerDevice({ name, installId, hardwareId: 'same-tv-model' })).device;

    test('a device without its browser data is found by its hardware and keeps its name', async () => {
        const tv = await register('one', 'Living room');
        const again = await register('two');
        expect(again).toMatchObject({ id: tv.id, name: 'Living room', installId: 'two' });
    });

    test('two TVs of one model each keep their own identity', async () => {
        const first = await register('one', 'Left');
        await store.updateHeartbeat(first.id, {});
        const second = await register('two', 'Right');
        expect(second.id).not.toBe(first.id);
        // Also later on, when either of them registers again
        expect((await register('two')).id).toBe(second.id);
        expect((await register('one')).id).toBe(first.id);
        expect((await store.getAll()).map(d => d.name)).toEqual(['Left', 'Right']);
    });

    test('a new device without a name gets one', async () => {
        expect((await register('one')).name).toMatch(/^Device \d{4}-\d{2}-\d{2}$/);
    });
});
