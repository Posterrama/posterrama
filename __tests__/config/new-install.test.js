/** What somebody gets who installs Posterrama today */
const example = require('../../config.example.json');
const schema = require('../../config.schema.json').properties;

test('nothing is open or left out that nobody asked for', () => {
    expect(example.siteServer.enabled).toBe(false);
    expect(example.deviceMgmt.bypass.ipAllowList).toEqual(['127.0.0.1', '::1']);
    expect(example.tmdbSource.minRating).toBe(0);
    expect(example.cinema.header.text).toBe('Now Playing');
});

test('the schema names the same defaults', () => {
    const { bypass } = schema.deviceMgmt.properties;
    expect(bypass.default).toEqual(example.deviceMgmt.bypass);
    expect(bypass.properties.ipAllowList.default).toEqual(bypass.default.ipAllowList);
    expect(schema.siteServer.properties.enabled.default).toBe(false);
    expect(schema.tmdbSource.properties.minRating.default).toBe(0);
    expect(schema.cinema.default.header.text).toBe('Now Playing');
});
