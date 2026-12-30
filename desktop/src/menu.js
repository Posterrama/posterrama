/** The menu of the icon, as a plain description so that it can be tested without a screen. */

const STATUS = {
    starting: () => 'Posterrama is starting…',
    running: port => `Posterrama runs on port ${port}`,
    stopping: () => 'Posterrama is stopping…',
    stopped: () => 'Posterrama is stopped',
    failed: () => 'Posterrama does not start',
};

/**
 * @param {Object} now - What is the case
 * @param {string} now.state - Of the server
 * @param {number} now.port
 * @param {Array<{id: number, name: string, on: boolean}>} now.displays
 * @param {boolean} now.atLogin
 * @param {boolean} now.canStartAtLogin
 * @param {boolean} now.keepAwake
 * @param {{label: string, enabled: boolean}} now.update
 * @param {string} now.version
 * @param {Object<string, (...args: any[]) => any>} act - What each item does
 */
function buildMenu(now, act) {
    const running = now.state === 'running';
    const line = { type: 'separator' };
    return [
        { label: STATUS[now.state](now.port), enabled: false },
        ...(now.state === 'failed'
            ? [
                  { label: 'Try again', click: act.tryAgain },
                  { label: 'Show the log', click: act.showLog },
              ]
            : []),
        line,
        { label: 'Open Posterrama', enabled: now.state !== 'failed', click: act.openAdmin },
        { label: 'Open in the browser', enabled: running, click: act.openInBrowser },
        { label: 'Address for a TV…', enabled: running, click: act.showAddress },
        {
            label: 'Show posters on this computer',
            submenu: [
                ...now.displays.map(display => ({
                    label: display.name,
                    type: 'checkbox',
                    checked: display.on,
                    click: () => act.togglePosters(display.id),
                })),
                line,
                { label: 'Press Esc on a screen to stop', enabled: false },
            ],
        },
        line,
        {
            label: 'Start when the computer starts',
            type: 'checkbox',
            checked: now.atLogin,
            enabled: now.canStartAtLogin,
            click: act.toggleAtLogin,
        },
        {
            label: 'Keep the computer awake',
            type: 'checkbox',
            checked: now.keepAwake,
            click: act.toggleKeepAwake,
        },
        line,
        { label: 'Take over from another Posterrama…', click: act.takeOver },
        { label: 'Open the folder with my files', click: act.openFolder },
        line,
        { label: `Version ${now.version}`, enabled: false },
        { label: now.update.label, enabled: now.update.enabled, click: act.update },
        line,
        { label: 'Quit Posterrama', click: act.quit },
    ];
}

/** The bar at the top of a Mac while the window is open. Without it, copying and pasting do nothing. */
const macMenu = act => [
    {
        label: 'Posterrama',
        submenu: [
            { role: 'about' },
            { label: 'Check for updates…', click: act.update },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
        ],
    },
    {
        label: 'File',
        submenu: [
            { label: 'Open Posterrama', accelerator: 'Cmd+N', click: act.openAdmin },
            { label: 'Open in the browser', click: act.openInBrowser },
            { label: 'Address for a TV…', click: act.showAddress },
            { type: 'separator' },
            { role: 'close' },
        ],
    },
    { role: 'editMenu' },
    {
        label: 'View',
        submenu: [
            { role: 'reload' },
            { type: 'separator' },
            { role: 'resetZoom' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { type: 'separator' },
            { role: 'togglefullscreen' },
        ],
    },
    { role: 'windowMenu' },
    {
        role: 'help',
        submenu: [
            { label: 'Website of Posterrama', click: act.openWebsite },
            { label: 'Report a problem', click: act.report },
        ],
    },
];

module.exports = { buildMenu, macMenu };
