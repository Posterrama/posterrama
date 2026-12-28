/**
 * The frame around the pages of the admin. The pages themselves are loaded with import(), which jest
 * cannot do here; they have tests of their own.
 */
const fs = require('fs');
const path = require('path');
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

beforeAll(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const load = openAdmin();
    const page = fs.readFileSync(path.join(__dirname, '../../public/admin.html'), 'utf8');
    document.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(page)[1];
    serve({
        '/api/admin/config': { body: { config: {}, env: {} } },
        '/get-media': { body: [] },
        '/api/': { body: {} },
    });
    location.hash = '#library/romm';
    load('app');
    await flush(100);
});
afterAll(() => {
    jest.restoreAllMocks();
    closeAdmin();
});

test('the first link goes past the menu, and stays on the page that is open', () => {
    const [first] = document.querySelectorAll('a, button');
    expect(first.textContent).toBe('Skip the menu');
    const before = location.hash;
    first.click();
    expect(document.activeElement).toBe(document.getElementById('main'));
    expect(location.hash).toBe(before);
});
