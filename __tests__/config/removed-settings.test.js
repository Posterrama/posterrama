/** Settings that nothing read left the schema. An older config.json may still have them. */
const fs = require('fs');
const path = require('path');
const { createAppFolder, startServer } = require('../../test-support/runningServer');
const schema = require('../../config.schema.json');
const example = require('../../config.example.json');

const REMOVED = {
    plexClientOptions: { timeout: 5000 },
    testKeyConfig: 'fromConfig',
    someInt: 42,
    dashboardCards: ['media-items', 'now-playing'],
    serverName: 'Your Server Name',
    port: 4000,
    previewOrientation: 'landscape',
};

test('they are gone', () => {
    for (const key of Object.keys(REMOVED)) {
        expect(schema.properties).not.toHaveProperty(key);
        expect(example).not.toHaveProperty(key);
    }
    const { cinema } = schema.properties;
    expect(cinema.properties).not.toHaveProperty('selectedPreset');
    for (const key of ['layout', 'opacity', 'specs.properties.iconSet'])
        expect(cinema.properties.metadata.properties).not.toHaveProperty(key);
});

test('a config.json with all of them still starts, and can be saved', async () => {
    const metadata = {
        ...example.cinema.metadata,
        layout: 'compact',
        opacity: 40,
        showPlot: true,
        specs: { showHDR: false, style: 'dark-glass', iconSet: 'material' },
    };
    const cinema = { ...example.cinema, selectedPreset: 'noir', metadata };
    const dir = createAppFolder({ config: { ...REMOVED, cinema } });
    const server = await startServer(dir);
    try {
        expect(server.ready).toBe(true);
        const stored = () => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
        const { selectedPreset, ...rest } = stored().cinema;
        expect(selectedPreset).toBeUndefined();
        expect(rest.footer).toEqual(example.cinema.footer);
        const { layout, opacity, ...details } = rest.metadata;
        expect([layout, opacity]).toEqual([undefined, undefined]);
        expect(details).toMatchObject({
            showPlot: true,
            specs: { showHDR: false, style: 'glass' },
        });
        expect(stored().serverName).toBe(REMOVED.serverName);

        // The old value comes back in when a page that was open during the update saves
        const answer = await server.admin('/api/admin/config', {
            method: 'POST',
            body: { config: { ...stored(), ...REMOVED, cinema, clockFormat: '12h' }, env: {} },
        });
        expect(answer.status).toBe(200);
        expect(stored().clockFormat).toBe('12h');
    } finally {
        await server.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
