/**
 * A restored config.json or .env must be in effect at once: otherwise the next save writes the old
 * values from memory over the restored file.
 */

const os = require('os');
const path = require('path');
const fs = require('fs');
const express = require('express');
const request = require('supertest');

jest.mock('../../utils/auditLogger', () => ({
    auditLog: jest.fn(),
    getAuditContext: jest.fn(() => ({})),
}));

describe('POST /api/admin/config-backups/restore (config.json and .env)', () => {
    const touchedEnv = ['POSTERRAMA_BACKUP_ROOT', 'RESTORE_TEST_TOKEN', 'TRUST_PROXY', 'EXTRA_KEY'];
    const envBefore = Object.fromEntries(touchedEnv.map(key => [key, process.env[key]]));
    let root;
    let app;
    let config;
    let hooks;
    const file = name => path.join(root, name);
    const writeConfig = value => {
        fs.writeFileSync(file('config.json'), JSON.stringify(value));
        config.reload();
    };

    beforeEach(() => {
        jest.resetModules();
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-restore-config-'));
        process.env.POSTERRAMA_BACKUP_ROOT = root;
        config = {
            reload() {
                this.config = JSON.parse(fs.readFileSync(file('config.json'), 'utf8'));
                this.mediaServers = this.config.mediaServers;
                this.mqtt = this.config.mqtt;
            },
        };
        hooks = {
            clearCaches: jest.fn(),
            schedulePlaylistRefresh: jest.fn(),
            refreshPlaylist: jest.fn().mockRejectedValue(new Error('server is off')),
            restartMqtt: jest.fn(),
            reloadDisplays: jest.fn(),
        };
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        const backup = require('../../utils/configBackup');
        const { createRestorePreparer } = require('../../lib/apply-restored-file');
        app = express();
        app.use(express.json());
        app.use(
            require('../../routes/config-backups')({
                isAuthenticated: (req, res, next) => next(),
                logger,
                CFG_FILES: backup.FILE_WHITELIST,
                cfgCreateBackup: backup.createBackup,
                cfgRestoreFile: backup.restoreFile,
                prepareRestore: createRestorePreparer({ rootDir: root, config, logger, ...hooks }),
            })
        );
    });

    afterEach(() => {
        for (const key of touchedEnv) {
            if (envBefore[key] === undefined) delete process.env[key];
            else process.env[key] = envBefore[key];
        }
        fs.rmSync(root, { recursive: true, force: true });
    });

    const makeBackup = async () =>
        (await request(app).post('/api/admin/config-backups').expect(200)).body.id;
    const restore = (backupId, name) =>
        request(app).post('/api/admin/config-backups/restore').send({ backupId, file: name });

    test('config.json is used from memory, by the caches, the playlist and the displays', async () => {
        writeConfig({
            mediaServers: [],
            clockWidget: true,
            mqtt: { enabled: false },
            serverPort: 4000,
        });
        const id = await makeBackup();
        writeConfig({ clockWidget: false, mqtt: { enabled: true }, serverPort: 4000 });

        const { body } = await restore(id, 'config.json').expect(200);

        expect(config.config.clockWidget).toBe(true);
        Object.values(hooks).forEach(hook => expect(hook).toHaveBeenCalledTimes(1));
        expect(body).toEqual({ ok: true, restartRequired: false, restartReasons: [] });
    });

    test('says which settings need a restart', async () => {
        writeConfig({ mediaServers: [], serverPort: 4000 });
        const id = await makeBackup();
        writeConfig({ serverPort: 5000 });
        const { body } = await restore(id, 'config.json').expect(200);
        expect(body).toMatchObject({ restartRequired: true, restartReasons: ['serverPort'] });
        expect(hooks.restartMqtt).not.toHaveBeenCalled();
    });

    test.each([
        ['damaged', '{"clockWidget": tr'],
        ['out of range', '{"mediaServers": [], "transitionIntervalSeconds": -5}'],
        ['structurally wrong', '{"mediaServers": "none"}'],
    ])('refuses a %s config.json and keeps the current one', async (_name, content) => {
        fs.writeFileSync(file('config.json'), content);
        const id = await makeBackup();
        writeConfig({ clockWidget: false });
        await restore(id, 'config.json').expect(400);
        expect(JSON.parse(fs.readFileSync(file('config.json'), 'utf8'))).toEqual({
            clockWidget: false,
        });
        expect(hooks.clearCaches).not.toHaveBeenCalled();
    });

    test('.env: tokens work at once, start-up settings are reported by name only', async () => {
        writeConfig({ mediaServers: [{ type: 'plex', tokenEnvVar: 'RESTORE_TEST_TOKEN' }] });
        fs.writeFileSync(
            file('.env'),
            // The last one is of an earlier version, and nothing uses it
            'RESTORE_TEST_TOKEN=old-secret\nTRUST_PROXY=1\nTMDB_API_KEY=old\n'
        );
        const id = await makeBackup();
        fs.writeFileSync(
            file('.env'),
            'RESTORE_TEST_TOKEN=new-secret\nTRUST_PROXY=2\nEXTRA_KEY=x\n'
        );
        Object.assign(process.env, {
            RESTORE_TEST_TOKEN: 'new-secret',
            TRUST_PROXY: '2',
            EXTRA_KEY: 'x',
        });

        const { body } = await restore(id, '.env').expect(200);

        expect(process.env.RESTORE_TEST_TOKEN).toBe('old-secret');
        expect(process.env.TRUST_PROXY).toBe('1');
        expect(process.env.EXTRA_KEY).toBeUndefined();
        expect(hooks.clearCaches).toHaveBeenCalled();
        expect(body.restartRequired).toBe(true);
        expect(body.restartReasons.sort()).toEqual(['EXTRA_KEY', 'TRUST_PROXY']);
        expect(JSON.stringify(body)).not.toContain('secret');
    });
});
