/**
 * Posterrama Front Row in the admin: whether it is on, the licence, and the file with the extras.
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const { FrontRowError } = require('../lib/front-row');
const { MAX_BYTES } = require('../lib/front-row/package');

/**
 * @swagger
 * components:
 *   schemas:
 *     FrontRowStatus:
 *       type: object
 *       properties:
 *         available:
 *           type: boolean
 *           description: Whether this Posterrama knows Front Row. When false there is nothing else
 *         state:
 *           type: string
 *           enum: ['none', refused, no-file, 'off', 'on']
 *           description: none is without a licence; no-file is a good licence of which the extras are not here yet
 *         licence:
 *           type: object
 *           properties:
 *             id:
 *               type: string
 *             name:
 *               type: string
 *               description: Who it is for
 *             updatesUntil:
 *               type: string
 *               nullable: true
 *               description: Versions up to this day belong to it. null is all of them
 *         version:
 *           type: string
 *         fetches:
 *           type: boolean
 *           description: Whether the extras and newer versions come by themselves
 *         busy:
 *           type: boolean
 *           description: They are being fetched now
 *         problem:
 *           type: string
 *           description: What is wrong, in a sentence
 */

/**
 * @param {Object} deps - Dependencies
 * @param {ReturnType<import('../lib/front-row').createFrontRow>} deps.frontRow
 * @param {express.RequestHandler} deps.isAuthenticated
 * @returns {express.Router} Router
 */
module.exports = function createFrontRowRouter({ frontRow, isAuthenticated }) {
    const router = express.Router();

    /** Answers with the new situation, or says what is not right */
    const doing = work => (req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            work(req);
            res.json(frontRow.status());
        } catch (error) {
            if (!(error instanceof FrontRowError)) return next(error);
            res.status(400).json({ error: error.message, field: error.field });
        }
    };

    /**
     * @swagger
     * /api/admin/front-row:
     *   get:
     *     summary: Get Posterrama Front Row
     *     description: Whether the paid extras are on, for whom the licence is and what is wrong when they are not.
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: The situation now
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FrontRowStatus'
     */
    router.get(
        '/api/admin/front-row',
        requestLimiter,
        isAuthenticated,
        doing(() => {})
    );

    /**
     * @swagger
     * /api/admin/front-row/licence:
     *   put:
     *     summary: Fill in a licence
     *     description: The licence from the mail, with the details of the buyer that are in the same mail. It is checked here and not sent to anybody. The extras are fetched after it; ask for the situation until busy is false.
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [licence, name, mail, order]
     *             properties:
     *               licence:
     *                 type: string
     *               name:
     *                 type: string
     *               mail:
     *                 type: string
     *               order:
     *                 type: string
     *     responses:
     *       200:
     *         description: The licence is right
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FrontRowStatus'
     *       400:
     *         description: It is not, or the details do not belong to it
     *   delete:
     *     summary: Take the licence away
     *     description: The extras stop. What was chosen for them stays.
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: The situation now
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FrontRowStatus'
     */
    router.put(
        '/api/admin/front-row/licence',
        requestLimiter,
        isAuthenticated,
        doing(req => frontRow.setLicence(req.body))
    );
    router.delete(
        '/api/admin/front-row/licence',
        requestLimiter,
        isAuthenticated,
        doing(() => frontRow.removeLicence())
    );

    /**
     * @swagger
     * /api/admin/front-row/look:
     *   post:
     *     summary: Fetch the extras now
     *     description: Looks whether there is a newer version for this licence and starts it. This also happens by itself, every day.
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: The situation after it. When it did not work, problem says why
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FrontRowStatus'
     */
    router.post('/api/admin/front-row/look', requestLimiter, isAuthenticated, (req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        frontRow
            .look({ again: true })
            .then(() => res.json(frontRow.status({ isAsked: true })), next);
    });

    /**
     * @swagger
     * /api/admin/front-row/file:
     *   put:
     *     summary: Send the file with the extras
     *     description: Its signature is checked before anything in it is used. When it is not right, the version that runs stays.
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/octet-stream:
     *           schema:
     *             type: string
     *             format: binary
     *     responses:
     *       200:
     *         description: It runs
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FrontRowStatus'
     *       400:
     *         description: The file is not right
     */
    router.put(
        '/api/admin/front-row/file',
        requestLimiter,
        isAuthenticated,
        express.raw({ type: 'application/octet-stream', limit: MAX_BYTES }),
        doing(req => {
            if (!Buffer.isBuffer(req.body)) throw new FrontRowError('Choose the file', 'file');
            frontRow.setPackage(req.body);
        })
    );

    return router;
};
