/** Taking over the settings of another Posterrama, as the process that the program starts for it */
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RESULT, findSource } = require('../../desktop/src/take-over');

const root = path.resolve(__dirname, '../..');
let dir, data, other;
beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-take-over-')));
    data = path.join(dir, 'mine');
    other = path.join(dir, 'other');
    fs.mkdirSync(data);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (folder, files) => {
    fs.mkdirSync(folder, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(`${folder}/${name}`, text);
};
const example = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
const config = extra => JSON.stringify({ ...example, ...extra });
const read = name => fs.readFileSync(path.join(data, name), 'utf8');
const { JEST_WORKER_ID: _worker, ...env } = process.env;
const takeOver = chosen =>
    new Promise(resolve => {
        const script = path.join(root, 'desktop/src/take-over.js');
        execFile(
            process.execPath,
            [script, root, chosen],
            { env: { ...env, NODE_ENV: 'production', POSTERRAMA_DATA_DIR: data } },
            (error, stdout) => resolve(JSON.parse(stdout.split(RESULT)[1].split('\n')[0]))
        );
    });

test('takes the newest backup, and keeps what was there', async () => {
    write(data, { 'config.json': config({ serverPort: 4000 }), '.env': 'ADMIN_USERNAME=mine\n' });
    write(`${other}/backups/config/20260101-030000`, { 'config.json': config({}) });
    write(`${other}/backups/config/20260202-030000`, {
        'config.json': config({ serverPort: 4555 }),
        '.env': 'ADMIN_USERNAME=theirs\n',
        'devices.json': '[]',
        'unknown.txt': 'not of Posterrama',
    });
    expect(await takeOver(other)).toEqual({ files: ['config.json', 'devices.json', '.env'] });
    expect(JSON.parse(read('config.json')).serverPort).toBe(4555);
    expect(read('.env')).toContain('theirs');
    expect(fs.existsSync(path.join(data, 'unknown.txt'))).toBe(false);

    const kept = fs.readdirSync(path.join(data, 'backups/config'));
    const safety = kept.find(name => name.endsWith('-pre-restore'));
    expect(read(`backups/config/${safety}/.env`)).toContain('mine');
});

test('a damaged backup is refused, and nothing changes', async () => {
    write(data, { 'config.json': config({ serverPort: 4000 }), '.env': 'ADMIN_USERNAME=mine\n' });
    write(other, { 'config.json': '{ "half":', '.env': 'ADMIN_USERNAME=theirs\n' });
    expect((await takeOver(other)).error).toContain('damaged');
    expect(read('.env')).toContain('mine');
    expect(JSON.parse(read('config.json')).serverPort).toBe(4000);
});

test('says it when a folder has nothing, or is the one in use', async () => {
    write(other, { 'photo.txt': '' });
    expect((await takeOver(other)).error).toContain('no settings of Posterrama');
    write(data, { 'config.json': config({}) });
    expect((await takeOver(data)).error).toContain('uses already');
});

test('finds the settings from every folder that people would choose', () => {
    const backup = `${other}/backups/config/20260202-030000`;
    write(backup, { 'config.json': '{}' });
    for (const chosen of [other, `${other}/backups`, `${other}/backups/config`, backup])
        expect(path.resolve(findSource(chosen))).toBe(path.resolve(backup));
    // The folder of a running Posterrama is newer than its backups
    write(`${other}/Data`, { 'config.json': '{}' });
    expect(findSource(other)).toBe(path.join(other, 'Data'));
    expect(findSource(data)).toBeNull();
});
