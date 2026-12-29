/**
 * Posterrama Front Row: extras for who bought a licence. What they are is not in here, but in a
 * signed file of its own (see package.js). This part checks the licence and the file, starts what
 * is in it and gives it a small, fixed set of things it may use (see host.js).
 *
 * Whatever goes wrong here, the ordinary screens go on: a problem only switches Front Row off.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const { isBuiltin } = require('module');
const licence = require('./licence');
const packages = require('./package');
const { makeHost } = require('./host');
const { replaceFileSync } = require('../../utils/privateFiles');

const PRODUCT = 'posterrama';
/** Where a mistake in the closed part shows that it is from there */
const SOURCE = 'front-row:server.js';
/** After this long without a crash a version is fine */
const CALM_MS = 60 * 1000;
const MAX_STARTS = 2;

/** What somebody filled in that is not right; the route answers with it */
class FrontRowError extends Error {
    constructor(message, field) {
        super(message);
        this.field = field;
    }
}

/**
 * @param {Object} deps
 * @param {string} deps.dir - Folder with the settings of the user
 * @param {{packageKeys: string[], licenceKeys: string[], withdrawn: string[]}} deps.keys
 * @param {any} deps.logger
 * @param {import('express').RequestHandler} deps.isAuthenticated
 * @param {Object} deps.app - What the closed part may use of Posterrama, see host.js
 * @param {() => void} [deps.onChange] - It started, stopped or has other settings
 * @param {number} [deps.calmMs]
 */
function createFrontRow({
    dir,
    keys,
    logger,
    isAuthenticated,
    app,
    onChange = () => {},
    calmMs = CALM_MS,
}) {
    const file = path.join(dir, 'front-row.prpack');
    const stateFile = path.join(dir, 'front-row.json');
    const mark = path.join(dir, 'cache', 'front-row.starting');
    /** @type {{header: any, files: Map<string, Buffer>, host: any, stop: () => void, calm: any}|null} */
    let running = null;
    let problem = null; // Why the file does not run: { code, message }
    /** @type {{licence?: string, owner?: {name: string, mail: string, order: string}, settings?: any}} */
    let stored = {};
    let fields = null; // Of a licence that is right
    let refusal = null; // Why the licence is not

    const isAvailable = () => keys.packageKeys.length > 0 && keys.licenceKeys.length > 0;

    function readStored() {
        try {
            const read = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            stored = read && typeof read === 'object' && !Array.isArray(read) ? read : {};
        } catch (error) {
            stored = {};
            if (error.code !== 'ENOENT')
                logger.warn('[Front Row] front-row.json is not readable', { error: error.message });
        }
    }

    function write(part) {
        const next = { ...stored, ...part };
        for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
        replaceFileSync(stateFile, JSON.stringify(next, null, 2));
        stored = next;
    }

    /** Reads a licence with who it is for. Slow on purpose, so only when something changed. */
    const readLicence = (text, owner) =>
        licence.read(PRODUCT, text, keys.licenceKeys, keys.withdrawn, null, { owner });

    function checkStored() {
        fields = refusal = null;
        if (!stored.licence) return;
        try {
            fields = readLicence(stored.licence, stored.owner);
        } catch (error) {
            refusal = error instanceof licence.Bad ? error.message : 'the licence is not readable';
            logger.warn('[Front Row] The licence is not accepted', { reason: refusal });
        }
    }

    // ----- Starting and stopping -----
    const startsOf = version => {
        try {
            const read = JSON.parse(fs.readFileSync(mark, 'utf8'));
            return read.version === version ? read.starts : 0;
        } catch (_) {
            return 0;
        }
    };
    const unmark = () => fs.rmSync(mark, { force: true });

    function end(one) {
        if (!one) return;
        clearTimeout(one.calm);
        one.stop();
    }

    function stop() {
        const one = running;
        running = null;
        end(one);
        unmark();
    }

    /** Runs what is in a file that was checked; throws when it does not start */
    function run({ header, files }) {
        const code = files.get('server.js');
        if (!code) throw new packages.PackageError('empty', 'This file of Front Row is empty');
        const { host, stop: stopHost } = makeHost({
            app,
            logger,
            isAuthenticated,
            getLicence: () => ({ text: stored.licence, owner: stored.owner }),
            getSettings: () => structuredClone(stored.settings || {}),
            setSettings: settings => {
                write({ settings });
                onChange();
            },
            onChange,
        });
        // Not a sandbox: it keeps the closed part to what was agreed
        const only = name => {
            if (isBuiltin(name)) return require(name);
            throw new Error(`"${name}" is not something Front Row may use`);
        };
        const module = { exports: /** @type {any} */ ({}) };
        try {
            vm.compileFunction(code.toString(), ['module', 'exports', 'require'], {
                filename: SOURCE,
            })(module, module.exports, only);
            module.exports.start(host, header);
        } catch (error) {
            stopHost();
            throw error;
        }
        return { header, files, host, stop: stopHost };
    }

    /**
     * @param {{atStart?: boolean, bytes?: Buffer}} [options] - atStart: Posterrama itself starts, so
     *   a mark that is still there means that it went down with this version
     */
    function load({ atStart = false, bytes } = {}) {
        try {
            const opened = packages.open(bytes || fs.readFileSync(file), keys.packageKeys);
            const { ok, why } = licence.allowed(fields, opened.header.built);
            if (!ok) throw new packages.PackageError('licence', why);
            const before = atStart ? startsOf(opened.header.version) : 0;
            if (before >= MAX_STARTS)
                throw new packages.PackageError(
                    'crashed',
                    'Posterrama stopped twice with this version, so it stays off'
                );
            fs.mkdirSync(path.dirname(mark), { recursive: true });
            fs.writeFileSync(
                mark,
                JSON.stringify({ version: opened.header.version, starts: before + 1 })
            );
            const next = run(opened);
            // The older one goes only now that the new one runs
            end(running);
            const calm = setTimeout(unmark, calmMs);
            calm.unref();
            running = { ...next, calm };
            problem = null;
            logger.info(`[Front Row] Version ${opened.header.version} runs`);
        } catch (error) {
            const isKnown = error instanceof packages.PackageError;
            if (error.code !== 'crashed') unmark();
            if (error.code === 'ENOENT') {
                problem = { code: 'no_file', message: 'The file of Front Row is not here yet' };
                return false;
            }
            problem = {
                code: isKnown ? error.code : 'failed',
                message: isKnown ? error.message : 'Front Row could not start',
            };
            logger.error('[Front Row] Not started', { reason: error.message });
            return false;
        }
        return true;
    }

    /**
     * At the start of Posterrama, and when a backup was put back
     * @param {{atStart?: boolean}} [options]
     */
    function begin({ atStart = true } = {}) {
        if (!isAvailable()) return;
        // The mark of the last start says how that went, so it stays when Posterrama starts
        if (!atStart) stop();
        readStored();
        checkStored();
        if (fields) load({ atStart });
        onChange();
    }

    // ----- What the admin does -----
    const tidy = (value, max) =>
        String(value ?? '')
            .trim()
            .slice(0, max);

    /** Keeps a licence when it is right. The same details are needed on every new installation. */
    function setLicence(input) {
        const text = String(input?.licence ?? '');
        const owner = {
            name: tidy(input?.name, 200),
            mail: tidy(input?.mail, 200),
            order: tidy(input?.order, 100),
        };
        if (!text.trim()) throw new FrontRowError('Paste the licence from the mail', 'licence');
        let read;
        try {
            read = readLicence(text, owner);
        } catch (error) {
            if (!(error instanceof licence.Bad)) throw error;
            throw new FrontRowError(
                sentence(error.message),
                error instanceof licence.NotOwner ? 'owner' : 'licence'
            );
        }
        write({ licence: text.trim(), owner });
        fields = read;
        refusal = null;
        stop();
        load();
        onChange();
    }

    function removeLicence() {
        stop();
        write({ licence: undefined, owner: undefined });
        fields = refusal = problem = null;
        onChange();
    }

    /** Takes a file that somebody sends. The one that runs stays when this one is not right. */
    function setPackage(bytes) {
        if (!fields) throw new FrontRowError('Fill in your licence first', 'licence');
        const before = problem;
        if (!load({ bytes })) {
            const { message } = problem;
            problem = before;
            throw new FrontRowError(sentence(message), 'file');
        }
        fs.writeFileSync(`${file}.tmp`, bytes);
        fs.renameSync(`${file}.tmp`, file);
        onChange();
    }

    /** For the admin. Without the details that were filled in, apart from the name. */
    function status() {
        if (!isAvailable()) return { available: false };
        const state = !stored.licence
            ? 'none'
            : !fields
              ? 'refused'
              : running
                ? 'on'
                : problem?.code === 'no_file'
                  ? 'no-file'
                  : 'off';
        return {
            available: true,
            state,
            ...(fields && {
                licence: {
                    id: fields.id,
                    name: stored.owner?.name || fields.to,
                    updatesUntil: fields.updates_until || null,
                },
            }),
            ...(running && { version: running.header.version }),
            ...((refusal || problem) && { problem: sentence(refusal || problem.message) }),
        };
    }

    /** What a screen has to know to load the extras; nothing when there are none */
    const forScreens = () => (running ? { version: running.header.version } : undefined);

    /** An error that nobody caught. When it is from the closed part, only that stops. */
    function blame(error) {
        if (!running || !String(error?.stack).includes(SOURCE)) return false;
        stop();
        problem = { code: 'failed', message: 'Front Row stopped after an error' };
        logger.error('[Front Row] Stopped after an error', { error: error.message });
        onChange();
        return true;
    }

    // ----- Addresses of the closed part. Looked up at every request, so no restart is needed. -----
    const router = express.Router();
    const pass = (req, res, next) => next();
    router.use('/api/front-row/admin', isAuthenticated, (req, res, next) =>
        (running?.host.routes.admin || pass)(req, res, next)
    );
    router.use('/api/front-row', (req, res, next) =>
        (running?.host.routes.screens || pass)(req, res, next)
    );
    router.get('/front-row/:name', (req, res, next) => {
        const body = running?.files.get(`public/${req.params.name}`);
        if (!body) return next();
        res.type(path.extname(req.params.name));
        res.setHeader('Cache-Control', 'no-cache');
        res.send(body);
    });
    router.use((error, req, res, next) => {
        if (!req.path.startsWith('/api/front-row/') || res.headersSent) return next(error);
        logger.warn('[Front Row] A request failed', { path: req.path, error: error.message });
        res.status(500).json({ error: 'Front Row could not do this' });
    });

    return {
        FrontRowError,
        begin,
        stop,
        status,
        setLicence,
        removeLicence,
        setPackage,
        forScreens,
        blame,
        router,
    };
}

/** The messages of the licence are half a sentence */
const sentence = text => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

module.exports = { FrontRowError, createFrontRow };
