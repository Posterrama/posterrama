/**
 * A setting that Home Assistant changes must reach the screen, be kept with it, and read back as the
 * value that was chosen. Checked for every setting, against the schema of the settings.
 */
const registry = require('../../utils/capabilityRegistry');
const deviceStore = require('../../utils/deviceStore');
const wsHub = require('../../utils/wsHub');

registry.init();
const settings = registry
    .getAllCapabilities()
    .filter(one => one.id.startsWith('settings.') && one.stateGetter);
const optionsOf = one => one.options || one.optionsGetter({ id: 'hall', settingsOverride: {} });

/** What Home Assistant can send, and what it should read afterwards */
function choices(one) {
    if (one.entityType === 'number')
        return [
            [String(one.min), one.min],
            [String(one.max), one.max],
        ];
    if (one.entityType === 'select') return optionsOf(one).map(option => [option, option]);
    if (one.entityType === 'switch')
        return [
            ['ON', true],
            ['OFF', false],
        ];
    return one.id.endsWith('color')
        ? [['#12ab34', '#12ab34']]
        : [['plex-Home-101', 'plex-Home-101']];
}

test('there are settings to check', () => {
    expect(settings.length).toBeGreaterThan(70);
    expect(settings.every(one => choices(one).length)).toBe(true);
});

test.each(settings.map(one => [one.id, one]))('%s', async (id, one) => {
    let device;
    jest.spyOn(deviceStore, 'getAll').mockImplementation(async () => [device]);
    jest.spyOn(deviceStore, 'getById').mockImplementation(async () => device);
    jest.spyOn(deviceStore, 'patchDevice').mockImplementation(async (_, patch) => {
        device = { ...device, ...patch };
        return device;
    });
    const sent = jest.spyOn(wsHub, 'sendApplySettings').mockImplementation(async () => true);

    for (const [value, expected] of choices(one)) {
        device = { id: 'hall', settingsOverride: { kept: 'yes' } };
        sent.mockClear();
        await one.commandHandler('hall', value);
        const read = one.stateGetter(device);
        expect({ value, read }).toEqual({ value, read: expected });
        // The rest of the screen's own settings stay
        expect(device.settingsOverride.kept).toBe('yes');
        expect(sent).toHaveBeenCalledWith('hall', expect.any(Object));
    }
});

test('a change leaves the other settings of the same group alone', async () => {
    let device = { id: 'hall', settingsOverride: { cinema: { footer: { type: 'tagline' } } } };
    jest.spyOn(deviceStore, 'getById').mockImplementation(async () => device);
    jest.spyOn(deviceStore, 'patchDevice').mockImplementation(async (_, patch) => {
        device = { ...device, ...patch };
    });
    jest.spyOn(wsHub, 'sendApplySettings').mockImplementation(async () => true);

    await registry.get('settings.cinema.footer.enabled').commandHandler('hall', 'OFF');
    expect(device.settingsOverride.cinema.footer).toEqual({ type: 'tagline', enabled: false });
});

test('settings that no longer exist are not offered and change nothing', async () => {
    const old = registry
        .getAllCapabilities()
        .filter(one => one.id.startsWith('settings.') && !one.stateGetter)
        .filter(one => one.entityType !== 'button');
    expect(old.length).toBeGreaterThan(5);
    const patched = jest.spyOn(deviceStore, 'patchDevice').mockImplementation(async () => {});
    for (const one of old) {
        for (const mode of ['screensaver', 'wallart', 'cinema'])
            expect([one.id, one.availableWhen({ clientInfo: { mode } })]).toEqual([one.id, false]);
        await one.commandHandler('hall', 'ON');
    }
    expect(patched).not.toHaveBeenCalled();
});
