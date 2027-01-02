const http = require('http');
const { pictureOf } = require('../../lib/front-row/start');

/** The extras may ask for a poster, and for nothing else */
describe('a poster for the extras', () => {
    let server;
    let port;
    const asked = [];
    beforeAll(done => {
        server = http.createServer((req, res) => {
            asked.push(req.url);
            if (req.url === '/away')
                return res.writeHead(302, { location: 'http://example.com/' }).end();
            if (req.url === '/gone') return res.writeHead(404).end();
            const type = { '/page': 'text/html', '/drawing': 'image/svg+xml' }[req.url];
            res.writeHead(200, { 'content-type': type || 'image/jpeg' });
            res.end(req.url === '/empty' ? '' : 'picture');
        });
        server.listen(0, '127.0.0.1', () => {
            port = server.address().port;
            done();
        });
    });
    afterAll(done => void server.close(() => done()));

    test('comes from this server', async () => {
        expect(String(await pictureOf('/image?path=1', port))).toBe('picture');
        expect(asked).toContain('/image?path=1');
    });

    test('and from nowhere else', async () => {
        for (const address of [
            'http://example.com/a.jpg',
            '//example.com/a.jpg',
            `http://localhost:${port}/image`,
            'file:///etc/hosts',
            '/away',
        ])
            await expect(pictureOf(address, port)).rejects.toThrow();
    });

    test('and only when it is a picture of the film', async () => {
        for (const address of ['/gone', '/page', '/drawing', '/empty'])
            await expect(pictureOf(address, port)).rejects.toThrow();
    });
});
