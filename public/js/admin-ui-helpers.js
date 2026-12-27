/**
 * Small UI helpers shared by the admin interface.
 */

const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isShown(el) {
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    return !el.hidden && style.display !== 'none' && style.visibility !== 'hidden';
}

/** Elements inside a dialog that Tab can reach, in document order. */
function focusableIn(root) {
    return Array.from(root.querySelectorAll(FOCUSABLE)).filter(el => {
        for (let node = el; node && node !== root; node = node.parentElement) {
            if (!isShown(node)) return false;
        }
        return true;
    });
}

/**
 * Keyboard and focus behaviour for every .modal-overlay on the page, however it is opened:
 * focus moves into the dialog, Tab stays inside, Escape closes it, and closing it returns the
 * focus to where it was.
 * @param {Document} [doc]
 * @returns {() => void} stops watching
 */
export function watchModals(doc = document) {
    const view = doc.defaultView;
    const stack = []; // open dialogs, the last one is on top: { overlay, returnTo }
    let lastOutside = null;

    const top = () => stack[stack.length - 1];

    const sync = () => {
        const open = Array.from(doc.querySelectorAll('.modal-overlay')).filter(isShown);
        // Closed dialogs, topmost first
        for (let i = stack.length - 1; i >= 0; i--) {
            const { overlay, returnTo } = stack[i];
            if (open.includes(overlay)) continue;
            const wasTop = i === stack.length - 1;
            stack.splice(i, 1);
            const active = doc.activeElement;
            const focusLost = !active || active === doc.body || overlay.contains(active);
            if (wasTop && focusLost && returnTo?.isConnected) returnTo.focus();
        }
        for (const overlay of open) {
            if (stack.some(entry => entry.overlay === overlay)) continue;
            const parent = top()?.overlay;
            const active = doc.activeElement;
            const returnTo =
                active && active !== doc.body && !overlay.contains(active)
                    ? active
                    : parent?.__lastFocus || lastOutside;
            stack.push({ overlay, returnTo });
            if (!overlay.contains(active)) {
                const items = focusableIn(overlay);
                const first =
                    items.find(el => !el.matches('.modal-close, [data-close-modal]')) || items[0];
                first?.focus();
            }
        }
    };

    const onFocusIn = e => {
        const overlay = e.target.closest?.('.modal-overlay');
        if (overlay) overlay.__lastFocus = e.target;
        else lastOutside = e.target;
    };

    const onKeyDown = e => {
        const overlay = top()?.overlay;
        if (!overlay || !isShown(overlay)) return;
        if (e.key === 'Escape') {
            if (e.defaultPrevented) return;
            const close = overlay.querySelector('.modal-close, [data-close-modal]');
            // Dialogs without a close button handle Escape themselves
            if (!close) return;
            e.preventDefault();
            e.stopPropagation();
            close.click();
        } else if (e.key === 'Tab') {
            const items = focusableIn(overlay);
            if (!items.length) {
                e.preventDefault();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = doc.activeElement;
            if (!overlay.contains(active) || (e.shiftKey ? active === first : active === last)) {
                e.preventDefault();
                (e.shiftKey ? last : first).focus();
            }
        }
    };

    const observer = new view.MutationObserver(records => {
        const relevant = records.some(r =>
            r.type === 'childList'
                ? [...r.addedNodes, ...r.removedNodes].some(n =>
                      n.classList?.contains('modal-overlay')
                  )
                : r.target.classList.contains('modal-overlay')
        );
        if (relevant) sync();
    });
    observer.observe(doc.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['class', 'hidden', 'style'],
    });
    doc.addEventListener('focusin', onFocusIn);
    doc.addEventListener('keydown', onKeyDown);
    sync();

    return () => {
        observer.disconnect();
        doc.removeEventListener('focusin', onFocusIn);
        doc.removeEventListener('keydown', onKeyDown);
    };
}

/**
 * Show a message that may contain <strong>, <em>, <code> or <br>. Other tags and all attributes are dropped.
 */
export function setRichText(el, message) {
    const doc = el.ownerDocument;
    const source = doc.createElement('template');
    source.innerHTML = String(message ?? '');
    const copy = (from, to) => {
        for (const node of from.childNodes) {
            if (node.nodeType === 3) {
                to.appendChild(doc.createTextNode(node.data));
            } else if (node.nodeType === 1) {
                const allowed = ['STRONG', 'EM', 'CODE', 'BR'].includes(node.tagName);
                const target = allowed ? doc.createElement(node.tagName) : to;
                if (allowed) to.appendChild(target);
                copy(node, target);
            }
        }
    };
    el.replaceChildren();
    copy(source.content, el);
}

/**
 * Copy text to the clipboard. navigator.clipboard only exists on HTTPS and localhost, while
 * Posterrama usually runs on plain HTTP in a home network.
 * @returns {Promise<boolean>} whether the text was copied
 */
export async function copyText(text, doc = document) {
    const value = String(text ?? '');
    try {
        await doc.defaultView.navigator.clipboard.writeText(value);
        return true;
    } catch (_) {
        /* not available or not allowed: use a temporary text field */
    }
    const previous = doc.activeElement;
    const area = doc.createElement('textarea');
    area.value = value;
    area.readOnly = true;
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    // Inside the open dialog, if any, so its focus handling does not interfere
    (previous?.closest?.('.modal-overlay') || doc.body).appendChild(area);
    area.select();
    let copied = false;
    try {
        copied = doc.execCommand('copy');
    } catch (_) {
        /* not supported */
    }
    area.remove();
    previous?.focus?.();
    return copied;
}

/** Escape a value for use in HTML text or a quoted attribute. */
export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/** The example configuration ships with this value; treat it as "not filled in". */
export function realAddress(value) {
    return value === 'your-server-address' ? '' : (value ?? '');
}

function isRendered(el) {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
        if (!isShown(node)) return false;
    }
    return true;
}

function fieldLabel(input) {
    const row = input.closest('.form-row, .form-group, .inline-field');
    const label =
        input.getAttribute('aria-label') ||
        input.labels?.[0]?.textContent ||
        row?.querySelector('label')?.textContent ||
        input.placeholder ||
        'This field';
    return label.replace(/\s+/g, ' ').replace(/:\s*$/, '').trim();
}

/**
 * Find the first field in a form section that cannot be saved as it is. Fields the user cannot see
 * or change are skipped, so they never block a save.
 * @param {Element} root
 * @returns {{input: HTMLInputElement, message: string}|null}
 */
export function findInvalidField(root) {
    const inputs = root?.querySelectorAll(
        'input[type="number"], input[type="time"], input[type="url"]'
    );
    for (const input of inputs || []) {
        if (input.disabled || !isRendered(input)) continue;
        const value = input.value.trim();
        const label = `"${fieldLabel(input)}"`;
        if (input.type === 'time') {
            if (!value) return { input, message: `${label} needs a time` };
        } else if (input.type === 'url') {
            if (value && !/^https?:\/\/[^\s/]+/i.test(value)) {
                return { input, message: `${label} must start with http:// or https://` };
            }
        } else {
            const min = input.min === '' ? -Infinity : Number(input.min);
            const max = input.max === '' ? Infinity : Number(input.max);
            const whole = Number.isInteger(Number(input.step || 1));
            const n = Number(value);
            // An unreadable number also gives an empty value
            if (value !== '' && n >= min && n <= max && (!whole || Number.isInteger(n))) continue;
            const range = Number.isFinite(max) ? `from ${min} to ${max}` : `of ${min} or more`;
            const limits = Number.isFinite(min) ? ` ${range}` : '';
            return { input, message: `${label} must be a ${whole ? 'whole ' : ''}number${limits}` };
        }
    }
    return null;
}

/**
 * Make an Error of a refused request, with the explanation the server gave
 * @param {Response} response
 * @param {string} fallback - used when the server gave none
 * @returns {Promise<Error>}
 */
export async function responseError(response, fallback) {
    const body = await response.json().catch(() => null);
    return new Error(body?.error || body?.message || fallback);
}

// Written for every refused request (4xx), next to a line that names the cause. They say neither
// what was refused nor why, so they are only useful in the log viewer.
const REQUEST_LOG = /^\W*(client error( occurred)?|request completed( with error)?)$/i;

/**
 * The log lines that are worth a notification: no bare request lines, and lines that repeat are
 * counted instead of listed again.
 * @param {Array<{level?: string, message?: string}>} logs - newest first
 * @returns {Array<object>} the newest line of each kind, with a `count`
 */
export function logsForNotifications(logs) {
    const kept = new Map();
    for (const log of logs) {
        const message = String(log?.message || '').trim();
        if (REQUEST_LOG.test(message)) continue;
        const key = `${log.level}|${message}`;
        const same = kept.get(key);
        if (same) same.count++;
        else kept.set(key, { ...log, count: 1 });
    }
    return [...kept.values()];
}

/**
 * Check a list of release years, such as "1995, 2015-2025"
 * @param {string} input
 * @returns {string|undefined} the tidied list; undefined when empty
 * @throws {Error} with an explanation when a part is not a year or range
 */
export function parseYearExpression(input) {
    const parts = String(input || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    const tokens = parts.map(part => {
        const [, from, to = from] = part.match(/^(\d{4})(?:\s*-\s*(\d{4}))?$/) || [];
        if (!from || Number(from) < 1900 || Number(to) < Number(from)) {
            throw new Error(
                `Release Years: "${part}" is not a year or range. Use for example 1995, 2015-2025.`
            );
        }
        return part.includes('-') ? `${from}-${to}` : from;
    });
    return tokens.length ? tokens.join(', ') : undefined;
}

// A display reports every 20 seconds, and at least once a minute in a background tab
const DEVICE_SILENT_AFTER_MS = 3 * 60 * 1000;

/**
 * Whether a device reported recently enough to call it online
 * @param {{wsConnected?: boolean, lastSeenAt?: string}} device
 * @param {number} [now]
 * @returns {boolean}
 */
export function deviceSeenRecently(device, now = Date.now()) {
    if (device?.wsConnected) return true;
    const last = Date.parse(device?.lastSeenAt || 0) || 0;
    return now - last <= DEVICE_SILENT_AFTER_MS;
}
