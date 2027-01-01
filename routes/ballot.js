/**
 * The app on the phone: a vote among guests, and which films were watched, for the diary.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const { requestLimiter, mediaFileLimiter } = require('../middleware/rateLimiter');
const { createBallot, BallotError } = require('../lib/ballot');
const { watched: sharedWatched } = require('../lib/watched');

const PAGE = path.join(__dirname, '..', 'lib', 'ballot', 'page.html');
const FONTS = path.join(__dirname, '..', 'public', 'fonts');
const POLICY =
    "default-src 'none'; img-src 'self'; font-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

const safe = text => text.replace(/[&<>"']/g, one => `&#${one.charCodeAt(0)};`);

/**
 * @swagger
 * components:
 *   schemas:
 *     Ballot:
 *       type: object
 *       nullable: true
 *       description: null when there is no vote
 *       properties:
 *         code:
 *           type: string
 *         path:
 *           type: string
 *           example: /ballot/k7m2pq9x
 *           description: The page for the guests
 *         openedAt:
 *           type: integer
 *         films:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               title:
 *                 type: string
 *               about:
 *                 type: string
 *               key:
 *                 type: string
 *         voters:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               id:
 *                 type: string
 *               name:
 *                 type: string
 *               picks:
 *                 type: array
 *                 description: The places of the films in the list
 *                 items:
 *                   type: integer
 *         winner:
 *           type: integer
 *           nullable: true
 *         isKnown:
 *           type: boolean
 *           description: Whether the guests know the winner
 *     Watched:
 *       type: object
 *       properties:
 *         remember:
 *           type: boolean
 *         films:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               source:
 *                 type: string
 *               ratingKey:
 *                 type: string
 *               title:
 *                 type: string
 *               year:
 *                 type: integer
 *               minutes:
 *                 type: integer
 *               genre:
 *                 type: string
 *               endedAt:
 *                 type: integer
 */

/**
 * @param {Object} deps - Dependencies
 * @param {express.RequestHandler} deps.isAuthenticated
 * @param {any} [deps.ballot]
 * @param {any} [deps.watched]
 * @returns {express.Router} Router
 */
module.exports = function createBallotRouter({
    isAuthenticated,
    ballot = createBallot(),
    watched = sharedWatched(),
}) {
    const router = express.Router();
    const template = fs.readFileSync(PAGE, 'utf8');
    const own = [requestLimiter, isAuthenticated];

    /** Answers with the vote as it is now, or says what cannot be */
    const doing = work => (req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            work(req.body || {});
            res.json({ ballot: ballot.status() });
        } catch (error) {
            if (!(error instanceof BallotError)) return next(error);
            res.status(400).json({ error: error.message });
        }
    };

    /**
     * @swagger
     * /api/ballot:
     *   get:
     *     summary: Get the vote
     *     description: The vote that was opened from the app on the phone, and who voted for what.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The vote
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ballot:
     *                   $ref: '#/components/schemas/Ballot'
     *       401:
     *         description: Not logged in
     *   post:
     *     summary: Open a vote
     *     description: Opens a vote among guests in the place of the one there was. Guests vote in their browser on the page of the vote, without logging in. It lasts at most twelve hours, and not longer than Posterrama runs.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [films]
     *             properties:
     *               films:
     *                 type: array
     *                 minItems: 2
     *                 maxItems: 8
     *                 items:
     *                   type: object
     *                   required: [title]
     *                   properties:
     *                     title:
     *                       type: string
     *                     about:
     *                       type: string
     *                     key:
     *                       type: string
     *                     picture:
     *                       type: string
     *                       description: The poster, a JPEG in base64
     *     responses:
     *       200:
     *         description: The vote is open
     *       400:
     *         description: The films are not right
     *       401:
     *         description: Not logged in
     *   delete:
     *     summary: End the vote
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: There is no vote any more
     *       401:
     *         description: Not logged in
     */
    router.get(
        '/api/ballot',
        own,
        doing(() => {})
    );
    router.post(
        '/api/ballot',
        own,
        doing(body => ballot.open(body.films))
    );
    router.delete(
        '/api/ballot',
        own,
        doing(() => ballot.close())
    );

    /**
     * @swagger
     * /api/ballot/winner:
     *   post:
     *     summary: Choose the winner of the vote
     *     description: The film with the most votes wins; luck decides between equals. Nobody can vote after it. The guests see the winner once known is true.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               known:
     *                 type: boolean
     *                 description: Tell the guests as well
     *     responses:
     *       200:
     *         description: The vote with its winner
     *       400:
     *         description: Nobody has voted yet
     *       401:
     *         description: Not logged in
     */
    router.post(
        '/api/ballot/winner',
        own,
        doing(body => {
            ballot.choose();
            if (body.known === true) ballot.reveal();
        })
    );

    /**
     * @swagger
     * /api/watched:
     *   get:
     *     summary: Get the films that were watched
     *     description: The films of the last thirty days that were watched to the end. Empty until remember is on.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The films
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Watched'
     *       401:
     *         description: Not logged in
     *   put:
     *     summary: Remember which films are watched
     *     description: Keeps the title and the time, not who watched or on what. Turning it off also forgets the films.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [remember]
     *             properties:
     *               remember:
     *                 type: boolean
     *     responses:
     *       200:
     *         description: The situation now
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Watched'
     *       400:
     *         description: remember is not true or false
     *       401:
     *         description: Not logged in
     */
    router.get('/api/watched', own, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json(watched.status());
    });
    router.put('/api/watched', own, (req, res) => {
        if (typeof req.body?.remember !== 'boolean')
            return res.status(400).json({ error: 'remember is true or false' });
        watched.remember(req.body.remember);
        res.json(watched.status());
    });

    /* ---- The page of the guests: who has the code may vote ---- */

    const known = (req, res, next) => {
        const vote = ballot.guest(req.params.code);
        res.setHeader('X-Robots-Tag', 'noindex');
        if (!vote) return res.status(404).type('text/plain').send('This vote is over');
        res.locals.vote = vote;
        next();
    };

    /**
     * @swagger
     * /ballot/{code}:
     *   get:
     *     summary: Open the page where guests vote
     *     tags: ['Frontend']
     *     parameters:
     *       - name: code
     *         in: path
     *         required: true
     *         schema:
     *           type: string
     *     responses:
     *       200:
     *         description: The page
     *         content:
     *           text/html:
     *             schema:
     *               type: string
     *       404:
     *         description: This vote is over
     */
    router.get('/ballot/:code', requestLimiter, known, (req, res) => {
        const cards = res.locals.vote.films
            .map(
                (film, i) =>
                    `<button class="film" data-i="${i}" aria-pressed="false" style="--n:${i}"><span class="paper">${film.picture ? `<img data-src="/poster/${i}" alt="">` : ''}<i class="tick"></i></span><b>${safe(film.title)}</b><small>${safe(film.about)}</small></button>`
            )
            .join('');
        res.setHeader('Content-Security-Policy', POLICY);
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cache-Control', 'no-store');
        res.type('html').send(template.replace('CARDS', () => cards));
    });
    router.get('/ballot/:code/font', mediaFileLimiter, known, (req, res) =>
        res.sendFile('league-gothic.woff2', { root: FONTS, maxAge: '1d' })
    );
    router.get('/ballot/:code/poster/:i', mediaFileLimiter, known, (req, res) => {
        const picture = /^\d$/.test(req.params.i) && res.locals.vote.films[req.params.i]?.picture;
        if (!picture) return res.status(404).type('text/plain').send('Picture not found');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.type('jpeg').send(picture);
    });
    // Every guest asks this all evening, and behind a proxy they share one address
    router.get('/ballot/:code/state', mediaFileLimiter, known, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json({
            voters: res.locals.vote.voters.size,
            winner: res.locals.vote.isKnown ? res.locals.vote.winner : null,
        });
    });
    router.post('/ballot/:code/vote', requestLimiter, known, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (!ballot.cast(req.params.code, req.body || {}))
            return res.status(400).json({ error: 'This vote does not count' });
        res.json({});
    });

    return router;
};
