const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');

// Loads modules in a fresh process and prints the folders they use
function folders(env) {
    const script = `
        const paths = require('./config/paths');
        const out = { ...paths };
        out.devices = require('./utils/deviceStore').storePath;
        console.log('RESULT' + JSON.stringify(out));
        process.exit(0);`;
    const output = execFileSync(process.execPath, ['-e', script], {
        cwd: root,
        env: { PATH: process.env.PATH, ...env },
        encoding: 'utf8',
    });
    return JSON.parse(output.split('RESULT')[1]);
}

test('without a choice, everything stays in the folder of the app', () => {
    expect(folders({})).toMatchObject({
        APP_DIR: root,
        DATA_DIR: root,
        CONFIG_FILE: path.join(root, 'config.json'),
        ENV_FILE: path.join(root, '.env'),
        IN_CONTAINER: false,
        IN_PROGRAM: false,
    });
});

test('POSTERRAMA_DATA_DIR moves the files of the user', () => {
    expect(folders({ POSTERRAMA_DATA_DIR: '/somewhere/data' })).toMatchObject({
        APP_DIR: root,
        CONFIG_FILE: path.resolve('/somewhere/data/config.json'),
        ENV_FILE: path.resolve('/somewhere/data/.env'),
    });
});

test('no module looks for the files of the user in the folder of the app', () => {
    const files = [];
    const visit = file => {
        if (fs.statSync(file).isDirectory())
            fs.readdirSync(file).forEach(name => visit(path.join(file, name)));
        else if (file.endsWith('.js')) files.push(file);
    };
    for (const name of 'server.js lib routes services sources middleware utils config'.split(' '))
        if (fs.existsSync(path.join(root, name))) visit(path.join(root, name));

    const own =
        /require(\.resolve)?\(['"][./]+config\.json|__dirname[^)\n]*['"/](\.env|config\.json|devices\.json|profiles\.json|sessions|media|image_cache|cache|logs|backups)['"]/;
    const wrong = files.filter(file => own.test(fs.readFileSync(file, 'utf8')));
    expect(wrong.map(file => path.relative(root, file))).toEqual([]);
});
