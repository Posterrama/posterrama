/**
 * How busy the computer is: processor, memory and disk
 */

const express = require('express');
const fs = require('fs');
const { DATA_DIR } = require('../config/paths');
const logger = require('../utils/logger');

const fsp = fs.promises;

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {Object} deps.metricsManager - Collects the measurements
 * @returns {express.Router} Router
 */
module.exports = function createAdminSystemLoadRouter({
    isAuthenticated,
    asyncHandler,
    metricsManager,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/performance:
     *   get:
     *     summary: Get system performance metrics
     *     description: >
     *       Returns real-time system performance data including CPU usage,
     *       memory usage, disk usage, and load average.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Performance metrics retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 cpu:
     *                   type: object
     *                   properties:
     *                     usage:
     *                       type: number
     *                       example: 45.2
     *                     loadAverage:
     *                       type: string
     *                       example: "0.75, 0.82, 0.90"
     *                 memory:
     *                   type: object
     *                   properties:
     *                     usage:
     *                       type: number
     *                       example: 68.5
     *                     used:
     *                       type: string
     *                       example: "2.1 GB"
     *                     total:
     *                       type: string
     *                       example: "3.1 GB"
     */
    router.get(
        '/api/admin/performance',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            try {
                const os = require('os');
                // Prefer sampled CPU metrics from metricsManager for better parity with OS tools
                const sysMetrics = metricsManager.getSystemMetrics();
                // Backward compatible "usage" remains the overall system CPU percent
                const cpuUsage = Math.max(
                    0,
                    Math.min(
                        100,
                        Math.round(Number(sysMetrics?.cpu?.percent ?? sysMetrics?.cpu?.usage ?? 0))
                    )
                );
                const systemPercent = Math.max(
                    0,
                    Math.min(100, Math.round(Number(sysMetrics?.cpu?.system ?? cpuUsage)))
                );
                const processPercent = Math.max(
                    0,
                    Math.min(100, Math.round(Number(sysMetrics?.cpu?.process ?? 0)))
                );

                // Load average
                const loadAverage = os
                    .loadavg()
                    .map(load => load.toFixed(2))
                    .join(', ');

                // Memory information
                const totalMem = os.totalmem();
                const freeMem = os.freemem();
                const usedMem = totalMem - freeMem;
                const memUsage = Math.round((usedMem / totalMem) * 100);

                const formatBytes = bytes => {
                    if (bytes === 0) return '0 B';
                    const k = 1024;
                    const sizes = ['B', 'KB', 'MB', 'GB'];
                    const i = Math.floor(Math.log(bytes) / Math.log(k));
                    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
                };

                // Disk information (basic)
                let diskUsage = { usage: 0, used: '0 GB', total: '0 GB' };
                try {
                    const stats = await fsp.statfs(DATA_DIR);
                    const totalSpace = stats.blocks * stats.bsize;
                    const freeSpace = stats.bavail * stats.bsize;
                    const usedSpace = totalSpace - freeSpace;
                    const diskUsagePercent = Math.round((usedSpace / totalSpace) * 100);

                    diskUsage = {
                        usage: diskUsagePercent,
                        used: formatBytes(usedSpace),
                        total: formatBytes(totalSpace),
                    };
                } catch (e) {
                    logger.warn('[Admin API] Could not get disk stats:', e.message);
                }

                // Uptime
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

                const performanceData = {
                    cpu: {
                        usage: systemPercent,
                        percent: systemPercent,
                        system: systemPercent,
                        process: processPercent,
                        loadAverage: loadAverage,
                    },
                    memory: {
                        usage: memUsage,
                        used: formatBytes(usedMem),
                        total: formatBytes(totalMem),
                    },
                    disk: diskUsage,
                    uptime: uptimeString,
                    uptimeSeconds: uptimeSeconds,
                };

                res.json(performanceData);
            } catch (error) {
                logger.error('[Admin API] Error getting performance metrics:', error);
                res.status(500).json({ error: 'Failed to get performance metrics' });
            }
        })
    );

    return router;
};
