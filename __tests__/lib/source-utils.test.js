const { findMissingLibraries, libraryInUse } = require('../../lib/source-utils');

const plex = {
    type: 'plex',
    name: 'Second',
    hostname: 'two.lan',
    port: 32400,
    movieLibraryNames: ['Films', 'Old films'],
    showLibraryNames: ['Series'],
    musicLibraryNames: ['Old records'],
};
const config = { mediaServers: [{ ...plex, name: 'First', hostname: 'one.lan' }, plex] };
const asked = { type: 'plex', hostname: 'two.lan', port: '32400' };

test('names the chosen libraries that the server no longer has', () => {
    expect(findMissingLibraries(config, asked, ['Films', 'Series'])).toEqual([
        { server: 'Second', type: 'plex', name: 'Old films' },
        { server: 'Second', type: 'plex', name: 'Old records' },
    ]);
});

test('says nothing about a server that is not in the settings', () => {
    expect(findMissingLibraries(config, { ...asked, hostname: 'new.lan' }, [])).toEqual([]);
    expect(findMissingLibraries({}, asked, [])).toEqual([]);
});

test('only the chosen libraries are in use, or all when none are chosen', () => {
    expect(['Films', 'Series', 'Kids'].map(libraryInUse(plex))).toEqual([true, true, false]);
    expect(libraryInUse({ movieLibraryNames: [] })('Kids')).toBe(true);
});
