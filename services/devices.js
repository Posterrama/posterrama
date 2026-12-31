/**
 * The players of a home cinema that Posterrama can follow, by their type in the settings. `follow`
 * gives something with the outside of PlayerPoller. `test` gives a sentence for the owner, or fails;
 * what went wrong is such a sentence too when the error has `isPlain`.
 */

const { KALEIDESCAPE } = require('../lib/players');
const { KaleidescapeConnection, testKaleidescape } = require('./kaleidescape');

const plainly = message => Object.assign(new Error(message), { isPlain: true });

async function tryKaleidescape(server) {
    try {
        const { model, name, isOn } = await testKaleidescape(server);
        const about = ['Kaleidescape', model, name && `“${name}”`].filter(Boolean).join(' ');
        return isOn ? `${about} answers` : `${about} answers, and is in standby now`;
    } catch (error) {
        if (error.isServer)
            throw plainly(
                `This Kaleidescape${error.model ? ` (${error.model})` : ''} keeps the films but does not play them. Type the address of the player itself.`
            );
        throw error;
    }
}

/** @type {Object<string, {follow: (options: any) => any, test: (server: any) => Promise<string>}>} */
const DEVICES = {
    [KALEIDESCAPE]: {
        follow: options => new KaleidescapeConnection(options),
        test: tryKaleidescape,
    },
};

module.exports = { DEVICES };
