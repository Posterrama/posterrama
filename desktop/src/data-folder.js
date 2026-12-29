/** What the program has to know about the files of the server. */
const fs = require('fs');
const path = require('path');

const DEFAULT_PORT = 4000;

const read = file => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (_) {
        return '';
    }
};

/** One value of .env, without its quotes */
function envValue(text, key) {
    const line = [...text.matchAll(new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=(.*)$`, 'gm'))].pop();
    if (!line) return '';
    const value = line[1].trim();
    const quoted = /^(['"`])(.*?)\1/.exec(value);
    return quoted ? quoted[2] : value.replace(/\s+#.*$/, '').trim();
}

const asPort = value => {
    const port = Number(value);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : 0;
};

/** The port of the settings, looked up as the server does it */
function wantedPort(dataDir) {
    const fromEnv = asPort(envValue(read(path.join(dataDir, '.env')), 'SERVER_PORT'));
    if (fromEnv) return fromEnv;
    try {
        return (
            asPort(JSON.parse(read(path.join(dataDir, 'config.json'))).serverPort) || DEFAULT_PORT
        );
    } catch (_) {
        return DEFAULT_PORT;
    }
}

/** Whether there is an admin account */
function isSetUp(dataDir) {
    const env = read(path.join(dataDir, '.env'));
    return !!envValue(env, 'ADMIN_USERNAME') && !!envValue(env, 'ADMIN_PASSWORD_HASH');
}

const isEmpty = dataDir =>
    !['.env', 'config.json'].some(name => fs.existsSync(path.join(dataDir, name)));

/**
 * The first start on a computer where the usual port is taken: write the other port in the settings,
 * so that the address of the screens stays the same from the first day. Without this the server
 * makes these files itself.
 */
function writeFirstSettings(dataDir, serverDir, port) {
    if (!isEmpty(dataDir)) return false;
    fs.mkdirSync(dataDir, { recursive: true });
    const env = read(path.join(serverDir, 'config.example.env'));
    const config = JSON.parse(read(path.join(serverDir, 'config.example.json')));
    fs.writeFileSync(
        path.join(dataDir, 'config.json'),
        JSON.stringify({ ...config, serverPort: port }, null, 2),
        { flag: 'wx', mode: 0o600 }
    );
    fs.writeFileSync(
        path.join(dataDir, '.env'),
        env.replace(/^SERVER_PORT=.*$/m, `SERVER_PORT=${port}`),
        { flag: 'wx', mode: 0o600 }
    );
    return true;
}

module.exports = { envValue, isEmpty, isSetUp, wantedPort, writeFirstSettings };
