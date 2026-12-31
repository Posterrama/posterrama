/**
 * The players of a home cinema that Posterrama can follow, by their type in the settings. `follow`
 * gives something with the outside of PlayerPoller; `test` says what it found or fails.
 * @type {Object<string, {follow: (options: any) => any, test: (server: any) => Promise<any>}>}
 */
const DEVICES = {};

module.exports = { DEVICES };
