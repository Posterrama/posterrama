/**
 * Deep merge utility to replace lodash.merge
 * Recursively merges objects, arrays are replaced (not merged).
 * Keys that reach an object's prototype are skipped: input often is parsed request JSON.
 */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function deepMerge(target, ...sources) {
    if (!sources.length) return target;
    const source = sources.shift();

    if (isObject(target) && isObject(source)) {
        for (const key of Object.keys(source)) {
            if (UNSAFE_KEYS.has(key)) continue;
            if (isObject(source[key])) {
                if (!isObject(target[key])) target[key] = {};
                deepMerge(target[key], source[key]);
            } else {
                target[key] = source[key];
            }
        }
    }

    return deepMerge(target, ...sources);
}

function isObject(item) {
    return item && typeof item === 'object' && !Array.isArray(item);
}

module.exports = deepMerge;
