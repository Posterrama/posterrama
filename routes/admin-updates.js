/**
 * New versions: what GitHub has, installing one and going back
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { nodeUpgrade } = require('../lib/check-node-version');
const env = require('../config/environment');
const { APP_DIR, IN_CONTAINER, IN_PROGRAM } = require('../config/paths');
const githubService = require('../utils/github');
const logger = require('../utils/logger');
const autoUpdater = require('../utils/updater');

const fsp = fs.promises;

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @returns {express.Router} Router
 */
module.exports = function createAdminUpdatesRouter({ isAuthenticated, asyncHandler, isDebug }) {
    const router = express.Router();
    // From the request until the updater has ended. It only reports its status after a moment, and a
    // second updater in that time would work in the same folders.
    let updaterStarted = false;

    // A container and the programs have a Node.js of their own, which comes with every new version
    const here = {
        container: IN_CONTAINER,
        program: IN_PROGRAM,
        nodeUpgrade: IN_CONTAINER || IN_PROGRAM ? undefined : nodeUpgrade(),
    };

    /**
     * @swagger
     * /api/admin/update-check:
     *   get:
     *     summary: Check for application updates
     *     description: >
     *       Checks the current version against the latest GitHub release
     *       and determines if an update is available. Returns detailed
     *       version information and release notes. When GitHub does not answer, "error" says so
     *       and it is not asked again for 15 minutes.
     *     tags: ['Auto-Update']
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - in: query
     *         name: again
     *         schema:
     *           type: string
     *           enum: ['1']
     *         description: Ask GitHub even if it did not answer a moment ago
     *     responses:
     *       200:
     *         description: Update check completed successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 currentVersion:
     *                   type: string
     *                   example: "3.0.0"
     *                 latestVersion:
     *                   type: string
     *                   example: "3.0.0"
     *                 hasUpdate:
     *                   type: boolean
     *                   example: true
     *                 updateType:
     *                   type: string
     *                   nullable: true
     *                   example: "minor"
     *                 releaseUrl:
     *                   type: string
     *                   example: "https://github.com/Posterrama/posterrama/releases/tag/v3.0.0"
     *                 downloadUrl:
     *                   type: string
     *                   example: "https://github.com/Posterrama/posterrama/archive/v3.0.0.tar.gz"
     *                 releaseNotes:
     *                   type: string
     *                   example: "### New Features\n- Added GitHub integration"
     *                 publishedAt:
     *                   type: string
     *                   example: "2025-08-15T20:00:00Z"
     *                 releaseName:
     *                   type: string
     *                   example: "Version 3.0.0"
     *                 container:
     *                   type: boolean
     *                   description: Posterrama runs in a container, where an update is a new image
     *                   example: false
     *                 program:
     *                   type: boolean
     *                   description: Posterrama runs as a program for macOS or Windows, which updates as a whole
     *                   example: false
     *                 nodeUpgrade:
     *                   type: object
     *                   description: Only when the next versions of Posterrama need a newer Node.js
     *                   properties:
     *                     version:
     *                       type: string
     *                       example: "22.13.0"
     *                     needed:
     *                       type: integer
     *                       example: 24
     *                     installer:
     *                       type: boolean
     *                       description: Running the installer again upgrades it
     *                 error:
     *                   type: string
     *                   description: Only when GitHub could not be asked
     */
    router.get(
        '/api/admin/update-check',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                // Read current version from package.json
                const packagePath = path.join(APP_DIR, 'package.json');
                let currentVersion = 'Unknown';

                try {
                    const packageData = JSON.parse(await fsp.readFile(packagePath, 'utf8'));
                    currentVersion = packageData.version || 'Unknown';
                } catch (e) {
                    logger.warn('Could not read package.json for version info', {
                        error: e.message,
                    });
                }

                // Check for updates using GitHub service
                const updateInfo = await githubService.checkForUpdates(currentVersion, {
                    again: req.query.again === '1',
                });

                if (isDebug) {
                    logger.debug('[Admin API] Update check completed:', {
                        current: updateInfo.currentVersion,
                        latest: updateInfo.latestVersion,
                        hasUpdate: updateInfo.hasUpdate,
                        updateType: updateInfo.updateType,
                    });
                }

                res.json({ ...updateInfo, ...here });
            } catch (error) {
                logger.debug('Failed to check for updates', { error: error.message });

                // Fallback response when GitHub is unavailable
                try {
                    const packagePath = path.join(APP_DIR, 'package.json');
                    const packageData = JSON.parse(await fsp.readFile(packagePath, 'utf8'));
                    const currentVersion = packageData.version || 'Unknown';

                    res.json({
                        currentVersion,
                        latestVersion: currentVersion,
                        hasUpdate: false,
                        updateType: null,
                        releaseUrl: null,
                        downloadUrl: null,
                        releaseNotes: null,
                        publishedAt: null,
                        releaseName: null,
                        ...here,
                        error: 'Could not connect to GitHub to check for updates',
                    });
                } catch (fallbackError) {
                    res.status(500).json({
                        error: 'Failed to check for updates and could not read current version',
                    });
                }
            }
        })
    );

    /**
     * @swagger
     * /api/admin/github/releases:
     *   get:
     *     summary: Get recent GitHub releases
     *     description: >
     *       Fetches recent releases from the GitHub repository.
     *       Useful for displaying a changelog or release history.
     *     tags: ['GitHub Integration']
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - in: query
     *         name: limit
     *         schema:
     *           type: integer
     *           default: 5
     *           minimum: 1
     *           maximum: 20
     *         description: Maximum number of releases to fetch
     *     responses:
     *       200:
     *         description: List of recent releases
     *         content:
     *           application/json:
     *             schema:
     *               type: array
     *               items:
     *                 type: object
     *                 properties:
     *                   tag_name:
     *                     type: string
     *                   name:
     *                     type: string
     *                   body:
     *                     type: string
     *                   published_at:
     *                     type: string
     *                   html_url:
     *                     type: string
     */
    router.get(
        '/api/admin/github/releases',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                const limitRaw = req.query.limit;
                const limitStr = Array.isArray(limitRaw)
                    ? String(limitRaw[0] ?? '')
                    : String(limitRaw ?? '');
                const limit = Math.min(Math.max(parseInt(limitStr, 10) || 5, 1), 20);
                const releases = await githubService.getReleases(limit);

                // Return simplified release data
                const simplifiedReleases = releases.map(release => ({
                    tagName: release.tag_name,
                    name: release.name || release.tag_name,
                    body: release.body || '',
                    publishedAt: release.published_at,
                    url: release.html_url,
                    prerelease: release.prerelease,
                    draft: release.draft,
                }));

                res.json(simplifiedReleases);
            } catch (error) {
                logger.error('Failed to fetch GitHub releases', { error: error.message });
                res.status(500).json({ error: 'Failed to fetch releases from GitHub' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/github/repository:
     *   get:
     *     summary: Get repository information
     *     description: >
     *       Fetches general information about the GitHub repository,
     *       including stars, forks, and other metadata.
     *     tags: ['GitHub Integration']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Repository information
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 name:
     *                   type: string
     *                 fullName:
     *                   type: string
     *                 description:
     *                   type: string
     *                 url:
     *                   type: string
     *                 stars:
     *                   type: integer
     *                 forks:
     *                   type: integer
     *                 issues:
     *                   type: integer
     *                 language:
     *                   type: string
     *                 license:
     *                   type: string
     */
    router.get(
        '/api/admin/github/repository',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                const repoInfo = await githubService.getRepositoryInfo();
                res.json(repoInfo);
            } catch (error) {
                logger.error('Failed to fetch repository information', { error: error.message });
                res.status(500).json({
                    error: 'Failed to fetch repository information from GitHub',
                });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/github/clear-cache:
     *   post:
     *     summary: Clear GitHub API cache
     *     description: >
     *       Clears the internal cache for GitHub API responses.
     *       This forces fresh data to be fetched on the next request.
     *     tags: ['GitHub Integration']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Cache cleared successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 message:
     *                   type: string
     *                   example: "GitHub cache cleared successfully"
     */
    router.post(
        '/api/admin/github/clear-cache',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                githubService.clearCache();
                logger.info('GitHub API cache cleared by admin user');
                res.json({ message: 'GitHub cache cleared successfully' });
            } catch (error) {
                logger.error('Failed to clear GitHub cache', { error: error.message });
                res.status(500).json({ error: 'Failed to clear GitHub cache' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/update/start:
     *   post:
     *     summary: Start automatic update process
     *     description: >
     *       Initiates the automatic update process. This will download the latest
     *       version, create a backup, and update the application. The process
     *       includes rollback capability in case of failure.
     *     tags: ['Auto-Update']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               version:
     *                 type: string
     *                 description: Specific version to update to (optional)
     *                 example: "3.0.0"
     *               force:
     *                 type: boolean
     *                 description: Force update even if already on latest version
     *                 default: false
     *               dryRun:
     *                 type: boolean
     *                 description: Simulate update phases without changing files or services
     *                 default: false
     *     responses:
     *       200:
     *         description: Update process started successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *                 updateId:
     *                   type: string
     *       400:
     *         description: Update already in progress or invalid request
     *       409:
     *         description: Posterrama runs in a container or as a program, which are updated as a whole
     *       500:
     *         description: Failed to start update process
     */
    router.post(
        '/api/admin/update/start',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            try {
                // Accept both `version` and legacy `targetVersion` from the frontend
                const requestedVersion = req.body?.version || req.body?.targetVersion || null;
                const { force, dryRun = false } = req.body || {};
                if (requestedVersion && !require('semver').valid(String(requestedVersion))) {
                    return res.status(400).json({ error: 'Invalid version' });
                }

                if (autoUpdater.refusal)
                    return res.status(409).json({ error: autoUpdater.refusal });

                if (updaterStarted) {
                    return res.status(400).json({ error: 'Update already in progress' });
                }
                updaterStarted = true;

                // The update runs in another process, so ask the status it reports
                if ((await autoUpdater.readStatus()).isUpdating) {
                    updaterStarted = false;
                    return res.status(400).json({ error: 'Update already in progress' });
                }

                logger.info('Update process initiated by admin', {
                    version: requestedVersion,
                    force,
                    user: /** @type {any} */ (req).user?.username,
                });

                // Prepare runner details
                const path = require('path');
                const runner = path.resolve(APP_DIR, 'utils', 'update-runner.js');
                const appRoot = path.resolve(APP_DIR);

                // Start updater via a detached Node process first to avoid PM2 side-effects
                try {
                    const { spawn } = require('child_process');
                    const underPM2 = env.pm2.isEnabled();
                    const args = [
                        runner,
                        requestedVersion ? '--version' : '',
                        requestedVersion ? String(requestedVersion) : '',
                        dryRun ? '--dry-run' : '',
                        force ? '--force' : '',
                        underPM2 ? '--defer-stop' : '',
                    ].filter(Boolean);
                    const child = spawn(process.execPath, args, {
                        cwd: appRoot,
                        detached: true,
                        stdio: 'ignore',
                    });
                    child.once('exit', () => (updaterStarted = false));
                    child.once('error', error => {
                        updaterStarted = false;
                        logger.error('The updater process did not start', { error: error.message });
                    });
                    child.unref();
                    logger.info('Updater process started via detached spawn', {
                        runner,
                        requestedVersion,
                        dryRun,
                        force,
                        deferStop: underPM2,
                    });
                } catch (spawnError) {
                    updaterStarted = false;
                    logger.error('Failed to start updater process (detached spawn)', {
                        error: spawnError.message,
                    });
                    return res.status(500).json({ error: 'Failed to start updater process' });
                }

                // Respond immediately so the client isn't impacted when services stop
                res.json({
                    success: true,
                    message: dryRun ? 'Dry-run update started' : 'Update process started',
                    updateId: Date.now().toString(),
                });
            } catch (error) {
                updaterStarted = false;
                logger.error('Failed to start update process', { error: error.message });
                res.status(500).json({ error: 'Failed to start update process' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/update/status:
     *   get:
     *     summary: Get update process status
     *     description: >
     *       Returns the current status of any ongoing update process,
     *       including progress, current phase, and any errors.
     *     tags: ['Auto-Update']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Update status information
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 phase:
     *                   type: string
     *                   enum: [idle, checking, backup, download, validation, stopping, applying, dependencies, starting, verification, completed, error, rollback]
     *                 progress:
     *                   type: integer
     *                   minimum: 0
     *                   maximum: 100
     *                 message:
     *                   type: string
     *                 error:
     *                   type: string
     *                   nullable: true
     *                 startTime:
     *                   type: string
     *                   format: date-time
     *                   nullable: true
     *                 backupPath:
     *                   type: string
     *                   nullable: true
     *                 isUpdating:
     *                   type: boolean
     *                 restartNeeded:
     *                   type: boolean
     *                   description: Only there, and true, when another version was installed and Posterrama has not been restarted since
     */
    router.get(
        '/api/admin/update/status',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                const { status, isUpdating } = await autoUpdater.readStatus();

                res.json({ ...status, isUpdating });
            } catch (error) {
                logger.error('Failed to get update status', { error: error.message });
                res.status(500).json({ error: 'Failed to get update status' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/update/rollback:
     *   post:
     *     summary: Rollback to previous version
     *     description: >
     *       Rollback to the most recent backup created during an update.
     *       This is useful if an update causes issues. Settings, screens and passwords stay.
     *       The answer comes when it has started: /api/admin/update/status tells how it goes.
     *     tags: ['Auto-Update']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Rollback started
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *       400:
     *         description: An update is in progress
     *       409:
     *         description: Posterrama runs in a container or as a program, which are updated as a whole
     *       500:
     *         description: The rollback could not start, for example because there is no backup
     */
    router.post(
        '/api/admin/update/rollback',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                if (autoUpdater.refusal)
                    return res.status(409).json({ error: autoUpdater.refusal });

                // The update runs in another process, so ask the status it reports
                if (updaterStarted || (await autoUpdater.readStatus()).isUpdating) {
                    return res
                        .status(400)
                        .json({ error: 'Cannot rollback while update is in progress' });
                }

                logger.info('Rollback initiated by admin', {
                    user: /** @type {any} */ (req).user?.username,
                });

                await autoUpdater.beginRollback();
                // It takes minutes and ends with a restart: the status tells how it goes
                autoUpdater.finishRollback().catch(error => {
                    logger.error('Failed to rollback', { error: error.message });
                });

                res.json({ success: true, message: 'Rollback started' });
            } catch (error) {
                logger.error('Failed to rollback', { error: error.message });
                res.status(500).json({ error: error.message });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/update/backups:
     *   get:
     *     summary: List available backups
     *     description: >
     *       Returns a list of all available backups that can be used
     *       for rollback or manual restoration.
     *     tags: ['Auto-Update']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: List of available backups
     *         content:
     *           application/json:
     *             schema:
     *               type: array
     *               items:
     *                 type: object
     *                 properties:
     *                   name:
     *                     type: string
     *                   version:
     *                     type: string
     *                   timestamp:
     *                     type: string
     *                     format: date-time
     *                   size:
     *                     type: integer
     *                   created:
     *                     type: string
     *                     format: date-time
     */
    router.get(
        '/api/admin/update/backups',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                const backups = await autoUpdater.listBackups({ sizes: true });
                res.json(backups);
            } catch (error) {
                logger.error('Failed to list backups', { error: error.message });
                res.status(500).json({ error: 'Failed to list backups' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/update/cleanup:
     *   post:
     *     summary: Cleanup old backups
     *     description: >
     *       Remove old backups to free up disk space, keeping only
     *       the most recent backups as specified.
     *     tags: ['Auto-Update']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               keepCount:
     *                 type: integer
     *                 minimum: 1
     *                 maximum: 20
     *                 default: 5
     *                 description: Number of recent backups to keep
     *     responses:
     *       200:
     *         description: Cleanup completed
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 deleted:
     *                   type: integer
     *                 kept:
     *                   type: integer
     *                 message:
     *                   type: string
     */
    router.post(
        '/api/admin/update/cleanup',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            try {
                const { keepCount = 5 } = req.body;

                if (keepCount < 1 || keepCount > 20) {
                    return res.status(400).json({ error: 'keepCount must be between 1 and 20' });
                }

                logger.info('Backup cleanup initiated by admin', {
                    keepCount,
                    user: /** @type {any} */ (req).user?.username,
                });

                const result = await autoUpdater.cleanupOldBackups(keepCount);

                res.json({
                    ...result,
                    message: `Deleted ${result.deleted} old backups, kept ${result.kept} recent backups`,
                });
            } catch (error) {
                logger.error('Failed to cleanup backups', { error: error.message });
                res.status(500).json({ error: 'Failed to cleanup backups' });
            }
        })
    );

    return router;
};
