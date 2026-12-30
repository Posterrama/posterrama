'use strict';
/*
 * Checks a licence of Countersign in Node.js. The same rules as countersign/licence.py, with node:crypto only: no internet,
 * no packages. Copy this file into the product. Every message can be shown to the customer.
 *
 *   const d = licence.read('myproduct', pastedText, PUBLIC_KEYS, WITHDRAWN);   // throws licence.Bad
 *   const { ok, why } = licence.allowed(d, BUILD_DATE);                        // 'YYYY-MM-DD'
 */
const crypto = require('node:crypto');

const MOVE = 30; // days that a licence works on after its installation changed, so nobody stands still
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // without I, L, O and U: easy to read out and to type
// eslint-disable-next-line no-control-regex
const BLANK = /[\s\x1c-\x1f\x85\u200b\ufeff>]/g; // what a mail program or a page puts between the letters
const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isMap = x => typeof x === 'object' && x !== null && !Array.isArray(x);
const isSlug = x => typeof x === 'string' && SLUG.test(x);

/** The text is not a licence of this product. */
class Bad extends Error {
    constructor(message) {
        super(message);
        this.name = 'Bad';
    }
}

/** A good licence, but of another installation. It keeps working here for MOVE days: see read(). */
class Moved extends Bad {}

/** A good licence, but the buyer still has to say who they are, or what was filled in does not belong to it. */
class NotOwner extends Bad {}

/** The signed fields. Nothing in the text is believed, or even read as JSON, before the signature is right. */
function unwrap(product, text, keys, kind = 'licence') {
    if (!isSlug(product) || !['licence', 'withdrawn'].includes(kind))
        throw new TypeError('unknown product or kind');
    const name = `${product.toUpperCase()} ${kind === 'licence' ? 'LICENCE' : 'WITHDRAWN LICENCES'}`;
    const begin = `-----BEGIN ${name}-----`;
    const to = String(text).indexOf(`-----END ${name}-----`, String(text).indexOf(begin));
    const from = to < 0 ? -1 : String(text).lastIndexOf(begin, to); // half a copy before the whole one does not matter
    const inside = from < 0 || to < 0 ? '' : String(text).slice(from + begin.length, to);
    if (!inside || inside.length > 400000)
        throw new Bad('this is not a licence, paste everything from BEGIN to END');
    // mail programs fold lines and put > in front; Buffer is lenient, so the letters are checked here
    const m =
        /^((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)\.([A-Za-z0-9+/]{512})$/.exec(
            inside.replace(BLANK, '')
        );
    if (!m) throw new Bad('the licence is damaged, copy it again');
    const raw = Buffer.from(m[1], 'base64');
    const sig = Buffer.from(m[2], 'base64');
    const head = Buffer.from(`${product}-${kind}-1\n`);
    const good = keys.some(k => {
        const key = crypto.createPublicKey({
            key: Buffer.from(k, 'base64'),
            format: 'der',
            type: 'spki',
        });
        return (
            key.asymmetricKeyType === 'rsa' &&
            key.asymmetricKeyDetails.modulusLength === 3072 &&
            crypto.verify('sha256', raw, key, sig)
        );
    });
    if (!good || !raw.subarray(0, head.length).equals(head))
        throw new Bad('this licence was not issued for this product, or it was changed');
    return JSON.parse(raw.subarray(head.length).toString('utf8'));
}

/** A real calendar day written as YYYY-MM-DD. */
function isDay(x) {
    if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
    const t = new Date(`${x}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === x;
}

/** What is wrong with the fields, or ''. A field that this version does not know is left alone. */
function problems(d) {
    if (!isMap(d)) return 'no fields';
    const { limits, features = [], bound = {} } = d;
    if (typeof d.id !== 'string' || !/^[A-Z]{2,4}-\d{4}-\d{6}$/.test(d.id))
        return 'no valid number';
    if (typeof d.to !== 'string' || !d.to.trim()) return 'no name';
    if (!isSlug(d.edition)) return 'no edition';
    if (has(d, 'term') && !isSlug(d.term)) return 'no valid term';
    if (has(d, 'seller')) {
        // who sold it: name, address, mail, and kvk, vat and site when there is one
        const s = d.seller;
        if (
            !isMap(s) ||
            !['name', 'address', 'mail'].every(k => has(s, k)) ||
            Object.keys(s).length > 12 ||
            !Object.entries(s).every(
                ([k, v]) =>
                    isSlug(k) &&
                    typeof v === 'string' &&
                    v.trim() === v &&
                    v &&
                    [...v].length <= 200
            )
        ) {
            return 'no valid seller';
        }
    }
    if (has(d, 'owner')) {
        const o = d.owner;
        if (
            !isMap(o) ||
            !Array.isArray(o.asks) ||
            o.asks.length > 12 ||
            !o.asks.every(isSlug) ||
            new Set(o.asks).size !== o.asks.length ||
            !(o.asks.includes('code') || o.asks.includes('order')) ||
            typeof o.salt !== 'string' ||
            !/^[A-Za-z0-9+/]{22}==$/.test(o.salt) ||
            typeof o.check !== 'string' ||
            !/^[A-Za-z0-9+/]{43}=$/.test(o.check)
        )
            return 'no valid buyer';
    }
    if (
        !isMap(limits) ||
        Object.entries(limits).some(
            ([k, v]) => !isSlug(k) || (v !== null && (!Number.isInteger(v) || v < 1))
        )
    )
        return 'no valid limits';
    if (!Array.isArray(features) || !features.every(isSlug)) return 'no valid features';
    if (
        !isMap(bound) ||
        Object.entries(bound).some(([k, v]) => !isSlug(k) || typeof v !== 'string' || !v)
    )
        return 'no valid binding';
    if (
        !isDay(d.issued) ||
        (has(d, 'updates_until') && (!isDay(d.updates_until) || d.updates_until < d.issued))
    )
        return 'no valid dates';
    if (has(d, 'ends') && (!isDay(d.ends) || d.ends < d.issued)) return 'no valid end date';
    if (
        has(d, 'grace') &&
        (!has(d, 'ends') || !Number.isInteger(d.grace) || d.grace < 1 || d.grace > 366)
    )
        return 'no valid grace period';
    if (has(d, 'download')) {
        // opens the files of the product up to and including that month, see download.cjs
        const x = d.download;
        if (
            !isMap(x) ||
            Object.keys(x).length !== 3 ||
            !Number.isInteger(x.id) ||
            x.id < 1 ||
            typeof x.until !== 'string' ||
            !isDay(`${x.until}-01`) ||
            x.until > '2099-12' ||
            typeof x.key !== 'string' ||
            !/^[0-9a-f]{64}$/.test(x.key)
        )
            return 'no valid key for the download';
    }
    return '';
}

function letters(product, what, text, count) {
    const n = BigInt(
        `0x${crypto.createHash('sha256').update(`${product}-${what}-1\n${text}`).digest('hex')}`
    );
    return Array.from(
        { length: count },
        (_, i) => LETTERS[Number((n >> BigInt(251 - 5 * i)) & 31n)]
    ).join('');
}
const grouped = x => x.match(/.{4}/g).join('-');

/**
 * The code of this installation, to show to the customer. `facts`: what no other installation has and a copy cannot take
 * along. The same facts always give the same code, and the facts cannot be found back in it.
 */
function installationCode(product, ...facts) {
    if (!facts.length || !facts.every(x => typeof x === 'string' && x.trim()))
        throw new TypeError('an installation needs something of its own');
    const body = letters(product, 'installation', facts.map(x => x.trim()).join('\n'), 16);
    return grouped(body + letters(product, 'check', body, 4));
}

/** An answer without the differences that do not matter: capitals, spaces, dots and accents. */
function tidyOwner(what, value) {
    const x = String(value || '').normalize('NFKD');
    if (what === 'mail') return x.replace(/[\s\x1c-\x1f\x85\u200b\ufeff]/g, '').toLowerCase(); // eslint-disable-line no-control-regex
    const y = x.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
    return ['code', 'order'].includes(what) ? y.replace(/O/g, '0').replace(/[IL]/g, '1') : y;
}

/** What the licence holds of these answers. Slow on purpose: whoever has only the licence cannot find them by trying. */
function ownerCheck(product, asks, salt, owner) {
    const text = `${product}-owner-1\n${asks.map(k => `${k}=${tidyOwner(k, owner[k])}\n`).join('')}`;
    return crypto.scryptSync(text, Buffer.from(salt, 'base64'), 32, {
        N: 2 ** 15,
        r: 8,
        p: 1,
        maxmem: 2 ** 26,
    });
}

/**
 * The fields of a licence, or a Bad with a sentence for the customer. `installation`: the code of this installation. A
 * licence for one installation is refused everywhere else, and also when the product forgets to say which one it is.
 * `moved`: the day on which this installation first got a Moved for this licence. The product keeps that day; from then the
 * licence works for MOVE more days, while the customer asks for a new one. A trial does not move.
 * `owner`: what the buyer filled in, such as { name, mail, order }; the product decides what. Missing or wrong gives NotOwner.
 * The product keeps the answers and gives them every time.
 */
function read(
    product,
    text,
    keys,
    withdrawn = [],
    installation = null,
    { moved = null, today = new Date().toISOString().slice(0, 10), owner = null } = {}
) {
    const d = unwrap(product, text, keys);
    const problem = problems(d);
    if (problem) throw new Bad(`this licence is incomplete: ${problem}`);
    if (withdrawn.includes(d.id))
        throw new Bad('this licence was withdrawn, please ask for a new one');
    if (has(d, 'owner')) {
        const { asks, salt, check } = d.owner;
        if (!isMap(owner) || !asks.every(k => tidyOwner(k, owner[k])))
            throw new NotOwner('please fill in the details of the buyer');
        if (
            !crypto.timingSafeEqual(
                ownerCheck(product, asks, salt, owner),
                Buffer.from(check, 'base64')
            )
        ) {
            throw new NotOwner(
                'these details do not belong to this licence, please use exactly those from the mail with your licence'
            );
        }
    } else if (owner !== null && owner !== undefined)
        throw new Bad('this licence has no buyer, please ask for a new one');
    const mine = (d.bound || {}).installation || null;
    if ((mine || installation) && mine !== installation) {
        const why = 'this licence belongs to another installation, please ask for a new one';
        if (!mine || !installation || (has(d, 'ends') && has(d, 'updates_until')))
            throw new Bad(why);
        const days = isDay(moved) ? (Date.parse(today) - Date.parse(moved)) / 864e5 : -1;
        if (days < 0 || days > MOVE) throw new Moved(why);
    }
    return d;
}

/**
 * May this build of the paid part run? What was bought once never stops: it covers every build made up to and including
 * updates_until. A subscription and a trial stop after `ends`, plus the days of grace. Days are calendar days in UTC.
 */
function allowed(d, built, { fixFor = null, today = new Date().toISOString().slice(0, 10) } = {}) {
    const now = today > built ? today : built; // setting the clock back before the build does not help
    let last = d.ends;
    if (d.ends) {
        const t = new Date(`${d.ends}T00:00:00Z`);
        t.setUTCDate(t.getUTCDate() + (d.grace || 0));
        last = t.toISOString().slice(0, 10);
        if (now > last) return { ok: false, why: `this licence ended on ${d.ends}` };
    }
    if (d.updates_until && (fixFor || built) > d.updates_until) {
        return {
            ok: false,
            why: `this version is newer than your updates (until ${d.updates_until}); your earlier version keeps working`,
        };
    }
    if (d.ends && now > d.ends)
        return {
            ok: true,
            why: `this licence ended on ${d.ends} and works until ${last}, please renew it`,
        };
    return { ok: true, why: 'ok' };
}

/** Is this feature in the licence? */
const hasFeature = (d, feature) => (d.features || []).includes(feature);

/** Do `used` of these fit? null in the licence means without a limit; what the licence does not name, it does not give. */
const room = (d, what, used) =>
    has(d.limits, what) && (d.limits[what] === null || used <= d.limits[what]);

/** Was the licence made for this one (a domain)? True when the licence is not bound to any. */
const boundTo = (d, what, value) => !has(d.bound || {}, what) || d.bound[what] === value;

module.exports = {
    Bad,
    Moved,
    NotOwner,
    MOVE,
    unwrap,
    read,
    installationCode,
    problems,
    allowed,
    has: hasFeature,
    room,
    boundTo,
};
