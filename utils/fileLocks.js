/**
 * Whoever changes config.json or .env reads the file, changes it and writes it back. Two of those at
 * the same time would lose one of the changes, so everybody takes their turn here.
 * Whoever needs both takes config.json first.
 */
const { createMutex } = require('./asyncMutex');

module.exports = {
    configFile: createMutex(),
    envFile: createMutex(),
};
