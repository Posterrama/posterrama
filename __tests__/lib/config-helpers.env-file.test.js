const fs = require('fs');
const os = require('os');
const path = require('path');
const dotenv = require('dotenv');

const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../utils/logger', () => mockLogger);

const { writeEnvFile } = require('../../lib/config-helpers');

describe('writeEnvFile', () => {
    const start = process.cwd();
    let dir;
    const read = () => dotenv.parse(fs.readFileSync('.env'));

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-env-'));
        process.chdir(dir);
        fs.writeFileSync('.env', '# comment\nA=1\nPLEX_TOKEN=old\n', { mode: 0o640 });
    });
    afterEach(() => {
        process.chdir(start);
        fs.rmSync(dir, { recursive: true, force: true });
        delete process.env.PLEX_TOKEN;
    });

    test.each(['plain', 'pass#word', ' spaced ', '"quoted"', "it's # fine", 'a=b=c', 'c:\\new'])(
        'dotenv reads back %p unchanged',
        async value => {
            await writeEnvFile({ PLEX_TOKEN: value });
            expect(read()).toEqual({ A: '1', PLEX_TOKEN: value });
        }
    );

    test('a value cannot add variables of its own', async () => {
        await expect(
            writeEnvFile({ PLEX_TOKEN: 'x\nADMIN_PASSWORD_HASH=evil' })
        ).rejects.toMatchObject({
            statusCode: 400,
        });
        expect(read()).toEqual({ A: '1', PLEX_TOKEN: 'old' });
        await writeEnvFile({ PLEX_TOKEN: 'copied-with-line-break\n' });
        expect(read().PLEX_TOKEN).toBe('copied-with-line-break');
    });

    test('keeps the file mode, and only the owner can read a new file or the backup', async () => {
        await writeEnvFile({ PLEX_TOKEN: 'x' });
        expect(fs.statSync('.env').mode & 0o777).toBe(0o640);
        expect(fs.statSync('.env.backup').mode & 0o077).toBe(0);
        fs.rmSync('.env');
        await writeEnvFile({ PLEX_TOKEN: 'x' });
        expect(fs.statSync('.env').mode & 0o777).toBe(0o600);
    });

    test('keeps a linked file linked and leaves no temporary files', async () => {
        fs.renameSync('.env', 'real.env');
        fs.symlinkSync('real.env', '.env');
        await writeEnvFile({ PLEX_TOKEN: 'x' });
        expect(fs.lstatSync('.env').isSymbolicLink()).toBe(true);
        expect(fs.readFileSync('real.env', 'utf8')).toContain('PLEX_TOKEN=x');
        expect(fs.readdirSync('.').filter(name => name.endsWith('.tmp'))).toEqual([]);
    });

    test('simultaneous writes do not lose values', async () => {
        await Promise.all([
            writeEnvFile({ B: '2' }),
            writeEnvFile({ C: '3' }),
            writeEnvFile({ D: '4' }),
        ]);
        expect(read()).toMatchObject({ A: '1', B: '2', C: '3', D: '4' });
        ['B', 'C', 'D'].forEach(key => delete process.env[key]);
    });

    test('a name that is there twice has one line left, with the new value', async () => {
        fs.appendFileSync('.env', 'export PLEX_TOKEN=older\nB=2\nB=3\n');
        await writeEnvFile({ PLEX_TOKEN: 'new' });
        expect(read()).toEqual({ A: '1', B: '3', PLEX_TOKEN: 'new' });
        expect(fs.readFileSync('.env', 'utf8').match(/PLEX_TOKEN/g)).toHaveLength(1);
    });

    test('does not log the content of an invalid line', async () => {
        fs.appendFileSync('.env', 'loose-secret-value\n');
        await writeEnvFile({ PLEX_TOKEN: 'x' });
        expect(JSON.stringify(Object.values(mockLogger).map(fn => fn.mock.calls))).not.toContain(
            'loose-secret-value'
        );
    });
});
