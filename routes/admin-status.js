/**
 * Whether the server is healthy, and its version
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { getRecoveryNotice } = require('../config/config-recovery');
const { APP_DIR, DATA_DIR } = require('../config/paths');
const logger = require('../utils/logger');

const fsp = fs.promises;

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {Object} deps.cacheManager - Answers in memory
 * @returns {express.Router} Router
 */
module.exports = function createAdminStatusRouter({ isAuthenticated, asyncHandler, cacheManager }) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/status:
     *   get:
     *     summary: Get system status information
     *     description: >
     *       Returns comprehensive system status including application, database, cache,
     *       disk space, memory usage, and uptime information.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: System status retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 app:
     *                   type: object
     *                   properties:
     *                     status:
     *                       type: string
     *                       example: "running"
     *                 database:
     *                   type: object
     *                   properties:
     *                     status:
     *                       type: string
     *                       example: "connected"
     *                 cache:
     *                   type: object
     *                   properties:
     *                     status:
     *                       type: string
     *                       example: "active"
     *                 uptime:
     *                   type: string
     *                   example: "2d 5h"
     *                 uptimeSeconds:
     *                   type: integer
     *                   example: 183600
     *                 configRecovery:
     *                   type: object
     *                   description: Only present when config.json was damaged at startup and the settings were restored from a backup
     *                   properties:
     *                     recoveredAt:
     *                       type: string
     *                       format: date-time
     *                     restoredFrom:
     *                       type: string
     *                       example: "config.json.backup"
     *                     backupDate:
     *                       type: string
     *                       format: date-time
     *                     damagedFile:
     *                       type: string
     *                       nullable: true
     *                       example: "config.json.damaged-20260101-020000"
     */
    router.get(
        '/api/admin/status',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                const os = require('os');
                const uptime = process.uptime();
                const uptimeSeconds = Math.max(0, Math.floor(Number(uptime) || 0));
                const days = Math.floor(uptimeSeconds / 86400);
                const hours = Math.floor((uptimeSeconds % 86400) / 3600);
                const minutes = Math.floor((uptimeSeconds % 3600) / 60);
                const uptimeString =
                    days > 0
                        ? `${days}d ${hours}h`
                        : hours > 0
                          ? `${hours}h ${minutes}m`
                          : `${minutes}m`;

                // Check database connection (file system access)
                let databaseStatus = 'disconnected';
                try {
                    await fsp.access(path.join(DATA_DIR, 'sessions'), fs.constants.F_OK);
                    databaseStatus = 'connected';
                } catch (e) {
                    databaseStatus = 'error';
                }

                // Check cache status
                let cacheStatus = 'inactive';
                try {
                    // Check if cache directory exists and is accessible
                    const cacheDir = path.join(DATA_DIR, 'cache');
                    const imageCacheDir = path.join(DATA_DIR, 'image_cache');

                    await fsp.access(cacheDir, fs.constants.F_OK);
                    await fsp.access(imageCacheDir, fs.constants.F_OK);

                    // Check if cache manager is available
                    if (cacheManager && typeof cacheManager.get === 'function') {
                        cacheStatus = 'active';
                    }
                } catch (e) {
                    cacheStatus = 'error';
                }

                // Get memory info (system-wide)
                const totalMem = os.totalmem(); // bytes
                const freeMem = os.freemem(); // bytes
                const usedMem = totalMem - freeMem; // bytes
                const memUsage = Math.round((usedMem / totalMem) * 100); // percent integer
                const toGB = b => b / 1024 ** 3;

                // Get disk space
                let diskUsage = { available: 'Unknown', status: 'info' };
                try {
                    const stats = await fsp.statfs(DATA_DIR);
                    const totalSpace = stats.bavail * stats.bsize;
                    const totalSpaceGB = (totalSpace / 1024 ** 3).toFixed(1);
                    const totalSpaceNum = parseFloat(totalSpaceGB);
                    diskUsage = {
                        available: `${totalSpaceGB} GB available`,
                        status:
                            totalSpaceNum > 5 ? 'success' : totalSpaceNum > 1 ? 'warning' : 'error',
                    };
                } catch (e) {
                    // Fallback if statfs is not available
                    diskUsage = { available: 'Cannot determine', status: 'warning' };
                }

                const statusData = {
                    app: { status: 'running' },
                    database: { status: databaseStatus },
                    cache: { status: cacheStatus },
                    disk: diskUsage,
                    memory: {
                        usage: `${memUsage}%`, // deprecated: prefer percent
                        percent: memUsage,
                        totalBytes: totalMem,
                        usedBytes: usedMem,
                        freeBytes: freeMem,
                        totalGB: Number(toGB(totalMem).toFixed(1)),
                        usedGB:
                            usedMem < 1024 * 1024 * 1024
                                ? Math.round(usedMem / (1024 * 1024))
                                : Number(toGB(usedMem).toFixed(1)),
                        freeGB: Number(toGB(freeMem).toFixed(1)),
                        status: memUsage > 90 ? 'error' : memUsage > 70 ? 'warning' : 'success',
                    },
                    uptime: uptimeString,
                    uptimeSeconds: uptimeSeconds,
                    // Only there when the settings had to come from a backup at this start
                    configRecovery: getRecoveryNotice() || undefined,
                };

                res.json(statusData);
            } catch (error) {
                logger.error('[Admin API] Error getting system status:', error);
                res.status(500).json({ error: 'Failed to get system status' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/version:
     *   get:
     *     summary: Get current application version
     *     description: Returns the current version of the application from package.json
     *     tags: ['Admin']
     *     security:
     *       - ApiKeyAuth: []
     *     responses:
     *       200:
     *         description: Current version retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 version:
     *                   type: string
     *                   example: "3.0.0"
     *       401:
     *         description: Unauthorized
     */
    router.get(
        '/api/admin/version',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                // Read current version from package.json
                const packagePath = path.join(APP_DIR, 'package.json');
                const packageData = JSON.parse(await fsp.readFile(packagePath, 'utf8'));
                const version = packageData.version || 'Unknown';

                res.json({ version });
            } catch (error) {
                logger.error('Failed to read version', { error: error.message });
                res.json({ version: 'Unknown' });
            }
        })
    );

    return router;
};
