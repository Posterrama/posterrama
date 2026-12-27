/**
 * Secret inputs (tokens, API keys, passwords) of the Media Sources panels.
 *
 * Rules:
 * - The server never sends a stored secret to the browser. The field then shows a mask.
 * - What the user types is kept in memory only: never in localStorage, never in the console.
 * - `typed()` is the single source for "send this secret". It returns undefined unless the user
 *   entered something since the last successful save, so a mask or marker can never be sent.
 * - Testing a connection does not change this state. Only `markSaved()` does.
 */

const MASK_CHARS = /[•●]/g;
const MARKERS = new Set(['EXISTING_TOKEN', 'EXISTING_PASSWORD', 'stored_key', 'true']);
const LEGACY_STORAGE_KEYS = [
    'plex_token_temp',
    'jf_apikey_temp',
    'tmdb_apikey_temp',
    'romm_password_temp',
];

export const SECRET_MASK = '•'.repeat(20);

/**
 * Reduce a field value to what the user really entered ('' when it is only a mask or marker).
 * @param {unknown} value
 * @returns {string}
 */
export function cleanSecret(value) {
    if (typeof value !== 'string') return '';
    const cleaned = value.replace(MASK_CHARS, '').trim();
    return MARKERS.has(cleaned) ? '' : cleaned;
}

/** Earlier versions kept secrets in localStorage; remove what they left behind. */
export function purgeStoredSecrets(storage) {
    try {
        const target = storage || window.localStorage;
        LEGACY_STORAGE_KEYS.forEach(key => target.removeItem(key));
    } catch (_) {
        /* storage unavailable: nothing to clean up */
    }
}

/**
 * @param {Record<string, { ids: string[], empty: string, stored: string }>} fields
 *   ids: possible element ids; empty/stored: placeholder texts
 * @param {(id: string) => HTMLInputElement | null} [getElement]
 */
export function createSecretFields(fields, getElement = id => document.getElementById(id)) {
    const state = {};
    Object.keys(fields).forEach(name => {
        state[name] = { typed: '', stored: false };
    });
    const wired = new WeakSet();

    const element = name => {
        for (const id of fields[name].ids) {
            const el = getElement(id);
            if (el) return el;
        }
        return null;
    };

    const showMask = (name, el) => {
        const { stored } = state[name];
        el.value = stored ? SECRET_MASK : '';
        el.setAttribute('placeholder', stored ? fields[name].stored : fields[name].empty);
        el.classList.toggle('token-masked', stored);
    };

    const wire = (name, el) => {
        if (wired.has(el)) return;
        wired.add(el);
        el.addEventListener('input', () => {
            state[name].typed = cleanSecret(el.value);
        });
        // Typing should replace the mask instead of being appended to it
        el.addEventListener('focus', () => {
            if (state[name].stored && !state[name].typed) el.select?.();
        });
        // Leaving the field without entering anything keeps the stored secret, so show that
        el.addEventListener('blur', () => {
            if (!state[name].typed) showMask(name, el);
        });
    };

    return {
        /**
         * Reflect whether the server has a secret. Keeps an unsaved typed secret in place.
         * @param {string} name
         * @param {boolean} stored
         */
        render(name, stored) {
            state[name].stored = !!stored;
            const el = element(name);
            if (!el) return;
            wire(name, el);
            if (!state[name].typed) showMask(name, el);
        },
        /** The secret typed since the last successful save, or undefined. */
        typed(name) {
            return state[name].typed || undefined;
        },
        /** True when a secret is stored on the server or typed in the field. */
        hasValue(name) {
            return state[name].stored || !!state[name].typed;
        },
        /**
         * Call after the server accepted `value`. A newer value typed meanwhile stays pending.
         * @param {string} name
         * @param {string | undefined} value
         */
        markSaved(name, value) {
            if (!value) return;
            state[name].stored = true;
            if (state[name].typed !== value) return;
            state[name].typed = '';
            const el = element(name);
            if (el) showMask(name, el);
        },
    };
}
