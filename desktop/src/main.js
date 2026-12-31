/**
 * Posterrama as a program for macOS and Windows: an icon in the menu bar or the tray that runs the
 * server. The server is a process of its own, so that no window here can take it down.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    app,
    BrowserWindow,
    clipboard,
    dialog,
    ipcMain,
    Menu,
    nativeImage,
    nativeTheme,
    powerMonitor,
    powerSaveBlocker,
    shell,
    Tray,
} = require('electron');
const { homeAddresses } = require('./address');
const { createAdmin } = require('./admin-window');
const data = require('./data-folder');
const { explain } = require('./explain');
const { buildMenu, macMenu } = require('./menu');
const { findPort, portNews } = require('./ports');
const { ServerKeeper } = require('./server-keeper');
const { Settings } = require('./settings');
const { RESULT } = require('./take-over');
const { PAGE: DOWNLOAD, createUpdates } = require('./updates');

const isMac = process.platform === 'darwin';
const serverDir = app.isPackaged
    ? path.join(process.resourcesPath, 'server')
    : path.join(__dirname, '..', '..');
const { version } = require(path.join(serverDir, 'package.json'));

// Data is of the server, Program of the windows here. Not in the roaming folder of Windows: that
// is copied over the network at some companies, and posters are large.
const home =
    process.env.POSTERRAMA_PROGRAM_DIR ||
    path.join(
        (!isMac && process.env.LOCALAPPDATA) || app.getPath('appData'),
        app.isPackaged ? 'Posterrama' : 'Posterrama development'
    );
const dataDir = path.join(home, 'Data');
app.setPath('userData', path.join(home, 'Program'));
app.setName('Posterrama');

const AT_LOGIN = '--at-login';
const logFile = path.join(dataDir, 'logs', 'program.log');

// For tests: every question and page goes to the log, and nothing appears on the screen of
// somebody who is busy with something else. A question gets the answer that changes nothing.
const quiet = process.env.POSTERRAMA_PROGRAM_QUIET === 'true';
function note(text) {
    keeper.keep(`--- ${text}\n`);
}
const browse = url => (quiet ? note(`page: ${url}`) : shell.openExternal(url));
const openFile = file => (quiet ? note(`opened: ${file}`) : shell.openPath(file));

/** @type {Tray} */
let tray;
/** @type {BrowserWindow | null} */
let addressWindow = null;
let quitting = false;
let leaving = false; // The computer shuts down, so nothing may wait
let awake = -1;
let posters;
let admin;
let updates;
let settings;
let portTaken = 0; // The port that another program had at the last start

const keeper = new ServerKeeper({
    // The program itself is a complete Node.js in this role
    command: process.execPath,
    args: [path.join(serverDir, 'server.js')],
    dataDir,
    logFile,
    env: { ELECTRON_RUN_AS_NODE: '1' },
    choosePort: async () => {
        const wanted = data.wantedPort(dataDir);
        const port = await findPort(wanted);
        portTaken = port === wanted ? 0 : wanted;
        if (port !== wanted) data.writeFirstSettings(dataDir, serverDir, port);
        return port;
    },
});

/** A dialog that belongs to the window when that is open */
async function inFront(kind, options) {
    const parent = await admin?.front();
    app.focus({ steal: true });
    return parent && !parent.isDestroyed() ? dialog[kind](parent, options) : dialog[kind](options);
}

/** A question or message; the answer is the number of the button */
async function ask({ message, detail = '', buttons = ['OK'], type = 'none', cancelId }) {
    if (quiet) {
        note(
            `question: ${[message, detail, buttons.join(' / ')].join(' | ').replace(/\n+/g, ' ')}`
        );
        return cancelId ?? buttons.length - 1;
    }
    const { response } = await inFront('showMessageBox', {
        type: /** @type {any} */ (type),
        title: 'Posterrama',
        message,
        detail,
        buttons,
        defaultId: 0,
        cancelId: cancelId ?? buttons.length - 1,
        noLink: true,
        icon: isMac ? undefined : nativeImage.createFromPath(asset('icon.png')),
    });
    return response;
}

const asset = name => path.join(__dirname, '..', 'assets', name);

function drawMenu() {
    if (!tray || tray.isDestroyed()) return;
    const login = loginItem();
    const menu = Menu.buildFromTemplate(
        /** @type {any} */ (
            buildMenu(
                {
                    state: keeper.state,
                    port: keeper.port,
                    displays: posters.displays(),
                    atLogin: login,
                    canStartAtLogin: app.isPackaged,
                    keepAwake: settings.get('keepAwake'),
                    update: updates.item,
                    version,
                },
                {
                    tryAgain: () => void keeper.start(),
                    showLog: () => void openFile(logFile),
                    openAdmin,
                    openInBrowser,
                    showAddress,
                    togglePosters: id => posters.toggle(id),
                    toggleAtLogin,
                    toggleKeepAwake: () => {
                        settings.set('keepAwake', !settings.get('keepAwake'));
                        stayAwake();
                        drawMenu();
                    },
                    takeOver: () => void takeOver(),
                    openFolder: () => void openFile(dataDir),
                    update: () => void updates.check(),
                    quit: () => app.quit(),
                }
            )
        )
    );
    tray.setContextMenu(menu);
    tray.setToolTip(keeper.state === 'running' ? `Posterrama, port ${keeper.port}` : 'Posterrama');
}

const loginOptions = () => (isMac ? {} : { args: [AT_LOGIN] });
const loginItem = () => app.isPackaged && app.getLoginItemSettings(loginOptions()).openAtLogin;

function toggleAtLogin() {
    const wanted = !loginItem();
    app.setLoginItemSettings({ openAtLogin: wanted, ...loginOptions() });
    if (wanted && !loginItem())
        void ask({
            message: 'The computer did not accept this yet',
            detail: isMac
                ? 'Allow Posterrama in System Settings, under General, Login Items. Posterrama has to be in the Applications folder for this.'
                : 'Allow Posterrama in the settings of Windows, under Apps, Startup.',
        });
    drawMenu();
}

const startedAtLogin = () =>
    isMac ? app.getLoginItemSettings().wasOpenedAtLogin : process.argv.includes(AT_LOGIN);

function stayAwake() {
    const wanted = settings.get('keepAwake') && keeper.state === 'running';
    if (wanted && awake < 0) awake = powerSaveBlocker.start('prevent-app-suspension');
    if (!wanted && awake >= 0) {
        powerSaveBlocker.stop(awake);
        awake = -1;
    }
}

/** The window with all of Posterrama in it; while the server still starts it says so */
function openAdmin() {
    if (quiet) return note('window: admin');
    void admin?.show();
}

function openInBrowser() {
    if (keeper.state === 'running') void browse(`${keeper.address}/admin`);
}

const tvAddress = () => {
    const [address] = homeAddresses(os.networkInterfaces());
    return address ? `http://${address}:${keeper.port}` : '';
};

/** The address in large letters, and as a QR code for a phone or tablet */
async function showAddress() {
    if (quiet) return note('window: address');
    const [first, ...others] = homeAddresses(os.networkInterfaces()).map(
        address => `http://${address}:${keeper.port}`
    );
    const QRCode = require(path.join(serverDir, 'node_modules', 'qrcode'));
    const picture = first
        ? await QRCode.toDataURL(first, { margin: 2, width: 480, errorCorrectionLevel: 'M' })
        : '';
    if (!addressWindow || addressWindow.isDestroyed()) {
        addressWindow = new BrowserWindow({
            width: 460,
            height: 640,
            useContentSize: true,
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            show: false,
            title: 'Posterrama on a TV',
            icon: isMac ? undefined : asset('icon.png'),
            backgroundColor: nativeTheme.shouldUseDarkColors ? '#0c0a09' : '#ffffff',
            webPreferences: {
                preload: path.join(__dirname, 'pages', 'address-preload.js'),
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
            },
        });
        addressWindow.removeMenu();
        addressWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        addressWindow.webContents.on('will-navigate', event => event.preventDefault());
        addressWindow.on('closed', () => (addressWindow = null));
    }
    const query = { address: first || '', others: others.join(' '), picture };
    ipcMain.removeHandler('address');
    ipcMain.handle('address', () => query);
    ipcMain.removeHandler('copy-address');
    ipcMain.handle('copy-address', () => clipboard.writeText(first || ''));
    await addressWindow.loadFile(path.join(__dirname, 'pages', 'address.html'));
    app.focus({ steal: true });
    addressWindow?.show();
}

/** Settings of another Posterrama. The server stands still while its files are replaced. */
async function takeOver({ first = false } = {}) {
    if (quiet) return false;
    const { canceled, filePaths } = await inFront('showOpenDialog', {
        title: 'Take over from another Posterrama',
        message:
            'Choose the folder of the other Posterrama, or one of its backups (backups/config)',
        buttonLabel: 'Take over',
        properties: ['openDirectory', 'showHiddenFiles'],
    });
    if (canceled || !filePaths[0]) return false;
    if (!first) {
        const sure = await ask({
            message: 'Take over these settings?',
            detail: 'They replace the settings, the screens and the login of this Posterrama. What you have now is kept as a backup, which you can put back in the admin.',
            buttons: ['Take over', 'Cancel'],
        });
        if (sure !== 0) return false;
    }
    await keeper.stop();
    const answer = await new Promise(resolve => {
        execFile(
            process.execPath,
            [workerFile('take-over.js'), serverDir, filePaths[0]],
            {
                env: {
                    ...process.env,
                    ELECTRON_RUN_AS_NODE: '1',
                    NODE_ENV: 'production',
                    POSTERRAMA_DATA_DIR: dataDir,
                    POSTERRAMA_IN_PROGRAM: 'true',
                },
                cwd: home,
                windowsHide: true,
            },
            (error, stdout) => {
                const line = String(stdout).split(RESULT)[1];
                try {
                    resolve(JSON.parse(line.split('\n')[0]));
                } catch (_) {
                    resolve({ error: error?.message || 'No answer' });
                }
            }
        );
    });
    if (answer.error)
        await ask({
            type: 'warning',
            message: 'The settings were not taken over',
            detail: `${answer.error}\n\nNothing has changed.`,
        });
    if (!first) await keeper.start();
    if (!answer.error && !first) openAdmin();
    return !answer.error;
}

/** A process outside the packed program cannot always read inside it, so this one is left unpacked */
const workerFile = name =>
    path.join(__dirname, name).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

/** What there is to say about another port */
async function afterStart() {
    const port = keeper.port;
    const wanted = data.wantedPort(dataDir);
    const before = settings.get('awayOn');
    const news = portNews({ port, wanted, taken: portTaken, wasAway: !!before });
    const away = port === wanted ? 0 : port;
    if (away !== before) settings.set('awayOn', away);
    // Once is enough for as long as it stays the same
    if (!news || (away && away === before)) return;
    await ask({
        message: `Posterrama uses port ${port}`,
        detail: [news, tvAddress() && `The address for a TV is now ${tvAddress()}`]
            .filter(Boolean)
            .join('\n\n'),
    });
}

async function explainFailure() {
    const { text, action } = explain(keeper.lastAttempt());
    const choices = [
        ...(action === 'download' ? [['Download it again', () => browse(DOWNLOAD)]] : []),
        ...(action === 'folder' ? [['Open the folder', () => openFile(dataDir)]] : []),
        ['Try again', () => keeper.start()],
        ['Show the log', () => openFile(logFile)],
        ['Close', () => admin.close()],
    ];
    const choice = await ask({
        type: 'warning',
        message: 'Posterrama does not start',
        detail: `${text}\n\nYour settings are still there.`,
        buttons: choices.map(([label]) => String(label)),
    });
    await /** @type {Function} */ (choices[choice][1])();
}

/** Opened from the download itself, it would be gone after a restart and could not be updated */
async function offerToMove() {
    if (!isMac || !app.isPackaged || app.isInApplicationsFolder()) return false;
    if (!/^\/Volumes\/|\/AppTranslocation\//.test(app.getAppPath())) return false;
    const answer = await ask({
        message: 'Put Posterrama in the Applications folder?',
        detail: 'Then it stays on this Mac after you remove the download.',
        buttons: ['Move it', 'Not now'],
    });
    if (answer !== 0) return false;
    try {
        return app.moveToApplicationsFolder();
    } catch (error) {
        await ask({
            type: 'warning',
            message: 'Posterrama could not be moved',
            detail: 'Drag it to the Applications folder yourself.',
        });
        return false;
    }
}

let saidNotKept = false;
/** Once is enough: every next choice would say the same */
function notKept(error) {
    note(`not saved: ${error.message}`);
    if (saidNotKept) return;
    saidNotKept = true;
    void ask({
        type: 'warning',
        message: 'Posterrama could not save your choice',
        detail: `${/ENOSPC/.test(error.message) ? 'The disk of this computer is full. Make some room.' : 'Posterrama may not write in the folder with its settings.'}\n\nIt works until you close the program.`,
    });
}

async function begin() {
    settings = new Settings(path.join(home, 'program.json'), notKept);
    if (await offerToMove()) return;
    fs.mkdirSync(dataDir, { recursive: true });

    posters = require('./posters').createPosters({
        settings,
        address: () => (keeper.state === 'running' && !quiet ? keeper.address : null),
        changed: drawMenu,
    });
    admin = createAdmin({
        settings,
        address: () => (keeper.state === 'running' ? keeper.address : null),
        browse,
        ask,
        icon: isMac ? undefined : asset('icon.png'),
    });
    if (isMac)
        Menu.setApplicationMenu(
            Menu.buildFromTemplate(
                /** @type {any} */ (
                    macMenu({
                        openAdmin,
                        openInBrowser,
                        showAddress,
                        update: () => void updates.check(),
                        openWebsite: () => void browse('https://posterrama.app'),
                        report: () =>
                            void browse(
                                'https://github.com/Posterrama/posterrama/issues/new/choose'
                            ),
                    })
                )
            )
        );
    const { posterrama = {} } = require('../package.json');
    updates = createUpdates({
        updater: require('electron-updater').autoUpdater,
        version,
        canInstall: app.isPackaged && (!isMac || !!posterrama.signed),
        ask,
        openPage: browse,
        beforeInstall: async () => {
            if (!(await admin.close())) throw new Error('Something is not saved yet.');
            quitting = true;
            posters.closeAll();
            await keeper.stop();
        },
        notInstalled: () => {
            quitting = false;
            void keeper.start();
        },
        changed: drawMenu,
    });

    const icon = nativeImage.createFromPath(asset(isMac ? 'trayTemplate.png' : 'tray.png'));
    tray = new Tray(icon);
    // On Windows a normal click opens the program, and the right button the menu
    if (!isMac) tray.on('click', openAdmin);
    drawMenu();

    keeper.on('state', state => {
        stayAwake();
        drawMenu();
        if (state !== 'running') return;
        posters.serverRuns();
        admin.serverRuns();
        void afterStart();
    });
    keeper.on('failed', () => void explainFailure());

    if (!settings.get('welcomed') && data.isEmpty(dataDir)) {
        const choice = await ask({
            message: 'Welcome to Posterrama',
            detail: 'Close the window and your screens go on: Posterrama stays in the menu bar or the tray.\n\nHave you used Posterrama on another computer? Then you can take over its settings and screens.'.replace(
                'the menu bar or the tray',
                isMac ? 'the menu bar' : 'the tray next to the clock'
            ),
            buttons: ['Start fresh', 'Take over settings…'],
            cancelId: 0,
        });
        if (choice === 1) await takeOver({ first: true });
    }
    settings.set('welcomed', true);
    // Who opens a program wants to see it. Together with the computer it starts out of sight.
    if (!startedAtLogin()) openAdmin();
    else if (isMac) app.dock?.hide();
    await keeper.start();
    if (app.isPackaged) updates.everyDay();
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    // Somebody opens it again, or clicks on it in the Dock
    app.on('second-instance', openAdmin);
    app.on('activate', openAdmin);
    // The icon stays when the last window is closed
    app.on('window-all-closed', () => {});
    app.on('before-quit', event => {
        // Without waiting, the server notices by itself that this program is gone
        if (quitting || leaving) return;
        event.preventDefault();
        quitting = true;
        void (async () => {
            // Something in the window can still have to be saved
            if (admin && !(await admin.close())) return void (quitting = false);
            posters?.closeAll();
            await keeper.stop();
        })()
            .catch(() => {})
            .finally(() => quitting && app.quit());
    });
    void app.whenReady().then(() => {
        powerMonitor.on('shutdown', () => (leaving = true));
        return begin();
    });
}
