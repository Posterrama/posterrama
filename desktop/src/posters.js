/** Posters full screen on the displays of this computer: a window without edges on each of them. */
const { BrowserWindow, powerSaveBlocker, screen, session } = require('electron');

const RETRY = 3000;

/** The name that the system gives a display, with a number when there are more of the same */
function describeDisplays() {
    const all = screen.getAllDisplays();
    const main = screen.getPrimaryDisplay().id;
    return all.map((display, index) => {
        const name = display.label || `Display ${index + 1}`;
        const twins = all.filter(one => one.label === display.label);
        const number = twins.length > 1 && display.label ? ` ${twins.indexOf(display) + 1}` : '';
        return {
            id: display.id,
            label: display.label,
            name: `${name}${number}${display.id === main && all.length > 1 ? ' (main)' : ''}`,
            display,
        };
    });
}

/**
 * @param {Object} options
 * @param {import('./settings').Settings} options.settings
 * @param {() => string|null} options.address - Of the server, or null while it does not run
 * @param {() => void} options.changed - The menu has to be drawn again
 */
function createPosters({ settings, address, changed }) {
    /** @type {Map<number, BrowserWindow>} */
    const windows = new Map();
    let blocker = -1;

    // A display can come back with another number, but keeps its name
    const isChosen = display =>
        settings
            .get('posters')
            .some(one => one.id === display.id || (one.label && one.label === display.label));

    function keepScreenOn() {
        const needed = windows.size > 0;
        if (needed && blocker < 0) blocker = powerSaveBlocker.start('prevent-display-sleep');
        if (!needed && blocker >= 0) {
            powerSaveBlocker.stop(blocker);
            blocker = -1;
        }
    }

    function load(win) {
        const base = address();
        if (win.isDestroyed() || !base) return;
        win.loadURL(`${base}/screensaver`).catch(() => {});
    }

    function open(display) {
        const win = new BrowserWindow({
            ...display.bounds,
            title: 'Posterrama',
            frame: false,
            show: false,
            resizable: false,
            movable: false,
            minimizable: false,
            skipTaskbar: true,
            enableLargerThanScreen: true,
            hasShadow: false,
            roundedCorners: false,
            backgroundColor: '#000000',
            webPreferences: {
                partition: 'persist:posters',
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                backgroundThrottling: false,
                autoplayPolicy: 'no-user-gesture-required',
            },
        });
        windows.set(display.id, win);
        // Above the menu bar and the taskbar, also when another program is full screen
        win.setAlwaysOnTop(true, 'screen-saver');
        win.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
        });
        win.once('ready-to-show', () => {
            win.setBounds(display.bounds);
            win.show();
        });
        win.on('closed', () => {
            if (windows.get(display.id) === win) windows.delete(display.id);
            keepScreenOn();
            changed();
        });

        const { webContents } = win;
        let retry;
        const again = () => {
            clearTimeout(retry);
            retry = setTimeout(() => load(win), RETRY);
        };
        win.on('closed', () => clearTimeout(retry));
        webContents.on('did-fail-load', (event, code, text, url, isMainFrame) => {
            // -3: another page was asked for in the meantime
            if (isMainFrame && code !== -3) again();
        });
        webContents.on('render-process-gone', again);
        win.on('unresponsive', () => webContents.forcefullyCrashRenderer());
        webContents.on('dom-ready', () => {
            void webContents.insertCSS('* { cursor: none !important; }').catch(() => {});
        });
        webContents.on('before-input-event', (event, input) => {
            if (input.type === 'keyDown' && input.key === 'Escape') {
                event.preventDefault();
                set(display.id, false);
            }
        });
        // Only the pages of this Posterrama
        webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        webContents.on('will-navigate', event => {
            const base = address();
            if (!base || new URL(event.url).origin !== new URL(base).origin) event.preventDefault();
        });
        load(win);
        keepScreenOn();
    }

    /** Opens and closes windows until they are what was chosen */
    function arrange() {
        const present = describeDisplays();
        for (const [id, win] of [...windows]) {
            const found = present.find(one => one.id === id);
            if (!found || !isChosen(found)) win.destroy();
            else win.setBounds(found.display.bounds);
        }
        if (!address()) return;
        for (const one of present) if (isChosen(one) && !windows.has(one.id)) open(one.display);
    }

    function set(id, on) {
        const display = describeDisplays().find(one => one.id === id);
        if (!display) return;
        const others = settings
            .get('posters')
            .filter(one => one.id !== id && !(one.label && one.label === display.label && !on));
        settings.set('posters', on ? [...others, { id, label: display.label }] : others);
        arrange();
        changed();
    }

    session
        .fromPartition('persist:posters')
        .setPermissionRequestHandler((contents, permission, answer) => answer(false));
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed'])
        screen.on(/** @type {any} */ (event), () => {
            arrange();
            changed();
        });

    return {
        displays: () =>
            describeDisplays().map(({ id, name, display }) => ({
                id,
                name,
                on: isChosen(display),
            })),
        toggle: id => {
            const display = describeDisplays().find(one => one.id === id);
            if (display) set(id, !isChosen(display));
        },
        /** The server runs: open what was chosen, and find a server that moved to another port */
        serverRuns: () => {
            const base = address();
            for (const win of windows.values())
                if (base && !win.webContents.getURL().startsWith(`${base}/`)) load(win);
            arrange();
        },
        closeAll: () => {
            for (const win of [...windows.values()]) win.destroy();
        },
    };
}

module.exports = { createPosters };
