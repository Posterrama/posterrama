/**
 * The settings as a form, for the app on the phone.
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const { describeSettings } = require('../lib/settings-form');

/**
 * @param {Object} deps - Dependencies
 * @param {express.RequestHandler} deps.isAuthenticated
 * @param {Function} deps.asyncHandler
 * @param {() => Promise<any>} deps.readConfig
 * @param {{getById: (id: string) => Promise<any>}} deps.deviceStore
 * @param {{getById: (id: string) => Promise<any>}} deps.profilesStore
 * @param {() => boolean} [deps.hasLiving] - Whether this server can make posters live
 * @returns {express.Router} Router
 */
module.exports = function createSettingsFormRouter({
    isAuthenticated,
    asyncHandler,
    readConfig,
    deviceStore,
    profilesStore,
    hasLiving = () => false,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/settings/form:
     *   post:
     *     summary: Get the settings as a form
     *     description: Every setting with its name, what it is now and what has to be kept for each choice, for all screens or for one. Changes nothing. With set it answers as if those were chosen, and save holds the requests that keep them.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               screen:
     *                 type: string
     *                 description: The id of a screen. Without it the settings are for all screens
     *               set:
     *                 type: object
     *                 additionalProperties: true
     *                 description: What was changed and is not kept yet, by path
     *                 example: { 'cinema.design': 'museum' }
     *     responses:
     *       200:
     *         description: The form
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 mode:
     *                   type: string
     *                   enum: [screensaver, wallart, cinema]
     *                 modes:
     *                   type: array
     *                   items:
     *                     type: object
     *                 looks:
     *                   type: array
     *                   description: Ready-made looks for this mode
     *                   items:
     *                     type: object
     *                 groups:
     *                   type: array
     *                   description: How the screens look
     *                   items:
     *                     type: object
     *                 system:
     *                   type: array
     *                   description: The other settings of Posterrama. Empty for one screen
     *                   items:
     *                     type: object
     *                 preview:
     *                   type: object
     *                 changed:
     *                   type: array
     *                   items:
     *                     type: string
     *                 save:
     *                   type: array
     *                   items:
     *                     type: object
     *                 reset:
     *                   type: object
     *                   nullable: true
     *                   description: The request that gives this screen the look of the others again
     *                 restarts:
     *                   type: boolean
     *       400:
     *         description: set is not an object
     *       401:
     *         description: Not logged in
     *       404:
     *         description: There is no such screen
     */
    router.post(
        '/api/settings/form',
        requestLimiter,
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const { screen, set = {} } = req.body || {};
            if (!set || typeof set !== 'object' || Array.isArray(set))
                return res.status(400).json({ error: 'set is an object' });
            const device = screen ? await deviceStore.getById(String(screen)) : undefined;
            if (screen && !device)
                return res.status(404).json({ error: 'This screen does not exist any more' });
            const profile = device?.profileId
                ? await profilesStore.getById(device.profileId)
                : undefined;
            res.setHeader('Cache-Control', 'no-store');
            res.json(
                describeSettings({
                    config: await readConfig(),
                    device,
                    profile,
                    set,
                    hasLiving: hasLiving(),
                })
            );
        })
    );

    return router;
};
