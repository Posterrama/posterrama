/**
 * Newer versions of the program as a whole. The system only accepts an automatic update of a signed
 * program on macOS; without a signature this opens the page with the download.
 */

const DAY = 24 * 60 * 60 * 1000;
const PAGE = 'https://github.com/Posterrama/posterrama/releases/latest';
const LOOK = 'Check for a newer version…';

/** A release without a program for this system has no description of it either */
const hasNoProgram = error =>
    error?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' ||
    error?.code === 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' ||
    /Cannot find (channel|latest)|No published versions/i.test(String(error?.message));

/**
 * @param {Object} options
 * @param {any} options.updater - autoUpdater of electron-updater
 * @param {string} options.version - Of this program
 * @param {boolean} options.canInstall - Whether the system accepts an update from the program itself
 * @param {(question: {message: string, detail?: string, buttons: string[]}) => Promise<number>} options.ask
 * @param {(url: string) => any} options.openPage
 * @param {() => Promise<any>} options.beforeInstall - Stops the server
 * @param {() => any} options.notInstalled - Starts it again
 * @param {() => void} options.changed - The menu has to be drawn again
 */
function createUpdates({
    updater,
    version,
    canInstall,
    ask,
    openPage,
    beforeInstall,
    notInstalled,
    changed,
}) {
    /** @type {{label: string, enabled: boolean}} */
    let item = { label: LOOK, enabled: true };
    let busy = false;

    // The answers below say what went wrong; there is no window for a log
    updater.logger = null;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.on('download-progress', ({ percent }) =>
        show(`Downloading the new version: ${Math.round(percent)}%`, false)
    );
    // Without a listener this event is an error that nobody caught; the calls below report it
    updater.on('error', () => {});

    function show(label, enabled = true) {
        if (item.label === label && item.enabled === enabled) return;
        item = { label, enabled };
        changed();
    }

    /** @returns {Promise<string|null>} The newer version */
    async function look() {
        try {
            const found = await updater.checkForUpdates();
            return found?.isUpdateAvailable ? found.updateInfo.version : null;
        } catch (error) {
            if (hasNoProgram(error)) return null;
            throw error;
        }
    }

    async function install(newer) {
        const answer = await ask({
            message: `Posterrama ${newer} is here`,
            detail: canInstall
                ? `You use ${version}. Your settings, screens and posters stay. Screens lose their connection for a moment while Posterrama restarts.`
                : `You use ${version}. Download the new version and put it in the place of the old one. Your settings, screens and posters stay.`,
            buttons: [canInstall ? 'Install' : 'Open the download page', 'Later'],
        });
        if (answer !== 0) return show(`Install version ${newer}…`);
        if (!canInstall) {
            show(`Install version ${newer}…`);
            return openPage(PAGE);
        }
        show('Downloading the new version…', false);
        await updater.downloadUpdate();
        await beforeInstall();
        try {
            updater.quitAndInstall(true, true);
        } catch (error) {
            notInstalled();
            throw error;
        }
    }

    /** From the menu */
    async function check() {
        if (busy) return;
        busy = true;
        show('Looking for a newer version…', false);
        try {
            const newer = await look();
            if (newer) return await install(newer);
            show(LOOK);
            await ask({
                message: 'You have the latest version',
                detail: `This is Posterrama ${version}.`,
                buttons: ['OK'],
            });
        } catch (error) {
            show(LOOK);
            const choice = await ask({
                message: 'The new version could not be fetched',
                detail: `Try again later, or download it yourself.\n\n${String(error?.message || error).slice(0, 300)}`,
                buttons: ['Open the download page', 'Close'],
            });
            if (choice === 0) openPage(PAGE);
        } finally {
            busy = false;
        }
    }

    /** By itself: only changes the menu, never asks anything */
    async function quietly() {
        if (busy) return;
        busy = true;
        try {
            const newer = await look();
            if (newer) show(`Install version ${newer}…`);
        } catch (_) {
            // Tomorrow again
        } finally {
            busy = false;
        }
    }

    return {
        check,
        quietly,
        get item() {
            return item;
        },
        everyDay() {
            void quietly();
            return setInterval(quietly, DAY);
        },
    };
}

module.exports = { createUpdates, LOOK, PAGE };
