const fs = require('fs').promises;
const path = require('path');
const https = require('https');
const { createWriteStream } = require('fs');
const { pipeline } = require('stream');
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const AdmZip = require('adm-zip');
const dotenv = require('dotenv');
const semver = require('semver');
const logger = require('./logger');
const githubService = require('./github');
const { APP_DIR, DATA_DIR, IN_CONTAINER, IN_PROGRAM } = require('../config/paths');
const { FOLDER_MODE } = require('./privateFiles');

// The installer makes the app folder the home folder of the service user. What other programs keep
// there is not part of Posterrama: PM2, for one, has the sockets of its running daemon in .pm2.
const HOME_FOLDERS = ['.pm2', '.npm', '.cache', '.config', '.local', '.node-gyp', '.ssh', '.gnupg'];

// What belongs to the user in the app folder. Another version never replaces it. Leaving it in
// place also keeps large folders such as the image cache out of memory.
const USER_DATA = [
    'node_modules',
    'config.json',
    '.env',
    'devices.json',
    'profiles.json',
    'front-row.json',
    'front-row.prpack',
    'living-posters',
    'front-row-keys.local.json',
    'image_cache',
    'sessions',
    'logs',
    'cache',
    'media',
    'backups',
];

const EVERYBODY_MAY_WRITE = 0o666;

/** Why the files of the app are not replaced here, or null where that is fine */
function whyNotHere() {
    // The code of a container belongs to its image: whatever is changed in it is gone with the
    // next container
    if (IN_CONTAINER)
        return 'Posterrama runs in a container here, so a new version is a new image. In the folder with docker-compose.yml, run: docker compose pull && docker compose up -d. Your settings stay. If you built the image yourself, the README shows how to update it.';
    // The files of a signed program may not change: the system refuses to open it afterwards
    if (IN_PROGRAM)
        return 'Posterrama runs as a program here, and that updates as a whole. Choose "Check for a newer version" in the menu of the Posterrama icon. Your settings stay.';
    return null;
}

class AutoUpdater {
    constructor() {
        this.updateInProgress = false;
        this.updateStatus = {
            phase: 'idle',
            progress: 0,
            message: '',
            error: null,
            startTime: null,
            backupPath: null,
        };
        this.appRoot = path.resolve(__dirname, '..');
        // Store backups inside the app directory under ./backups
        this.backupDir = path.resolve(this.appRoot, 'backups');
        this.tempDir = path.resolve(this.appRoot, 'temp');
        this.statusFile = path.resolve(this.appRoot, 'logs', 'updater-status.json');
        this.deferStop = false;
        this.refusal = whyNotHere();
        // True from the moment services stop or files change: only then there is something to undo
        this.installTouched = false;
        // Whether PM2 took care of the last (re)start
        this.servicesStarted = false;
        // What a rollback has to say about packages that could not be installed again
        this.packagesProblem = null;
        this.targetUid = null;
        this.targetGid = null;
    }

    async writeStatus() {
        try {
            const dir = path.dirname(this.statusFile);
            await fs.mkdir(dir, { recursive: true });
            const payload = {
                ...this.updateStatus,
                startTime: this.updateStatus.startTime
                    ? this.updateStatus.startTime.toISOString()
                    : null,
                ts: new Date().toISOString(),
                pid: process.pid,
                version: await fs
                    .readFile(path.join(this.appRoot, 'package.json'), 'utf8')
                    .then(s => JSON.parse(s).version)
                    .catch(() => null),
            };
            await fs.writeFile(this.statusFile, JSON.stringify(payload));
        } catch (e) {
            // best effort; ignore
        }
    }

    /**
     * Get current update status
     */
    getStatus() {
        return { ...this.updateStatus };
    }

    /**
     * Status of the current or last update. The work happens in a separate process, which reports
     * through a status file.
     * @returns {Promise<{status: Object, isUpdating: boolean}>}
     */
    async readStatus() {
        if (this.updateInProgress) return { status: this.getStatus(), isUpdating: true };
        return this.readSavedStatus();
    }

    /** What the last process that updated something wrote down */
    async readSavedStatus() {
        let saved;
        try {
            saved = JSON.parse(await fs.readFile(this.statusFile, 'utf8'));
        } catch (_) {
            return { status: this.getStatus(), isUpdating: false };
        }
        const status = {
            phase: saved.phase || this.updateStatus.phase,
            progress: saved.progress ?? this.updateStatus.progress,
            message: saved.message || this.updateStatus.message,
            error: saved.error || null,
            startTime: saved.startTime || null,
            backupPath: saved.backupPath || null,
        };
        if (['idle', 'completed', 'error'].includes(status.phase)) {
            // Nobody restarted this process since: it still runs the version before
            const started = Date.now() - process.uptime() * 1000;
            if (
                status.phase === 'completed' &&
                saved.needsRestart &&
                Date.parse(saved.ts) > started
            )
                status.restartNeeded = true;
            return { status, isUpdating: false };
        }

        const isRestarting =
            status.phase === 'restarting' || (status.phase === 'rollback' && status.progress >= 90);
        if (isRestarting) {
            // The updater still checks whether the new version works, and this process may be the one
            // that was just started
            if (!this.isUpdaterGone(saved) || process.uptime() < 5) {
                return { status, isUpdating: true };
            }
            Object.assign(status, {
                phase: 'completed',
                progress: 100,
                message: saved.message || 'Restart complete',
            });
        } else if (this.isUpdaterGone(saved)) {
            Object.assign(status, {
                phase: 'error',
                error: 'The update stopped unexpectedly',
                message: `The update stopped unexpectedly during the step "${saved.phase}". See logs/updater-worker.log.`,
            });
        } else {
            return { status, isUpdating: true };
        }

        // Best-effort: remember the outcome
        try {
            await fs.writeFile(
                this.statusFile,
                JSON.stringify({ ...saved, ...status, ts: new Date().toISOString() })
            );
        } catch (_) {
            // ignore
        }
        return { status, isUpdating: false };
    }

    async pathExists(target) {
        try {
            await fs.access(target);
            return true;
        } catch (_) {
            return false;
        }
    }

    /**
     * Whether the process that wrote an unfinished status no longer exists, or has been silent for
     * longer than its slowest step can take
     */
    isUpdaterGone(saved) {
        const silentMs = Date.now() - new Date(saved.ts || 0).getTime();
        if (!(silentMs < 15 * 60 * 1000)) return true;
        if (!saved.pid) return false;
        // Written by this very process, which is not updating anything now
        if (saved.pid === process.pid) return true;
        try {
            process.kill(saved.pid, 0);
            return false;
        } catch (error) {
            return error.code === 'ESRCH';
        }
    }

    /**
     * Check if update is currently in progress
     */
    isUpdating() {
        return this.updateInProgress;
    }

    /**
     * Start automatic update process
     */
    async startUpdate(targetVersion = null, options = {}) {
        const { dryRun = false, force = false, deferStop = false } = options || {};
        if (this.refusal) throw new Error(this.refusal);
        if (this.updateInProgress) {
            throw new Error('Update already in progress');
        }

        this.updateInProgress = true;
        this.updateStatus = {
            phase: 'checking',
            progress: 5,
            message: 'Checking for updates...',
            error: null,
            startTime: new Date(),
            backupPath: null,
        };
        this.deferStop = !!deferStop;
        this.installTouched = false;
        // Detect desired file ownership before making changes
        await this.detectOwnership();
        await this.writeStatus();

        let updateInfo = null;
        try {
            logger.info('Starting automatic update process', { targetVersion });

            // Step 1: Check for updates
            updateInfo = await this.checkForUpdates(targetVersion);
            if (!updateInfo.hasUpdate && !targetVersion && !force) {
                this.updateStatus.phase = 'completed';
                this.updateStatus.progress = 100;
                this.updateStatus.message = 'No updates available';
                this.updateInProgress = false;
                return { success: true, message: 'No updates available' };
            }
            // If force is true, ensure we set latestVersion sensibly for messages
            if (force && !targetVersion) {
                // When forcing without a specific target, use the detected latestVersion
                // so messages and validations refer to it; if checkForUpdates couldn't
                // determine a newer version, treat current version as target.
                if (!updateInfo.latestVersion) {
                    const pkg = JSON.parse(
                        await fs.readFile(path.join(this.appRoot, 'package.json'), 'utf8')
                    );
                    updateInfo.latestVersion = pkg.version;
                }
                updateInfo.hasUpdate = true; // proceed through the pipeline
            }

            // Step 2: Create backup
            this.updateStatus.phase = 'backup';
            this.updateStatus.progress = 15;
            this.updateStatus.message = 'Creating backup...';
            await this.writeStatus();
            let backupPath = null;
            if (dryRun) {
                this.updateStatus.message = 'Creating backup (dry-run, no files copied)';
                await this.writeStatus();
                backupPath = path.join(this.backupDir, 'DRYRUN-NO-BACKUP-CREATED');
            } else {
                const realBackupPath = await this.createBackup();
                backupPath = realBackupPath;
            }
            this.updateStatus.backupPath = backupPath;
            await this.writeStatus();

            // Step 3: Download update
            this.updateStatus.phase = 'download';
            this.updateStatus.progress = 30;
            this.updateStatus.message = `Downloading version ${updateInfo.latestVersion}...`;
            await this.writeStatus();
            const downloadPath = dryRun
                ? path.join(this.tempDir, `dryrun-download-${Date.now()}.zip`)
                : await this.downloadUpdate(updateInfo);

            // Step 4: Validate download
            this.updateStatus.phase = 'validation';
            this.updateStatus.progress = 50;
            this.updateStatus.message = dryRun
                ? 'Validating download (dry-run)'
                : 'Validating download...';
            await this.writeStatus();
            if (!dryRun) {
                await this.validateDownload(downloadPath);
            }

            // Step 5: Stop services
            this.updateStatus.phase = 'stopping';
            this.updateStatus.progress = 60;
            this.updateStatus.message = dryRun
                ? 'Skipping stop services (dry-run)'
                : 'Stopping services...';
            await this.writeStatus();
            if (!dryRun) {
                this.installTouched = true;
                await this.stopServices();
            }

            // Step 6: Apply update
            this.updateStatus.phase = 'applying';
            this.updateStatus.progress = 75;
            this.updateStatus.message = dryRun
                ? 'Skipping apply update (dry-run)'
                : 'Applying update...';
            await this.writeStatus();
            if (!dryRun) {
                await this.applyUpdate(downloadPath);
            }

            // Step 7: Update dependencies
            this.updateStatus.phase = 'dependencies';
            this.updateStatus.progress = 85;
            this.updateStatus.message = dryRun
                ? 'Skipping dependency update (dry-run)'
                : 'Updating dependencies...';
            await this.writeStatus();
            if (!dryRun) {
                await this.updateDependencies();
            }

            // Step 7.5: Fix ownership if running as root and we detected a non-root owner
            if (!dryRun) {
                await this.fixOwnership();
            }
            // Branch for deferStop to avoid losing final status on PM2 restart
            if (this.deferStop && !dryRun) {
                // Cleanup before restart
                await this.cleanup(downloadPath);

                this.updateStatus.phase = 'restarting';
                this.updateStatus.progress = 99;
                this.updateStatus.message = 'Restarting services via PM2...';
                await this.writeStatus();

                try {
                    await this.startServices();
                } catch (_e) {
                    // best-effort
                }
                await this.confirmAppRuns(updateInfo.latestVersion);

                this.updateStatus.phase = 'completed';
                this.updateStatus.progress = 100;
                this.updateStatus.message = this.completionMessage(updateInfo.latestVersion);
                this.updateStatus.needsRestart = !this.servicesStarted;
                this.updateInProgress = false;
                await this.writeStatus();
            } else {
                // Step 8: Start services
                this.updateStatus.phase = 'starting';
                this.updateStatus.progress = 95;
                this.updateStatus.message = dryRun
                    ? 'Skipping start services (dry-run)'
                    : 'Starting services...';
                await this.writeStatus();
                if (!dryRun) {
                    await this.startServices();
                }

                // Step 9: Verify update
                this.updateStatus.phase = 'verification';
                this.updateStatus.progress = 98;
                this.updateStatus.message = dryRun
                    ? 'Simulating verification (dry-run)'
                    : 'Verifying update...';
                await this.writeStatus();
                if (!dryRun) {
                    await this.verifyUpdate(updateInfo.latestVersion);
                    await this.confirmAppRuns(updateInfo.latestVersion);
                }

                // Cleanup
                if (!dryRun) {
                    await this.cleanup(downloadPath);
                }

                this.updateStatus.phase = 'completed';
                this.updateStatus.progress = 100;
                this.updateStatus.message = dryRun
                    ? `Dry-run: simulated update to version ${updateInfo.latestVersion}`
                    : this.completionMessage(updateInfo.latestVersion);
                this.updateStatus.needsRestart = !dryRun && !this.servicesStarted;
                this.updateInProgress = false;
                await this.writeStatus();
            }

            logger.info(
                dryRun ? 'Dry-run update completed successfully' : 'Update completed successfully',
                {
                    version: updateInfo.latestVersion,
                    duration: Date.now() - this.updateStatus.startTime.getTime(),
                    dryRun,
                    deferStop: this.deferStop,
                }
            );

            return {
                success: true,
                message: dryRun
                    ? `Dry-run: simulated update to version ${updateInfo.latestVersion}`
                    : `Successfully updated to version ${updateInfo.latestVersion}`,
                version: updateInfo.latestVersion,
                backupPath,
            };
        } catch (error) {
            logger.error('Update failed', { error: error.message, stack: error.stack });

            this.updateStatus.phase = 'error';
            this.updateStatus.error = error.message;
            this.updateStatus.message = `Update failed: ${error.message}`;
            this.updateInProgress = false;
            await this.writeStatus();

            // Before the services stop nothing has changed, so there is nothing to roll back
            if (!dryRun && this.installTouched && this.updateStatus.backupPath) {
                let outcome;
                try {
                    await this.rollback({ partOfUpdate: true });
                    outcome = 'Rolled back to previous version';
                    if (this.packagesProblem) outcome += `, but ${this.packagesProblem}`;
                    if (
                        this.servicesStarted &&
                        !(await this.waitForApp(updateInfo.currentVersion))
                    ) {
                        outcome += ', but Posterrama does not answer yet: check the PM2 logs';
                    }
                } catch (rollbackError) {
                    logger.error('Rollback failed', { error: rollbackError.message });
                    outcome = 'Rollback failed - manual intervention required';
                }
                // The rollback reports its own progress: end with the reason of the failure
                this.updateStatus.phase = 'error';
                this.updateStatus.error = error.message;
                this.updateStatus.message = `Update failed: ${error.message} (${outcome})`;
                await this.writeStatus();
            }

            throw error;
        }
    }

    /**
     * Check for available updates
     */
    async checkForUpdates(targetVersion = null) {
        const packageJson = JSON.parse(
            await fs.readFile(path.join(this.appRoot, 'package.json'), 'utf8')
        );
        const currentVersion = packageJson.version;

        if (targetVersion) {
            // Ends up in a URL and a file name
            if (!semver.valid(targetVersion)) {
                throw new Error('Invalid version number');
            }
            // Manual version specification
            return {
                currentVersion,
                latestVersion: targetVersion,
                hasUpdate: semver.gt(targetVersion, currentVersion),
                updateType: semver.diff(currentVersion, targetVersion),
            };
        }

        // Use GitHub service to check for updates
        return await githubService.checkForUpdates(currentVersion);
    }

    /**
     * Create backup of current installation
     */
    async createBackup() {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupName = `posterrama-backup-${timestamp}`;
        const backupPath = path.join(this.backupDir, backupName);

        // Ensure backup directory exists
        await fs.mkdir(this.backupDir, { recursive: true });

        logger.info('Creating backup', { backupPath });

        // Copy entire application directory excluding temp files, logs, and backups (to avoid recursion)
        const excludePatterns = [
            'node_modules',
            'temp',
            'logs',
            'backups',
            '.git',
            'image_cache',
            'cache',
            'media',
            'sessions',
            'coverage',
            'screenshots',
            ...HOME_FOLDERS,
        ];

        try {
            // The settings are in it, with their tokens: only for Posterrama itself
            await fs.mkdir(backupPath, { recursive: true, mode: FOLDER_MODE });
            await this.copyDirectory(this.appRoot, backupPath, excludePatterns);
        } catch (error) {
            // Half a backup is never listed, so nothing else would clean it up
            await fs.rm(backupPath, { recursive: true, force: true }).catch(() => {});
            throw error;
        }

        // Create backup manifest
        const manifest = {
            version: JSON.parse(await fs.readFile(path.join(this.appRoot, 'package.json'), 'utf8'))
                .version,
            timestamp: new Date().toISOString(),
            backupPath,
            excludePatterns,
        };

        await fs.writeFile(
            path.join(backupPath, 'backup-manifest.json'),
            JSON.stringify(manifest, null, 2)
        );

        logger.info('Backup created successfully', { backupPath, manifest });

        // Automatically cleanup old backups (keep only 5)
        try {
            const cleanupResult = await this.cleanupOldBackups(5);
            logger.info('Automatic backup cleanup completed', cleanupResult);
        } catch (cleanupError) {
            logger.warn('Automatic backup cleanup failed', { error: cleanupError.message });
            // Don't throw - backup creation is still successful
        }

        return backupPath;
    }

    /**
     * Download update package
     */
    async downloadUpdate(updateInfo) {
        const downloadUrl =
            updateInfo.downloadUrl ||
            `https://github.com/Posterrama/posterrama/archive/refs/tags/v${updateInfo.latestVersion}.zip`;
        const filename = `posterrama-${updateInfo.latestVersion}.zip`;
        const downloadPath = path.join(this.tempDir, filename);

        // Ensure temp directory exists
        await fs.mkdir(this.tempDir, { recursive: true });

        logger.info('Downloading update', { downloadUrl, downloadPath });

        await this.downloadFile(downloadUrl, downloadPath);
        return downloadPath;
    }

    /**
     * Download a file over HTTPS, following redirects
     */
    downloadFile(url, destination, redirectsLeft = 5) {
        return new Promise((resolve, reject) => {
            const request = https.get(
                url,
                { headers: { 'User-Agent': 'Posterrama-AutoUpdater/1.0' } },
                response => {
                    const { statusCode, headers } = response;
                    if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
                        response.resume();
                        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
                        const next = new URL(headers.location, url).toString();
                        return resolve(this.downloadFile(next, destination, redirectsLeft - 1));
                    }
                    if (statusCode !== 200) {
                        response.resume();
                        return reject(new Error(`Download failed with status ${statusCode}`));
                    }
                    pipeline(response, createWriteStream(destination), error =>
                        error ? reject(error) : resolve(undefined)
                    );
                }
            );
            request.on('error', reject);
            request.setTimeout(60000, () => {
                request.destroy(new Error('Download timeout'));
            });
        });
    }

    /**
     * Stop when the downloaded release needs a newer Node.js than the one that runs it. The current
     * installation is still untouched at this point.
     */
    assertNodeVersion(downloadPath, running = process.version) {
        const entry = new AdmZip(downloadPath)
            .getEntries()
            .filter(({ entryName }) => /^([^/]+\/)?package\.json$/.test(entryName))
            .sort((a, b) => a.entryName.length - b.entryName.length)[0];
        if (!entry) return;
        const release = JSON.parse(entry.getData().toString('utf8'));
        const required = release.engines?.node;
        if (!required || !semver.validRange(required) || semver.satisfies(running, required))
            return;

        const { major, minor } = semver.minVersion(required);
        const minimum = minor ? `${major}.${minor}` : major;
        throw new Error(
            `Posterrama ${release.version} needs Node.js ${minimum} or newer, but this server runs ${running}. ` +
                'Nothing was changed and Posterrama keeps running. Upgrade Node.js first by running the ' +
                'installer again (curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | bash) ' +
                'or from https://nodejs.org/, then start the update again.'
        );
    }

    /**
     * Validate downloaded package
     */
    async validateDownload(downloadPath) {
        logger.info('Validating download', { downloadPath });

        // Check if file exists and has content
        const stats = await fs.stat(downloadPath);
        if (stats.size < 1000) {
            throw new Error('Downloaded file is too small, likely corrupted');
        }

        // Try to extract and validate structure
        try {
            const zip = new AdmZip(downloadPath);
            const entries = zip.getEntries();

            // Check for essential files
            const essentialFiles = ['package.json', 'server.js'];
            const foundFiles = entries.map(entry => entry.entryName);

            for (const file of essentialFiles) {
                const found = foundFiles.some(f => f.endsWith(file));
                if (!found) {
                    throw new Error(`Essential file ${file} not found in update package`);
                }
            }

            logger.info('Download validation successful', {
                fileSize: stats.size,
                entryCount: entries.length,
            });
        } catch (error) {
            throw new Error(`Invalid update package: ${error.message}`, { cause: error });
        }

        this.assertNodeVersion(downloadPath);
    }

    /**
     * Stop running services
     */
    async stopServices() {
        logger.info('Stopping services');

        try {
            // If deferStop is enabled, don't stop the PM2 process now to avoid killing the parent
            if (this.deferStop) {
                logger.info(
                    'Defer-stop is enabled; skipping pm2 stop to avoid killing parent process'
                );
            } else {
                // Try to stop PM2 process if running
                await execAsync('pm2 stop posterrama || true');
            }

            // Give it a moment to stop gracefully
            const config = require('../config/');
            await new Promise(resolve => setTimeout(resolve, config.getTimeout('serviceStop')));

            logger.info('Services stopped successfully');
        } catch (error) {
            logger.warn('Failed to stop services gracefully', { error: error.message });
            // Continue anyway - we'll restart later
        }
    }

    /**
     * Apply the update
     */
    async applyUpdate(downloadPath) {
        logger.info('Applying update', { downloadPath });

        const extractPath = path.join(this.tempDir, 'extracted');

        // A failed earlier attempt may have left another version here
        await fs.rm(extractPath, { recursive: true, force: true });

        // Extract the update
        const zip = new AdmZip(downloadPath);
        zip.extractAllTo(extractPath, true);
        await this.setPermissions(zip, extractPath);

        // Find the actual source directory (might be nested in a folder)
        const extracted = await fs.readdir(extractPath);
        let sourceDir = extractPath;

        if (extracted.length === 1) {
            const potentialSource = path.join(extractPath, extracted[0]);
            const stat = await fs.stat(potentialSource);
            if (stat.isDirectory()) {
                sourceDir = potentialSource;
            }
        }

        for (const item of await fs.readdir(sourceDir)) {
            if (USER_DATA.includes(item)) continue;
            const from = path.join(sourceDir, item);
            const to = path.join(this.appRoot, item);
            if ((await fs.stat(from)).isDirectory()) {
                await this.copyDirectory(from, to, ['node_modules']);
            } else {
                await fs.copyFile(from, to);
            }
        }

        logger.info('Update applied successfully');
    }

    /**
     * The zip library makes every file writable for all users of the machine and forgets which ones
     * are programs. Give the extracted files the permissions they have in the release.
     */
    async setPermissions(zip, extractPath) {
        for (const entry of zip.getEntries()) {
            if (entry.isDirectory) continue;
            const file = path.resolve(extractPath, entry.entryName);
            if (!file.startsWith(extractPath + path.sep)) continue;
            const isProgram = (entry.header.attr >>> 16) & 0o111;
            await fs.chmod(file, isProgram ? 0o755 : 0o644);
        }
    }

    /**
     * Up to version 4.9.0 an update left all files of the app writable for every user of the machine.
     * Repairs that, and only touches files with exactly those permissions.
     * @returns {Promise<number>} number of repaired files
     */
    async repairPermissions() {
        const isOpen = stats => (stats.mode & 0o777) === EVERYBODY_MAY_WRITE;
        if (process.platform === 'win32') return 0;
        if (!isOpen(await fs.lstat(path.join(this.appRoot, 'server.js')))) return 0;

        let repaired = 0;
        const visit = async (dir, skip = ['node_modules']) => {
            for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
                const target = path.join(dir, entry.name);
                if (skip.includes(entry.name) || target === DATA_DIR) continue;
                if (entry.isDirectory()) await visit(target);
                else if (entry.isFile() && isOpen(await fs.lstat(target))) {
                    try {
                        await fs.chmod(target, entry.name.endsWith('.sh') ? 0o755 : 0o644);
                        repaired++;
                    } catch (error) {
                        // A file of another user must not keep the others from being repaired
                        logger.debug('Permissions not repaired', { target, error: error.message });
                    }
                }
            }
        };
        await visit(this.appRoot, [...USER_DATA, ...HOME_FOLDERS, '.git', 'temp']);
        logger.info('Files of the app are no longer writable for every user', { repaired });
        return repaired;
    }

    /**
     * Update dependencies
     */
    async updateDependencies() {
        logger.info('Updating dependencies');

        try {
            const { stderr } = await execAsync('npm install --production', {
                cwd: this.appRoot,
                timeout: 300000, // 5 minutes timeout
            });

            if (stderr && !stderr.includes('WARN')) {
                logger.warn('npm install warnings', { stderr });
            }

            logger.info('Dependencies updated successfully');
        } catch (error) {
            throw new Error(`Failed to update dependencies: ${error.message}`, { cause: error });
        }
    }

    /**
     * Detect desired ownership based on current appRoot owner (before changes)
     */
    async detectOwnership() {
        try {
            const stat = await fs.stat(this.appRoot);
            this.targetUid = stat.uid;
            this.targetGid = stat.gid;
            logger.info('Detected target ownership', { uid: this.targetUid, gid: this.targetGid });
        } catch (e) {
            logger.warn('Failed to detect target ownership', { error: e.message });
        }
    }

    /**
     * Recursively fix ownership of app files to match detected user/group
     */
    async fixOwnership() {
        try {
            if (process.getuid && process.getuid() !== 0) {
                // Not root; cannot change ownership
                return;
            }
            if (this.targetUid == null || this.targetGid == null) return;

            // Prefer chown -R for speed
            const cmd = `chown -R ${this.targetUid}:${this.targetGid} .`;
            await execAsync(cmd, { cwd: this.appRoot });
            logger.info('Ownership fixed recursively for app directory', {
                uid: this.targetUid,
                gid: this.targetGid,
            });
        } catch (e) {
            logger.warn('Ownership fix failed', { error: e.message });
        }
    }

    /**
     * Start services
     */
    async startServices() {
        logger.info('Starting services');
        this.servicesStarted = false;

        try {
            // When deferStop is enabled, prefer a pm2 restart of the app instead of start
            const cmd = this.deferStop
                ? 'pm2 restart posterrama || pm2 start ecosystem.config.js'
                : 'pm2 start ecosystem.config.js';
            await execAsync(cmd, { cwd: this.appRoot });
            this.servicesStarted = true;

            // Give it a moment to start
            const config = require('../config/');
            await new Promise(resolve => setTimeout(resolve, config.getTimeout('serviceStart')));

            logger.info('Services started successfully');
        } catch (error) {
            logger.warn('Failed to start services automatically, manual start required', {
                error: error.message,
            });
            // Don't throw - manual restart might be needed
        }
    }

    completionMessage(version) {
        return this.servicesStarted
            ? `Successfully updated to version ${version}`
            : `Version ${version} is installed. Restart Posterrama to use it.`;
    }

    /**
     * Fail the update when PM2 restarted Posterrama but the new version does not come up
     */
    async confirmAppRuns(version) {
        // Without PM2 the restart is up to the user
        if (!this.servicesStarted) return;
        if (!(await this.waitForApp(version))) {
            throw new Error(`Version ${version} was installed but did not start`);
        }
    }

    /**
     * Wait until the server answers with the expected version
     * @returns {Promise<boolean>}
     */
    async waitForApp(version, timeoutMs = require('../config/').getTimeout('serviceHealthy')) {
        // The settings can be in a folder of their own, see config/paths.js
        const folder = DATA_DIR === APP_DIR ? this.appRoot : DATA_DIR;
        const read = file => fs.readFile(path.join(folder, file), 'utf8').catch(() => '');
        const config = JSON.parse((await read('config.json')) || '{}');
        const port = dotenv.parse(await read('.env')).SERVER_PORT || config.serverPort || 4000;

        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            try {
                const response = await fetch(`http://127.0.0.1:${port}/health`, {
                    signal: AbortSignal.timeout(5000),
                });
                if ((await response.json()).version === version) return true;
            } catch (_) {
                // Not started yet
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        return false;
    }

    /**
     * Verify the update was successful
     */
    async verifyUpdate(expectedVersion) {
        logger.info('Verifying update', { expectedVersion });

        try {
            // Check package.json version
            const packageJson = JSON.parse(
                await fs.readFile(path.join(this.appRoot, 'package.json'), 'utf8')
            );

            if (packageJson.version !== expectedVersion) {
                throw new Error(
                    `Version mismatch: expected ${expectedVersion}, got ${packageJson.version}`
                );
            }

            // Try to make a simple HTTP request to verify server is running
            // (This is optional since the server might not be auto-started)

            logger.info('Update verification successful', { version: packageJson.version });
        } catch (error) {
            throw new Error(`Update verification failed: ${error.message}`, { cause: error });
        }
    }

    /**
     * Rollback to previous version
     * @param {{partOfUpdate?: boolean}} [options] - partOfUpdate: after an update that failed, which
     *   reports how it ended itself
     */
    async rollback(options) {
        await this.beginRollback();
        await this.finishRollback(options);
    }

    /**
     * First step of a rollback: look which version to go back to, and report that it has started
     */
    async beginRollback() {
        if (this.refusal) throw new Error(this.refusal);
        if (this.updateInProgress) throw new Error('Update already in progress');
        this.updateInProgress = true;
        try {
            if (!this.updateStatus.backupPath) {
                // The update ran in another process: use the backup it made, or else the newest one
                const { status } = await this.readSavedStatus();
                const [newest] = await this.listBackups();
                const known = status.backupPath && (await this.pathExists(status.backupPath));
                const backupPath = known ? status.backupPath : newest?.path;
                if (!backupPath) {
                    throw new Error('No backup available for rollback');
                }
                this.updateStatus.backupPath = backupPath;
            }
        } catch (error) {
            this.updateInProgress = false;
            throw error;
        }
        // Inside the PM2 process itself, "pm2 stop" would end the rollback halfway
        if (process.env.pm_id !== undefined) this.deferStop = true;

        logger.info('Starting rollback', { backupPath: this.updateStatus.backupPath });

        Object.assign(this.updateStatus, {
            phase: 'rollback',
            progress: 50,
            message: 'Rolling back to previous version...',
            error: null,
            startTime: new Date(),
        });
        await this.writeStatus();
    }

    /**
     * The rollback itself, after beginRollback(). The status tells how it ended.
     * @param {{partOfUpdate?: boolean}} [options] - See rollback()
     */
    async finishRollback({ partOfUpdate = false } = {}) {
        try {
            const { backupPath } = this.updateStatus;
            await this.keepSettings(backupPath);

            // Stop services
            await this.stopServices();

            // Restore the code. The settings, screens and passwords of now stay, unless one of these
            // files is gone.
            const mine = [];
            for (const name of USER_DATA)
                if (await this.pathExists(path.join(this.appRoot, name))) mine.push(name);
            await this.copyDirectory(
                backupPath,
                this.appRoot,
                ['backup-manifest.json', ...HOME_FOLDERS],
                mine
            );
            await this.repairPermissions().catch(() => {});

            // Reinstall dependencies. The code is back, and the packages of before can still be there:
            // without internet this fails, and then Posterrama must not stay off as well.
            this.packagesProblem = null;
            let npmError = null;
            try {
                await this.updateDependencies();
            } catch (error) {
                npmError = error.message;
                logger.warn('Rollback without new packages', { error: error.message });
                this.packagesProblem =
                    'npm could not install its packages. If Posterrama does not work, run "npm install" in its folder and restart it';
            }
            const problem = this.packagesProblem ? `, but ${this.packagesProblem}` : '';

            // Recorded first: restarting may end this very process
            this.updateStatus.progress = 90;
            this.updateStatus.message = `Previous version restored${problem}`;
            await this.writeStatus();

            // Start services
            await this.startServices();

            logger.info('Rollback completed successfully');
            if (partOfUpdate) return;
            this.updateStatus.phase = 'completed';
            this.updateStatus.progress = 100;
            this.updateStatus.message = this.servicesStarted
                ? 'Rollback completed successfully'
                : 'The previous version is back. Restart Posterrama to use it.';
            if (npmError) {
                this.updateStatus.phase = 'error';
                this.updateStatus.error = npmError;
                this.updateStatus.message = `The previous version is back${problem}`;
            }
            this.updateStatus.needsRestart = !this.servicesStarted;
            await this.writeStatus();
        } catch (error) {
            logger.error('Rollback failed', { error: error.message });
            this.updateStatus.phase = 'error';
            this.updateStatus.error = error.message;
            this.updateStatus.message = `Rollback failed: ${error.message}`;
            await this.writeStatus();
            throw new Error(`Rollback failed: ${error.message}`, { cause: error });
        } finally {
            this.updateInProgress = false;
        }
    }

    /**
     * An older version can drop settings it does not know. Keep a backup of them, which can be put
     * back under System > Backups.
     */
    async keepSettings(backupPath) {
        try {
            const manifest = await fs.readFile(
                path.join(backupPath, 'backup-manifest.json'),
                'utf8'
            );
            await require('./configBackup').createBackup({
                label: `Before going back to version ${JSON.parse(manifest).version}`,
            });
        } catch (error) {
            logger.warn('No backup of the settings was made before the rollback', {
                error: error.message,
            });
        }
    }

    /**
     * Clean up temporary files
     */
    async cleanup(downloadPath = null) {
        logger.info('Cleaning up temporary files');

        try {
            if (downloadPath) {
                await fs.unlink(downloadPath);
            }

            // Clean temp directory
            const tempExists = await fs
                .access(this.tempDir)
                .then(() => true)
                .catch(() => false);
            if (tempExists) {
                await fs.rm(this.tempDir, { recursive: true, force: true });
            }

            logger.info('Cleanup completed');
        } catch (error) {
            logger.warn('Cleanup failed', { error: error.message });
            // Don't throw - this is not critical
        }
    }

    /**
     * Utility: Copy directory with exclusions. Only files and folders: a socket, pipe or device
     * cannot be copied, and a link to nothing has no content.
     * @param {string} source
     * @param {string} destination
     * @param {string[]} [exclude] - Names to leave out, at every depth
     * @param {string[]} [excludeOnTop] - Names to leave out in the folder itself
     */
    async copyDirectory(source, destination, exclude = [], excludeOnTop = []) {
        await fs.mkdir(destination, { recursive: true });

        const items = await fs.readdir(source);

        for (const item of items) {
            if (exclude.includes(item) || excludeOnTop.includes(item)) continue;

            const sourcePath = path.join(source, item);
            const destPath = path.join(destination, item);
            // The folder of the user can be inside the one of the app
            if (sourcePath === DATA_DIR || destPath === DATA_DIR) continue;

            let stats;
            try {
                stats = await fs.stat(sourcePath);
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                logger.warn('Skipped a file that is not there', { path: sourcePath });
                continue;
            }

            if (stats.isDirectory()) {
                await this.copyDirectory(sourcePath, destPath, exclude);
            } else if (stats.isFile()) {
                await fs.copyFile(sourcePath, destPath);
            } else {
                logger.debug('Skipped a special file', { path: sourcePath });
            }
        }
    }

    /**
     * Utility: Copy directory to memory (for preservation)
     */
    async copyDirectoryToMemory(dirPath) {
        const result = {};
        const items = await fs.readdir(dirPath);

        for (const item of items) {
            const itemPath = path.join(dirPath, item);
            const stats = await fs.stat(itemPath);

            if (stats.isDirectory()) {
                result[item] = {
                    type: 'directory',
                    content: await this.copyDirectoryToMemory(itemPath),
                };
            } else {
                result[item] = { type: 'file', content: await fs.readFile(itemPath) };
            }
        }

        return result;
    }

    /**
     * Utility: Restore directory from memory
     */
    async restoreDirectoryFromMemory(dirPath, data) {
        await fs.mkdir(dirPath, { recursive: true });

        for (const [name, item] of Object.entries(data)) {
            const itemPath = path.join(dirPath, name);

            if (item.type === 'directory') {
                await this.restoreDirectoryFromMemory(itemPath, item.content);
            } else {
                await fs.writeFile(itemPath, item.content);
            }
        }
    }

    /** Size of all files in a folder, without following links */
    async folderSize(dir) {
        let total = 0;
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const target = path.join(dir, entry.name);
            if (entry.isDirectory()) total += await this.folderSize(target);
            else if (entry.isFile()) total += (await fs.lstat(target)).size;
        }
        return total;
    }

    /**
     * List available backups
     * @param {Object} [options]
     * @param {boolean} [options.sizes] - Also add up the size of each backup, which takes a while
     */
    async listBackups({ sizes = false } = {}) {
        try {
            const backups = [];
            const backupExists = await fs
                .access(this.backupDir)
                .then(() => true)
                .catch(() => false);

            if (!backupExists) {
                return backups;
            }

            const items = await fs.readdir(this.backupDir);

            for (const item of items) {
                const backupPath = path.join(this.backupDir, item);
                const manifestPath = path.join(backupPath, 'backup-manifest.json');

                try {
                    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
                    const stats = await fs.stat(backupPath);

                    backups.push({
                        name: item,
                        path: backupPath,
                        version: manifest.version,
                        timestamp: manifest.timestamp,
                        ...(sizes && { size: await this.folderSize(backupPath) }),
                        created: stats.birthtime,
                    });
                } catch (error) {
                    // Skip invalid backups
                    logger.debug(`Invalid backup ${item}`, { error: error.message });
                }
            }

            return backups.sort(
                (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
            );
        } catch (error) {
            logger.error('Failed to list backups', { error: error.message });
            return [];
        }
    }

    /**
     * Delete old backups (keep only the last N backups)
     */
    async cleanupOldBackups(keepCount = 5) {
        try {
            const backups = await this.listBackups();

            if (backups.length <= keepCount) {
                return { deleted: 0, kept: backups.length };
            }

            const toDelete = backups.slice(keepCount);
            let deleted = 0;

            for (const backup of toDelete) {
                try {
                    await fs.rm(backup.path, { recursive: true, force: true });
                    deleted++;
                    logger.info(`Deleted old backup: ${backup.name}`);
                } catch (error) {
                    logger.warn(`Failed to delete backup ${backup.name}`, { error: error.message });
                }
            }

            return { deleted, kept: backups.length - deleted };
        } catch (error) {
            logger.error('Failed to cleanup old backups', { error: error.message });
            return { deleted: 0, kept: 0 };
        }
    }
}

module.exports = new AutoUpdater();
