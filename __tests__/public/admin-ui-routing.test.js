/**
 * Going from page to page in the admin. Jest cannot do import(), so here the test itself decides
 * when a page has loaded.
 */
const fs = require('fs');
const path = require('path');
const babel = require('@babel/core');
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

const FILE = path.join(__dirname, '../../public/admin-ui/app.js');
const pages = {}; // name: ms until it has loaded
let ui;
const main = () => document.getElementById('main');
const page = name => ({
    show(root) {
        root.textContent = `The page ${name}`;
        return {};
    },
});
const go = hash => {
    location.hash = hash;
};
/** As soon as it is there: on a busy computer that takes longer */
const shows = async text => {
    for (let i = 0; i < 100 && main().textContent !== text; i++) await flush(20);
    expect(main().textContent).toBe(text);
};

beforeAll(async () => {
    const load = openAdmin();
    const html = fs.readFileSync(path.join(__dirname, '../../public/admin.html'), 'utf8');
    document.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)[1];
    serve({ '/api/admin/config': { body: { config: {}, env: {} } }, '/': { body: {} } });
    ui = load('ui');
    const source = fs.readFileSync(FILE, 'utf8').replace(/\bimport\(/g, 'openPage(');
    const { code } = babel.transformSync(source, { filename: FILE });
    const openPage = async file => {
        const name = /(\w+)\.js$/.exec(file)[1];
        await flush(pages[name] || 0);
        return page(name);
    };
    location.hash = '#screens';
    new Function('require', 'exports', 'openPage', code)(
        name => load(/(\w[\w-]*)\.js$/.exec(name)[1]),
        {},
        openPage
    );
    await flush(20);
});
afterAll(closeAdmin);

test('a page that was still loading does not cover the next one', async () => {
    pages.library = 500;
    go('library');
    await flush(20);
    go('system');
    await shows('The page system');
    await flush(600);
    expect(main().textContent).toBe('The page system');
});

test('Back closes the dialog of the page that is left, as a no', async () => {
    pages.library = 0;
    const answer = ui.confirm({ title: 'Restart Posterrama?', text: 'Sure?' });
    go('library');
    await shows('The page library');
    expect(document.querySelector('dialog')).toBeNull();
    expect(await answer).toBe(false);
});
