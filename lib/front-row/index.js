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
const { NoAnswer, fetchNewest } = require('./fetch');
const { createMemory } = require('./memory');
const { replaceFileSync } = require('../../utils/privateFiles');

const PRODUCT = 'posterrama';
/** Where a mistake in the closed part shows that it is from there, and from which version */
const SOURCE = 'front-row:';
const sourceOf = version => `${SOURCE}${version}/server.js`;
const MINUTE = 60 * 1000;
/** After this long without a mistake a version is good enough to go back to */
const CALM_MS = 10 * MINUTE;
const DAY = 24 * 60 * MINUTE;
/** Trying again while there are no extras yet, longer and longer */
const AGAIN_MS = [MINUTE, 5 * MINUTE, 15 * MINUTE, 60 * MINUTE];
/** A newer version can wait: only after this long somebody has to know that looking does not work */
const PATIENT_MS = 3 * DAY;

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
 * @param {{packageKeys: string[], licenceKeys: string[], withdrawn: string[], indexKeys?: string[], downloadUrl?: string}} deps.keys
 * @param {any} deps.logger
 * @param {import('express').RequestHandler} deps.isAuthenticated
 * @param {Object} deps.app - What the closed part may use of Posterrama, see host.js
 * @param {() => void} [deps.onChange] - It started, stopped or has other settings
 * @param {number} [deps.calmMs]
 * @param {(ms: number) => number} [deps.soon] - How long to wait really, for a test
 */
function createFrontRow({
    dir,
    keys,
    logger,
    isAuthenticated,
    app,
    onChange = () => {},
    calmMs = CALM_MS,
    soon = ms => ms * (0.8 + 0.4 * Math.random()),
}) {
    const file = path.join(dir, 'front-row.prpack');
    const stateFile = path.join(dir, 'front-row.json');
    /** The version before this one, for when this one turns out not to work */
    const previous = path.join(dir, 'cache', 'front-row.previous');
    const memory = createMemory(path.join(dir, 'cache', 'front-row.starting'), logger);
    /** @type {{header: any, files: Map<string, Buffer>, host: any, stop: () => void, bytes: Buffer, endedWell: () => void, calm: any, isCalm: boolean}|null} */
    let running = null;
    let problem = null; // Why the file does not run: { code, message }
    /** @type {{licence?: string, owner?: {name: string, mail: string, order: string}, settings?: any, serial?: number, withdrawn?: string[]}} */
    let stored = {};
    let fields = null; // Of a licence that is right
    let refusal = null; // Why the licence is not
    let isUnreadable = false; // front-row.json is there, but nobody can read it
    let mayPass = false; // It is not the content of the file that is wrong
    let isGoingDown = false; // By an error that may be from the closed part

    const isAvailable = () => keys.packageKeys.length > 0 && keys.licenceKeys.length > 0;

    function readStored() {
        stored = {};
        isUnreadable = mayPass = false;
        try {
            const read = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            if (!read || typeof read !== 'object' || Array.isArray(read)) throw new TypeError();
            stored = read;
        } catch (error) {
            if (error.code === 'ENOENT') return;
            isUnreadable = true;
            // A disk that is slow to come up, or too many open files: that passes by itself
            mayPass = !!error.code;
            // Not its message: that can quote a piece of the file, with the details of the buyer
            logger.error('[Front Row] front-row.json is not readable', {
                error: error.code || error.name,
            });
        }
    }

    /** What nobody can read may still be worth something to who can repair it */
    function setAside() {
        const day = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
        fs.renameSync(stateFile, `${stateFile}.damaged-${day}`);
        isUnreadable = false;
    }

    /** Writes something, or says in plain words that it did not work */
    function save(work) {
        try {
            work();
        } catch (error) {
            logger.error('[Front Row] Not saved', { error: error.message });
            throw new FrontRowError(
                'Front Row could not be saved on your server. Look whether its disk is full',
                'file'
            );
        }
    }

    function write(part) {
        const next = { ...stored, ...part };
        for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
        save(() => {
            if (isUnreadable) setAside();
            replaceFileSync(stateFile, JSON.stringify(next, null, 2));
        });
        stored = next;
    }

    /** Reads a licence with who it is for. Slow on purpose, so only when something changed. */
    const readLicence = (text, owner) =>
        licence.read(
            PRODUCT,
            text,
            keys.licenceKeys,
            [...keys.withdrawn, ...(stored.withdrawn || [])],
            null,
            { owner }
        );

    /**
     * A version of Front Row knows that this licence was withdrawn. It counts from now on, so that an
     * older version does not go on either.
     */
    function withdraw() {
        const withdrawn = [...new Set([...(stored.withdrawn || []), fields.id])];
        stop();
        try {
            write({ withdrawn });
        } catch (_) {
            stored = { ...stored, withdrawn }; // The next start finds it out again
        }
        checkStored();
        problem = null;
    }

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
    function end(one) {
        if (!one) return;
        clearTimeout(one.calm);
        one.stop();
    }

    function halt() {
        const one = running;
        running = null;
        end(one);
        one?.endedWell();
    }
    function stop() {
        rest();
        halt();
    }
    /** The process ends. A restart, or a port that is taken, is not the fault of the extras. */
    function leaving() {
        if (!isGoingDown && !isOurs(new Error())) running?.endedWell();
    }

    /** Runs what is in a file that was checked; throws when it does not start */
    function run({ header, files }) {
        const code = files.get('server.js');
        if (!code) throw new packages.PackageError('empty', 'This file of Front Row is empty');
        const { host, stop: stopHost } = makeHost({
            app,
            folder: path.join(dir, 'living-posters'),
            files: () => files,
            logger,
            isAuthenticated,
            getLicence: () => ({ text: stored.licence, owner: stored.owner }),
            getSettings: () => structuredClone(stored.settings || {}),
            setSettings: (settings, { quiet = false } = {}) => {
                write({ settings });
                if (!quiet) onChange();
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
                filename: sourceOf(header.version),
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
     *   the crashes of before count
     */
    function load({ atStart = false, bytes } = {}) {
        try {
            bytes ??= fs.readFileSync(file);
        } catch (error) {
            const isGone = error.code === 'ENOENT';
            problem = isGone
                ? { code: 'no_file', message: 'The file of Front Row is not here yet' }
                : { code: 'unreadable', message: 'The file of Front Row cannot be read' };
            if (!isGone) logger.error('[Front Row] Not started', { reason: error.message });
            return false;
        }
        let endedWell;
        try {
            const opened = packages.open(bytes, keys.packageKeys);
            const { version, built, fixFor = null } = opened.header;
            const { ok, why } = licence.allowed(fields, built, { fixFor });
            if (!ok) throw new packages.PackageError('licence', why);
            if (atStart && memory.isCrashing(version)) {
                memory.doesNotWork(version);
                throw new packages.PackageError(
                    'crashed',
                    'This version went wrong three times in an hour, so it stays off'
                );
            }
            endedWell = memory.starting(version, { isFresh: !atStart });
            let next;
            try {
                next = run(opened);
            } catch (error) {
                if (error.code !== 'withdrawn') memory.doesNotWork(version);
                throw error;
            }
            // The older one goes only now that the new one runs
            end(running);
            running?.endedWell();
            const one = { ...next, bytes, endedWell, calm: null, isCalm: false };
            one.calm = setTimeout(() => (one.isCalm = true), calmMs);
            one.calm.unref();
            running = one;
            problem = null;
            memory.works(version);
            logger.info(`[Front Row] Version ${version} runs`);
        } catch (error) {
            endedWell?.();
            if (error.code === 'withdrawn') {
                withdraw();
                return false;
            }
            const isKnown = error instanceof packages.PackageError;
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
     * The version of now does not run: the one of before takes its place again, when there is one
     * @param {{atStart?: boolean}} [options]
     */
    function goBack(options) {
        if (!fields) return false; // Withdrawn
        const why = problem;
        let bytes;
        try {
            bytes = fs.readFileSync(previous);
        } catch (_) {
            return false;
        }
        if (!load({ ...options, bytes })) {
            problem = why;
            return false;
        }
        try {
            fs.writeFileSync(`${file}.tmp`, bytes, { flush: true });
            fs.renameSync(`${file}.tmp`, file);
            fs.rmSync(previous);
        } catch (error) {
            // It runs. The next start finds the same two files and does this again
            logger.warn('[Front Row] The version of before was not put back', {
                error: error.message,
            });
        }
        return true;
    }

    /**
     * At the start of Posterrama, and when a backup was put back
     * @param {{atStart?: boolean}} [options]
     */
    function begin({ atStart = true } = {}) {
        if (!isAvailable()) return;
        // Only a new start of Posterrama has to know how the one before it ended
        if (!atStart) halt();
        rest();
        memory.read();
        readStored();
        checkStored();
        if (fields) {
            if (!load({ atStart })) goBack({ atStart });
            // Not all at the same moment when the power returns
            lookIn(running ? 10 * MINUTE : 3000);
        }
        onChange();
        if (isUnreadable && mayPass) {
            timer = setTimeout(() => isUnreadable && begin({ atStart: false }), soon(MINUTE));
            timer.unref();
        }
    }

    /**
     * Screens that were merged go on with the id of the one that is there
     * @param {string} from
     * @param {string} to
     */
    function replaceScreen(from, to) {
        const change = value => {
            if (value === from) return to;
            if (Array.isArray(value)) {
                const all = value.map(change);
                return value.includes(from) ? [...new Set(all)] : all;
            }
            if (!value || typeof value !== 'object') return value;
            return Object.fromEntries(
                Object.entries(value).map(([key, one]) => [key === from ? to : key, change(one)])
            );
        };
        if (isUnreadable || !JSON.stringify(stored.settings || {}).includes(from)) return;
        write({ settings: change(stored.settings) });
        // The closed part keeps some of it in mind
        if (running) begin({ atStart: false });
    }

    // ----- Fetching the file, and newer ones -----
    const canFetch = () => !!keys.downloadUrl && !!keys.indexKeys?.length;
    let timer = null;
    let turn = 0; // Another licence, or none: what is still on its way does not count any more
    /** @type {Promise<void>|null} */
    let looking = null;
    let locked = null; // A newer version that belongs to the licence, but that its key does not open
    let tries = 0;
    /** @type {{message: string, since: number}|null} */
    let trouble = null;

    function rest() {
        clearTimeout(timer);
        timer = null;
        turn++;
        looking = null;
        tries = 0;
        trouble = locked = null;
    }
    function lookIn(ms) {
        clearTimeout(timer);
        if (!canFetch() || !fields) return;
        timer = setTimeout(() => look(), soon(ms));
        timer.unref();
    }

    /** By the day that counts, as in the list; then by the day on which it was made */
    const rank = ({ version, built, fixFor, fix_for: fix }) => [
        fixFor || fix || built,
        built,
        version,
    ];
    /** Whether a file of the list is newer than what runs here */
    function isNewer(entry) {
        if (!running) return true;
        const [now, next] = [rank(running.header), rank(entry)];
        if (next[0] !== now[0]) return next[0] > now[0];
        if (next[1] !== now[1]) return next[1] > now[1];
        return isHigher(next[2], now[2]);
    }
    /** Nobody wants the extras to start again in the middle of a film */
    const isEvening = () => {
        const { step, startsAt } = app.evening?.() || {};
        if (step && step !== 'own') return true;
        const now = Date.now();
        if (startsAt > now && startsAt - now < 90 * MINUTE) return true;
        const vote = stored.settings?.vote;
        return !!vote && !vote.closedAt && vote.endsAt > now;
    };

    /**
     * Looks whether there is a newer file for this licence and starts it. Never throws.
     * @param {{again?: boolean}} [options] - again: somebody asked for it, so also what failed before
     */
    async function look({ again = false } = {}) {
        if (looking && !again) return;
        // That one may have the list of just before a new version, so look once more after it
        while (looking) await looking;
        if (!canFetch() || !fields) return;
        if (running && !again && isEvening()) return lookIn(60 * MINUTE);
        clearTimeout(timer);
        const mine = search(++turn, again);
        looking = mine;
        await mine;
        if (looking === mine) looking = null;
    }

    async function search(mine, again) {
        let found = null;
        /** What did not work here is only tried again when somebody asks */
        const isWanted = entry => isNewer(entry) && (again || !memory.bad.has(entry.version));
        try {
            // It may have been something else that went wrong, and this also works without internet
            const isOff = !running && problem?.code === 'crashed';
            if (isOff && (again ? load() : load({ atStart: true }))) onChange();
            const answer = await fetchNewest({
                product: PRODUCT,
                url: keys.downloadUrl,
                keys: keys.indexKeys,
                fields,
                serial: stored.serial || 0,
                isWanted,
            });
            if (mine !== turn) return;
            const { serial, entry, bytes } = answer;
            found = entry.version;
            if (serial !== stored.serial) write({ serial });
            // Asked once more: somebody may have chosen a newer file by hand in the meantime
            if (bytes && isWanted(entry)) {
                const { header } = packages.open(bytes, keys.packageKeys);
                if (header.version !== entry.version || header.built !== entry.built)
                    throw new packages.PackageError('other', 'The list and the file do not agree');
                setPackage(bytes);
            }
            locked = (running && answer.locked.filter(isNewer).pop()?.version) || null;
            tries = 0;
            trouble = null;
            logger.info('[Front Row] Looked for a newer version', {
                found,
                runs: running?.header.version || null,
                ...(memory.bad.has(found) && { skipped: 'it did not work here before' }),
                ...(locked && { locked }),
            });
            lookIn(DAY);
        } catch (error) {
            if (mine !== turn) return;
            const isOurs =
                error instanceof licence.Bad ||
                error instanceof packages.PackageError ||
                error instanceof FrontRowError;
            const message = isOurs
                ? sentence(error.message)
                : 'The extras could not be downloaded. Posterrama tries again by itself';
            logger.warn('[Front Row] Not fetched', {
                reason: isOurs || error instanceof NoAnswer ? error.message : String(error),
            });
            if (running && memory.bad.has(found)) {
                // status() tells this: looking worked, but that version does not
                trouble = null;
                return lookIn(DAY);
            }
            trouble = { message, since: trouble?.since || Date.now() };
            // It is here and does not work: looking again does not change that
            if (!running && error instanceof FrontRowError) problem = { code: 'failed', message };
            lookIn(running ? 60 * MINUTE : AGAIN_MS[Math.min(tries++, AGAIN_MS.length - 1)]);
        }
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
        if (!load()) goBack();
        onChange();
        // The page asks how it goes
        look({ again: true });
    }

    function removeLicence() {
        stop();
        write({ licence: undefined, owner: undefined });
        fields = refusal = problem = null;
        onChange();
    }

    /** Keeps the version of before this one, when that one worked for a while or there is no other */
    function keep(older) {
        if (!older || older.header.version === running.header.version) return;
        if (!older.isCalm && fs.existsSync(previous)) return;
        try {
            fs.writeFileSync(previous, older.bytes);
        } catch (error) {
            logger.warn('[Front Row] The version of before was not kept', { error: error.message });
        }
    }

    /** Takes a file that somebody sends. The one that runs stays when this one is not right. */
    function setPackage(bytes) {
        if (!fields) throw new FrontRowError('Fill in your licence first', 'licence');
        const [before, older] = [problem, running];
        const next = `${file}.tmp`;
        try {
            // On the disk first: what runs now has to be there after a restart too
            save(() => fs.writeFileSync(next, bytes, { flush: true }));
            if (!load({ bytes })) {
                if (!fields) return onChange(); // Withdrawn: status() tells it
                const { message } = problem;
                problem = before;
                throw new FrontRowError(sentence(message), 'file');
            }
            keep(older);
            save(() => fs.renameSync(next, file));
        } catch (error) {
            fs.rmSync(next, { force: true });
            throw error;
        }
        onChange();
    }

    /**
     * For the admin. Without the details that were filled in, apart from the name.
     * @param {{isAsked?: boolean}} [options] - isAsked: somebody looked for a newer version just
     *   now, and wants to know at once that it did not work
     */
    function status({ isAsked = false } = {}) {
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
        const isTrouble =
            trouble && (!running || isAsked || Date.now() - trouble.since > PATIENT_MS);
        const now = running?.header.version;
        const skipped = now && memory.bad.all().find(version => isHigher(version, now));
        // Without a file it matters why it does not come
        const what =
            (isUnreadable &&
                'Your licence and settings could not be read. Put back Front Row under Backups, or fill in your licence again. The old file is kept') ||
            (refusal && sentence(refusal)) ||
            (problem && problem.code !== 'no_file' && sentence(problem.message)) ||
            (isTrouble && trouble.message) ||
            (skipped &&
                `Version ${skipped} did not work on your server, so version ${now} stays on`) ||
            (locked &&
                `Version ${locked} is there, but your licence does not open it. Please ask for a new licence`) ||
            (problem && !looking && sentence(problem.message));
        return {
            available: true,
            state,
            ...(fields && {
                licence: {
                    id: fields.id,
                    name: stored.owner?.name || fields.to,
                    updatesUntil: fields.updates_until || null,
                },
                fetches: canFetch(),
                busy: !!looking,
            }),
            ...(running && { version: now }),
            ...(what && { problem: what }),
        };
    }

    /** What a screen has to know to load the extras; nothing when there are none */
    const forScreens = () => (running ? { version: running.header.version } : undefined);

    /**
     * An error that nobody caught. When it is from the closed part, only that stops.
     * @returns {boolean} Whether Posterrama can go on
     */
    function blame(error) {
        if (!isOurs(error)) {
            // Perhaps it is all the same, so this start did not end well
            isGoingDown = true;
            return false;
        }
        logger.error('[Front Row] An error that nobody caught', { error: error.message });
        // It can come late, from a version that was stopped before
        if (!running || !isOurs(error, sourceOf(running.header.version))) return true;
        const one = running;
        running = null;
        end(one);
        memory.doesNotWork(one.header.version);
        problem = { code: 'failed', message: 'Front Row stopped after an error' };
        goBack();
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
        replaceScreen,
        /** Whether the extras that run now have this page of the admin */
        hasPage: name => !!running?.files.has(`public/${name}`),
        look,
        forScreens,
        blame,
        leaving,
        router,
    };
}

/** Whether an error is from the closed part. That can be in its cause only, as with fetch(). */
function isOurs(error, source = SOURCE) {
    for (let one = error, deep = 0; one && deep < 5; one = one.cause, deep++)
        if (String(one.stack).includes(source)) return true;
    return false;
}

/** As numbers: 1.10 is above 1.9 */
const isHigher = (one, other) => one.localeCompare(other, 'en', { numeric: true }) > 0;

/** The messages of the licence are half a sentence */
const sentence = text => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

module.exports = { FrontRowError, createFrontRow };
