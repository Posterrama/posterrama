/**
 * @file Behaviour of the small modules behind the admin interface:
 * secret fields, dialog keyboard handling, rich text, clipboard and the logs viewer.
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = name => fs.readFileSync(path.join(__dirname, '../../public/js', name), 'utf8');

/** Evaluate a browser module and return its exports, with the given page as its globals. */
function loadModule(name, dom, names) {
    const code = read(name).replace(/^export /gm, '');
    return new Function('window', 'document', `${code}\nreturn { ${names.join(', ')} };`)(
        dom.window,
        dom.window.document
    );
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('admin-secrets', () => {
    const load = dom =>
        loadModule('admin-secrets.js', dom, [
            'SECRET_MASK',
            'cleanSecret',
            'purgeStoredSecrets',
            'createSecretFields',
        ]);
    let dom, api, el, secrets;

    const type = value => {
        el.value = value;
        el.dispatchEvent(new dom.window.Event('input'));
    };

    beforeEach(() => {
        dom = new JSDOM('<input id="plex.token"><button>x</button>', { url: 'http://localhost/' });
        api = load(dom);
        el = dom.window.document.getElementById('plex.token');
        secrets = api.createSecretFields({
            plex: { ids: ['plex_token', 'plex.token'], empty: 'Enter token', stored: 'Stored' },
        });
    });

    test('a mask or marker never counts as an entered secret', () => {
        for (const value of [api.SECRET_MASK, 'EXISTING_TOKEN', 'EXISTING_PASSWORD', 'true', '']) {
            expect(api.cleanSecret(value)).toBe('');
        }
        expect(api.cleanSecret(true)).toBe('');
        expect(api.cleanSecret(' abc ')).toBe('abc');
        expect(api.cleanSecret(`${api.SECRET_MASK}abc`)).toBe('abc');
    });

    test('shows a mask for a stored secret and does not send it', () => {
        secrets.render('plex', true);
        expect(el.value).toBe(api.SECRET_MASK);
        expect(secrets.typed('plex')).toBeUndefined();
        expect(secrets.hasValue('plex')).toBe(true);
    });

    test('a re-render keeps an unsaved typed secret', () => {
        secrets.render('plex', true);
        type('new-token');
        secrets.render('plex', true);
        expect(el.value).toBe('new-token');
        expect(secrets.typed('plex')).toBe('new-token');
    });

    test('markSaved clears only the value that was saved', () => {
        secrets.render('plex', false);
        type('first');
        type('second');
        secrets.markSaved('plex', 'first');
        expect(secrets.typed('plex')).toBe('second');
        secrets.markSaved('plex', 'second');
        expect(secrets.typed('plex')).toBeUndefined();
        expect(el.value).toBe(api.SECRET_MASK);
    });

    test('leaving the emptied field shows the stored mask again', () => {
        secrets.render('plex', true);
        type('');
        el.dispatchEvent(new dom.window.Event('blur'));
        expect(el.value).toBe(api.SECRET_MASK);
    });

    test('nothing is written to localStorage and old copies are removed', () => {
        const { localStorage } = dom.window;
        localStorage.setItem('plex_token_temp', 'x');
        localStorage.setItem('romm_password_temp', 'x');
        localStorage.setItem('theme', 'dark');
        api.purgeStoredSecrets();
        secrets.render('plex', false);
        type('secret');
        secrets.markSaved('plex', 'secret');
        expect(Object.keys(localStorage)).toEqual(['theme']);
    });
});

describe('admin-ui-helpers', () => {
    let dom, doc, api, stop;

    beforeEach(() => {
        dom = new JSDOM(
            `<button id="opener">Open</button>
             <div class="modal-overlay" id="m" hidden>
               <button class="modal-close" id="close">x</button>
               <input id="first"><button id="last">OK</button>
             </div>`,
            { url: 'http://localhost/', pretendToBeVisual: true }
        );
        doc = dom.window.document;
        api = loadModule('admin-ui-helpers.js', dom, [
            'watchModals',
            'setRichText',
            'copyText',
            'escapeHtml',
            'realAddress',
            'findInvalidField',
            'responseError',
            'logsForNotifications',
            'parseYearExpression',
            'deviceSeenRecently',
        ]);
        doc.getElementById('close').addEventListener('click', () => {
            doc.getElementById('m').hidden = true;
        });
        stop = api.watchModals(doc);
    });

    afterEach(() => stop());

    const key = (name, init = {}) =>
        doc.activeElement.dispatchEvent(
            new dom.window.KeyboardEvent('keydown', {
                key: name,
                bubbles: true,
                cancelable: true,
                ...init,
            })
        );

    const open = async () => {
        doc.getElementById('opener').focus();
        doc.getElementById('m').hidden = false;
        await flush();
    };

    test('focus moves into the dialog and Tab stays inside', async () => {
        await open();
        expect(doc.activeElement.id).toBe('first');
        doc.getElementById('last').focus();
        key('Tab');
        expect(doc.activeElement.id).toBe('close');
        key('Tab', { shiftKey: true });
        expect(doc.activeElement.id).toBe('last');
    });

    test('Escape closes the dialog and focus returns to the opener', async () => {
        await open();
        key('Escape');
        await flush();
        expect(doc.getElementById('m').hidden).toBe(true);
        expect(doc.activeElement.id).toBe('opener');
    });

    test('setRichText keeps simple markup and drops the rest', () => {
        const el = doc.createElement('div');
        api.setRichText(el, 'A <strong onclick="x()">b</strong><img src=x onerror=y()> &lt;i&gt;');
        expect(el.innerHTML).toBe('A <strong>b</strong> &lt;i&gt;');
    });

    test('escapeHtml is safe in text and attributes', () => {
        expect(api.escapeHtml(`<a b="c" d='e'>&`)).toBe(
            '&lt;a b=&quot;c&quot; d=&#039;e&#039;&gt;&amp;'
        );
        expect(api.escapeHtml(null)).toBe('');
    });

    test('the example address counts as not filled in', () => {
        expect(api.realAddress('your-server-address')).toBe('');
        expect(api.realAddress(undefined)).toBe('');
        expect(api.realAddress('192.168.1.10')).toBe('192.168.1.10');
    });

    test('copyText works without the clipboard API and reports failure', async () => {
        let copied;
        doc.execCommand = () => {
            copied = doc.querySelector('textarea').value;
            return true;
        };
        await expect(api.copyText('hello', doc)).resolves.toBe(true);
        expect(copied).toBe('hello');
        expect(doc.querySelector('textarea')).toBeNull();
        doc.execCommand = () => false;
        await expect(api.copyText('hello', doc)).resolves.toBe(false);
    });

    test('findInvalidField names the first field that cannot be saved', () => {
        const root = doc.createElement('div');
        root.innerHTML =
            '<input type="number" id="n" aria-label="Seconds" min="5" max="60" step="1">' +
            '<input type="url" id="u" aria-label="Address">';
        doc.body.append(root);
        // jsdom has no layout, so give the fields a size
        root.querySelectorAll('input').forEach(el => {
            el.getClientRects = () => [{}];
            el.checkVisibility = () => true;
            Object.defineProperty(el, 'offsetParent', { value: root });
        });
        const [seconds, address] = root.querySelectorAll('input');
        const message = value => {
            seconds.value = value;
            return api.findInvalidField(root)?.message;
        };
        expect(message('')).toBe('"Seconds" must be a whole number from 5 to 60');
        expect(message('4')).toBeDefined();
        expect(message('7.5')).toBeDefined();
        expect(message('60')).toBeUndefined();
        address.value = 'example.com';
        expect(api.findInvalidField(root).input).toBe(address);
    });

    test('responseError gives the explanation of the server', async () => {
        const refused = body => ({ json: body });
        const explained = await api.responseError(
            refused(async () => ({ error: 'Port is taken' })),
            'Save failed'
        );
        expect(explained.message).toBe('Port is taken');
        const silent = await api.responseError(
            refused(() => Promise.reject(new Error('no JSON'))),
            'Save failed'
        );
        expect(silent.message).toBe('Save failed');
    });

    test('notifications leave out bare request lines and count repeats', () => {
        const logs = [
            { level: 'WARN', message: '⚠️ Client error' },
            { level: 'ERROR', message: 'Plex is unreachable', timestamp: '2' },
            { level: 'WARN', message: 'Request completed with error' },
            { level: 'ERROR', message: 'Plex is unreachable', timestamp: '1' },
            { level: 'WARN', message: 'Client error in plugin' },
        ];
        expect(api.logsForNotifications(logs)).toEqual([
            { level: 'ERROR', message: 'Plex is unreachable', timestamp: '2', count: 2 },
            { level: 'WARN', message: 'Client error in plugin', count: 1 },
        ]);
    });

    test('release years are tidied, and refused with an explanation', () => {
        expect(api.parseYearExpression(' 1995 ,2015 - 2025,')).toBe('1995, 2015-2025');
        expect(api.parseYearExpression('')).toBeUndefined();
        for (const wrong of ['abc', '95', '2025-2015', '1800']) {
            expect(() => api.parseYearExpression(wrong)).toThrow(wrong);
        }
    });

    test('a device that stopped reporting is no longer online', () => {
        const now = Date.parse('2026-01-01T12:00:00Z');
        const seen = lastSeenAt => api.deviceSeenRecently({ lastSeenAt }, now);
        expect(seen('2026-01-01T11:59:00Z')).toBe(true);
        expect(seen('2026-01-01T11:55:00Z')).toBe(false);
        expect(seen(undefined)).toBe(false);
        expect(api.deviceSeenRecently({ wsConnected: true }, now)).toBe(true);
    });
});

describe('admin-logs-viewer', () => {
    let dom, doc, sources, visible;

    beforeEach(async () => {
        dom = new JSDOM('<div id="logs-viewer-container"></div>', {
            url: 'http://localhost/',
            runScripts: 'outside-only',
        });
        doc = dom.window.document;
        sources = [];
        dom.window.EventSource = class {
            constructor() {
                sources.push(this);
            }
            close() {
                this.closed = true;
            }
        };
        dom.window.IntersectionObserver = class {
            constructor(callback) {
                visible = isIntersecting => callback([{ isIntersecting }]);
            }
            observe() {}
            disconnect() {}
        };
        dom.window.fetch = jest.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                logs: [
                    { timestamp: '2026-01-01T10:00:00Z', level: 'INFO', message: 'first' },
                    {
                        timestamp: '2026-01-01T10:00:01Z',
                        level: 'ERROR',
                        message: '<img src=x onerror=alert(1)>',
                    },
                ],
            }),
        }));
        // JSDOM starts in "loading"; the viewer then waits for DOMContentLoaded
        await flush();
        dom.window.eval(read('admin-logs-viewer.js'));
        await flush();
    });

    afterEach(() => {
        dom.window.logsViewer.destroy();
        dom.window.close();
    });

    test('loads and streams only while it is on screen', async () => {
        expect(dom.window.fetch).not.toHaveBeenCalled();
        visible(true);
        await flush();
        expect(dom.window.fetch).toHaveBeenCalledTimes(1);
        expect(sources).toHaveLength(1);
        visible(false);
        expect(sources[0].closed).toBe(true);
        sources[0].onerror(); // a late error must not reconnect
        expect(dom.window.logsViewer.reconnectTimer).toBeNull();
    });

    test('shows the newest entry first and escapes its text', async () => {
        visible(true);
        await flush();
        const entries = doc.querySelectorAll('.lv-entry');
        expect(entries).toHaveLength(2);
        expect(entries[0].textContent).toContain('<img src=x onerror=alert(1)>');
        expect(doc.querySelector('.lv-list img')).toBeNull();
    });

    test('entries open with the keyboard', async () => {
        visible(true);
        await flush();
        const summary = doc.querySelector('.lv-summary');
        summary.dispatchEvent(
            new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        );
        expect(summary.getAttribute('aria-expanded')).toBe('true');
        expect(summary.nextElementSibling.hidden).toBe(false);
    });

    test('counts new entries when not following', async () => {
        visible(true);
        await flush();
        const viewer = dom.window.logsViewer;
        viewer.setAutoScroll(false);
        sources[0].onmessage({
            data: JSON.stringify({ type: 'log', data: { level: 'INFO', message: 'new' } }),
        });
        expect(doc.getElementById('logs-unread-badge').hidden).toBe(false);
        expect(doc.getElementById('logs-unread-count').textContent).toBe('1');
        viewer.setAutoScroll(true);
        expect(doc.getElementById('logs-unread-badge').hidden).toBe(true);
    });
});
