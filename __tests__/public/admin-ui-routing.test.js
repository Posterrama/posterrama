/**
 * Going from page to page in the admin. Jest cannot do import(), so here the test itself decides
 * when a page has loaded.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

const FILE = path.join(__dirname, '../../public/admin-ui/app.js');
const opens = {}; // name: what a part of that page does
const pages = {}; // name: ms until it has loaded
const away = new Set(); // names of pages that the server does not give
let ui;
const main = () => document.getElementById('main');
const page = name => ({
    show(root) {
        root.textContent = `The page ${name}`;
        return { open: parts => opens[name]?.(parts) };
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
    // Babel is an ES module, which Jest cannot require: a Node.js of its own does it
    const code = execFileSync(
        process.execPath,
        [
            '-e',
            `const { transformSync } = require('@babel/core');
            const source = require('fs').readFileSync(0, 'utf8');
            process.stdout.write(transformSync(source, { filename: process.argv[1] }).code);`,
            FILE,
        ],
        { input: source, encoding: 'utf8', cwd: path.join(__dirname, '../..') }
    );
    const openPage = async file => {
        const name = /(\w+)\.js$/.exec(file)[1];
        await flush(pages[name] || 0);
        if (away.has(name))
            throw new TypeError(`Failed to fetch dynamically imported module: ${file}`);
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

test('a part of a page that cannot be opened says so, and can be tried again', async () => {
    const problem = jest.spyOn(console, 'error').mockImplementation(() => {});
    go('screens');
    await shows('The page screens');
    opens.screens = async () => {
        throw new Error('Posterrama does not answer');
    };
    go('screens/film-night');
    await shows('Screens could not be openedPosterrama does not answerTry again');
    opens.screens = undefined;
    main().querySelector('button').click();
    await shows('The page screens');
    problem.mockRestore();
});

test('a percent sign in the address is a percent sign', async () => {
    go('library');
    await shows('The page library');
    const asked = (opens.library = jest.fn());
    go('library/titles/100% Wolf');
    await flush(20);
    expect(asked).toHaveBeenCalledWith(['titles', expect.stringMatching(/^100%/)]);
    go(`library/titles/${encodeURIComponent('100% Wolf')}`);
    await flush(20);
    expect(asked).toHaveBeenLastCalledWith(['titles', '100% Wolf']);
    opens.library = undefined;
});

test('a page that cannot be loaded says why in plain words, and can be tried again', async () => {
    const told = jest.spyOn(console, 'error').mockImplementation(() => {});
    go('#system');
    await shows('The page system');
    away.add('library');
    go('#library');
    for (let i = 0; i < 100 && !main().querySelector('.empty'); i++) await flush(20);
    expect(main().textContent).toContain('Posterrama does not answer. Is it running?');
    expect(main().textContent).not.toContain('module');
    away.clear();
    main().querySelector('button').click();
    await shows('The page library');
    told.mockRestore();
});
