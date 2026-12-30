/** The admin in a window of its own, so that Posterrama looks and works like any other program. */
const path = require('path');
const { app, BrowserWindow, Menu, nativeTheme, screen, session } = require('electron');
const { whereTo, visibleBounds } = require('./window-rules');

const RETRY = 1500;
/** The login stays here, apart from the browser */
const PARTITION = 'persist:admin';
const START = path.join(__dirname, 'pages', 'starting.html');
const isMac = process.platform === 'darwin';

/**
 * On a Mac the page reaches to the top edge, with the three round buttons above the menu. What is
 * empty there moves the window. Not on Windows: that has a bar with the name.
 */
const MAC_LOOK = `
    body::before { content: ''; position: fixed; z-index: 1; inset: 0 0 auto; height: 34px; pointer-events: none; -webkit-app-region: drag; }
    .nav, .head { -webkit-app-region: drag; }
    .nav { padding-top: 46px !important; }
    a, button, input, select, textarea, label, summary, iframe, dialog, [role='button'], .head h1 { -webkit-app-region: no-drag; }
    dialog[open]::backdrop { -webkit-app-region: no-drag; }
`;

/**
 * @param {Object} options
 * @param {import('./settings').Settings} options.settings
 * @param {() => string|null} options.address - Of the server, or null while it does not run
 * @param {(url: string) => void} options.browse - Opens a page in the browser of the computer
 * @param {(question: any) => Promise<number>} options.ask
 * @param {string} [options.icon] - For the bar of Windows
 */
function createAdmin({ settings, address, browse, ask, icon }) {
    /** @type {BrowserWindow | null} */
    let win = null;
    let retry;
    /** Its first picture is ready */
    let shown = false;
    /** Who waits to hear whether the window may close */
    let asked = null;

    const alive = () => !!win && !win.isDestroyed();
    const colour = () => (nativeTheme.shouldUseDarkColors ? '#0c0a09' : '#ffffff');

    /** The page of the server, or a first picture while that starts */
    function load(page = '/admin') {
        clearTimeout(retry);
        if (!alive()) return;
        const base = address();
        const wanted = base ? win.loadURL(`${base}${page}`) : win.loadFile(START);
        wanted.catch(() => {});
    }

    /** Rules that count for the window and for what opens from it, such as a preview */
    function guard(contents) {
        contents.setWindowOpenHandler(({ url }) => {
            const place = whereTo(url, address());
            if (place === 'browser') browse(url);
            if (place !== 'here') return { action: 'deny' };
            return {
                action: 'allow',
                overrideBrowserWindowOptions: {
                    width: 1280,
                    height: 800,
                    icon,
                    backgroundColor: '#000000',
                    titleBarStyle: 'default',
                    autoHideMenuBar: true,
                    webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true },
                },
            };
        });
        contents.on('did-create-window', child => {
            child.removeMenu();
            guard(child.webContents);
        });
        contents.on('will-navigate', event => {
            const place = whereTo(event.url, address());
            if (place === 'here') return;
            event.preventDefault();
            if (place === 'browser') browse(event.url);
        });
        // Electron has no menu for the right button by itself
        contents.on('context-menu', (event, { isEditable, selectionText }) => {
            const items = [
                ...(isEditable ? [{ role: 'cut' }] : []),
                ...(isEditable || selectionText.trim() ? [{ role: 'copy' }] : []),
                ...(isEditable ? [{ role: 'paste' }, { role: 'selectAll' }] : []),
            ];
            if (items.length) Menu.buildFromTemplate(/** @type {any} */ (items)).popup();
        });
    }

    function open() {
        const {
            width = 1360,
            height = 880,
            ...at
        } = visibleBounds(
            settings.get('window'),
            screen.getAllDisplays().map(display => display.workArea)
        );
        const made = new BrowserWindow({
            width,
            height,
            ...at,
            minWidth: 760,
            minHeight: 520,
            show: false,
            title: 'Posterrama',
            icon,
            backgroundColor: colour(),
            autoHideMenuBar: true,
            ...(isMac && { titleBarStyle: 'hidden', trafficLightPosition: { x: 13, y: 16 } }),
            webPreferences: {
                partition: PARTITION,
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                // The colours of a screen that is shown here go on while another program is in front
                backgroundThrottling: false,
            },
        });
        win = made;
        if (!isMac) made.removeMenu();
        if (settings.get('window')?.full) made.maximize();

        const remember = () => {
            if (made.isDestroyed() || made.isMinimized() || made.isFullScreen()) return;
            settings.set('window', { ...made.getNormalBounds(), full: made.isMaximized() });
        };
        made.on('resized', remember);
        made.on('moved', remember);
        made.on('close', remember);
        shown = false;
        made.once('ready-to-show', () => {
            shown = true;
            made.show();
        });
        made.on('closed', () => {
            clearTimeout(retry);
            if (win === made) win = null;
            if (isMac) app.dock?.hide();
            asked?.(true);
            asked = null;
        });

        const { webContents } = made;
        guard(webContents);
        webContents.on('dom-ready', () => {
            if (isMac) void webContents.insertCSS(MAC_LOOK).catch(() => {});
        });
        webContents.on('did-fail-load', (event, code, text, url, isMainFrame) => {
            // -3: another page was asked for in the meantime
            if (!isMainFrame || code === -3) return;
            clearTimeout(retry);
            retry = setTimeout(load, RETRY);
        });
        webContents.on('render-process-gone', () => load());
        // Something is not saved yet. Without this the window would just not close.
        webContents.on('will-prevent-unload', () => {
            void ask({
                message: 'Close without saving?',
                detail: 'You changed something that is not saved yet.',
                buttons: ['Keep it open', 'Do not save'],
                cancelId: 0,
            }).then(answer => {
                if (answer === 1 && !made.isDestroyed()) made.destroy();
                else asked?.(false);
                asked = null;
            });
        });
        load();
    }

    session
        .fromPartition(PARTITION)
        .setPermissionRequestHandler((contents, permission, answer) =>
            answer(['fullscreen', 'clipboard-sanitized-write'].includes(permission))
        );

    return {
        /**
         * Opens the window, or brings it to the front. While it is open this is a program like any
         * other on a Mac, with its menu and its icon in the Dock. That has to be so before the window is
         * there: otherwise the menu stays away, and the window cannot go to another desktop.
         */
        async show() {
            if (isMac && !app.dock?.isVisible()) await app.dock?.show();
            if (!alive()) open();
            else {
                if (win.isMinimized()) win.restore();
                win.show();
            }
            app.focus({ steal: true });
        },
        /** The server runs: leave the first picture, and find a server that moved to another port */
        serverRuns() {
            const base = address();
            if (alive() && base && !win.webContents.getURL().startsWith(`${base}/`)) load();
        },
        /** Resolves with false when somebody wants to save something first */
        close: () =>
            new Promise(resolve => {
                if (!alive()) return resolve(true);
                asked = resolve;
                win.close();
            }),
        /**
         * The window that a question belongs to. A question without one stops the whole program on a
         * Mac, and can be behind the window: then nothing answers any more.
         * @returns {Promise<BrowserWindow | null>}
         */
        front: () =>
            new Promise(resolve => {
                if (!alive()) return resolve(null);
                if (win.isVisible() && !win.isMinimized()) return resolve(win);
                if (win.isMinimized()) win.restore();
                const one = win;
                const late = setTimeout(() => resolve(null), 5000);
                one.once('show', () => {
                    clearTimeout(late);
                    resolve(one);
                });
                if (shown) one.show();
            }),
    };
}

module.exports = { createAdmin };
