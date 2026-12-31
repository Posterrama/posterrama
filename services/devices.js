/**
 * The players of a home cinema that Posterrama can follow, by their type in the settings. `follow`
 * gives something with the outside of PlayerPoller. `test` gives a sentence for the owner, or fails;
 * what went wrong is such a sentence too when the error has `isPlain`.
 */

const { KALEIDESCAPE, ZIDOO, DUNE, R_VOLUTION, DEVICE_TYPES } = require('../lib/players');
const { KaleidescapeConnection, testKaleidescape } = require('./kaleidescape');
const { readZidoo, testZidoo } = require('./zidoo');
const { readDune, testDune } = require('./dune');
const PlayerPoller = require('./playerPoller');

// These do not tell anything by themselves
const LOOK_MS = 5000;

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

/** For a player that has to be asked again and again */
const polled =
    read =>
    ({ server, finish }) =>
        new PlayerPoller({
            // For the log, which people send along when they ask for help: not what they call it
            name: `${DEVICE_TYPES[server.type].name} (${server.id})`,
            getServer: () => server,
            pollInterval: LOOK_MS,
            read: async () => {
                try {
                    return await finish(await read(server));
                } catch (error) {
                    // The text can have the address in it
                    const { code, status } = error;
                    throw Object.assign(new Error('No answer'), { code: code || status });
                }
            },
        });

const says = (type, model, isOn = true) => {
    const { name } = DEVICE_TYPES[type];
    // "Dune HD Pro" has the name in it already, and a Zappiti Neo has another one
    const isWhole = type === R_VOLUTION || model.toLowerCase().startsWith(name.toLowerCase());
    const about = model && isWhole ? model : `${name} ${model}`;
    return `${about.trim()} answers${isOn ? '' : ', and is in standby now'}`;
};
const tryDune = type => async server => {
    const { model, isOn } = await testDune(server);
    return says(type, model, isOn);
};

/** @type {Object<string, {follow: (options: any) => any, test: (server: any) => Promise<string>}>} */
const DEVICES = {
    [KALEIDESCAPE]: {
        follow: options => new KaleidescapeConnection(options),
        test: tryKaleidescape,
    },
    [ZIDOO]: {
        follow: polled(readZidoo),
        test: async server => says(ZIDOO, (await testZidoo(server)).model),
    },
    [DUNE]: { follow: polled(readDune), test: tryDune(DUNE) },
    [R_VOLUTION]: { follow: polled(readDune), test: tryDune(R_VOLUTION) },
};

module.exports = { DEVICES };
