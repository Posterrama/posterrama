const path = require('path');
const LocalDirectorySource = require('../../sources/local');

const root = path.join(__dirname, 'media');
const source = new LocalDirectorySource(
    { localDirectory: { enabled: true, rootPath: root } },
    { info() {}, warn() {}, error() {}, debug() {} }
);
const packItem = (zipHas, zipMetadata = {}) =>
    source.createMediaItem(
        {
            path: path.join(root, 'complete', 'manual', 'Film (2020).zip'),
            extension: 'zip',
            type: 'poster',
            zipHas,
            zipMetadata,
        },
        { title: 'Film', year: 2020 }
    );

test('a posterpack only offers a clearlogo when it contains one', () => {
    expect(packItem({ poster: true, clearlogo: false }).clearLogoUrl).toBeNull();
    expect(packItem({ poster: true, clearlogo: true }).clearLogoUrl).toMatch(/entry=clearlogo$/);
});

test('a posterpack says whether it is a movie or a show', () => {
    expect(packItem({ poster: true }, { itemType: 'show' }).type).toBe('show');
});
