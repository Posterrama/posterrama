const fs = require('fs');
const os = require('os');
const path = require('path');

const ops = require('../../lib/device-operations');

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

    test('a second browser that looks the same is only known when nobody uses the first', async () => {
        const status = () =>
            ops.checkDeviceStatus(store, { hardwareId: 'same-tv-model', address: '10.0.0.5' });
        const tv = await register('one', 'Left');
        await store.updateHeartbeat(tv.id, { address: '10.0.0.5' });
        expect((await status()).isRegistered).toBe(false);
        await store.patchDevice(tv.id, { lastSeenAt: new Date(Date.now() - 61000).toISOString() });
        expect(await status()).toMatchObject({ isRegistered: true, deviceId: tv.id });
    });

    test('merging keeps the browser that was seen last, and tells MQTT which one is gone', async () => {
        const make = async (name, minutes) => {
            const { device, secret } = await store.registerDevice({ name, installId: name });
            const lastSeenAt = new Date(Date.now() - minutes * 60000).toISOString();
            await store.patchDevice(device.id, { lastSeenAt, settingsOverride: { from: name } });
            return { id: device.id, secret };
        };
        const target = await make('Old', 5000);
        const live = await make('New', 10);
        const older = await make('Older', 9000);
        const gone = [];
        store.deviceEvents.on('device:deleted', one => gone.push(one.id));
        const { removedIds } = await store.mergeDevices(target.id, [live.id, older.id]);
        expect(gone.sort()).toEqual([target.id, older.id].sort());
        expect(removedIds.sort()).toEqual(gone);
        expect(await store.getAll()).toHaveLength(1);
        expect(await store.getById(live.id)).toMatchObject({
            name: 'Old',
            installId: 'New',
            settingsOverride: { from: 'Old' },
        });
        expect(await store.verifyDevice(live.id, live.secret)).toBe(true);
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

    describe('from another address', () => {
        const at = async (address, ids) =>
            (await store.registerDevice({ hardwareId: 'same-tv-model', ...ids, address })).device;

        test('knowing the hardware id is not enough to take over a device', async () => {
            const tv = await at('10.0.0.5', { installId: 'one', name: 'Living room' });
            const secret = (await store.getById(tv.id)).secretHash;
            expect((await at('10.0.0.66', { installId: 'evil' })).id).not.toBe(tv.id);
            expect((await store.getById(tv.id)).secretHash).toBe(secret);
            const check = address =>
                ops.checkDeviceStatus(store, { hardwareId: 'same-tv-model', address });
            expect(await check('::ffff:10.0.0.5')).toMatchObject({ deviceId: tv.id });
            // The display itself is still found, also when written differently
            expect((await at('::ffff:10.0.0.5', { installId: 'new' })).id).toBe(tv.id);
        });

        test('a check does not promise a device that registration would not give', async () => {
            const tv = await at('10.0.0.5', { installId: 'one' });
            const check = ids => ops.checkDeviceStatus(store, { ...ids, address: '10.0.0.66' });
            expect(await check({ hardwareId: 'same-tv-model' })).toMatchObject({
                isRegistered: false,
            });
            expect(await check({ installId: 'one' })).toMatchObject({ deviceId: tv.id });
        });

        test('the same browser keeps its device when its address changes', async () => {
            const tv = await at('10.0.0.5', { installId: 'one' });
            expect((await at('10.0.0.9', { installId: 'one' })).id).toBe(tv.id);
            // The hardware id now counts from the new address
            expect((await at('10.0.0.9', { installId: 'two' })).id).toBe(tv.id);
        });

        test('a device from before addresses were kept can still be recovered', async () => {
            const tv = await at(null, { installId: 'one' });
            expect((await at('10.0.0.5', { installId: 'two' })).id).toBe(tv.id);
        });

        test('reporting another hardware id does not remove the device that has it', async () => {
            const tv = await at('10.0.0.5', { installId: 'one' });
            const other = await at('10.0.0.66', { installId: 'evil', hardwareId: 'x' });
            await store.updateHeartbeat(other.id, { hardwareId: 'same-tv-model' });
            expect(await store.getById(tv.id)).not.toBeNull();
        });
    });

    test('a new device without a name gets one', async () => {
        expect((await register('one')).name).toMatch(/^Device \d{4}-\d{2}-\d{2}$/);
    });
});
