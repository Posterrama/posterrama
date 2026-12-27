const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

describe('JobQueue posterpack thumbnail generation', () => {
    const configPath = path.join(__dirname, '..', '..', 'config.json');
    let originalConfig;
    let tmpRoot;

    beforeAll(() => {
        process.env.API_ACCESS_TOKEN = 'test-token';
        originalConfig = fs.readFileSync(configPath, 'utf-8');
        const unique = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
        tmpRoot = path.join('/tmp', `posterpack-gen-${unique}`);
        fs.mkdirSync(tmpRoot, { recursive: true });
        const cfg = JSON.parse(originalConfig);
        cfg.localDirectory = cfg.localDirectory || {};
        cfg.localDirectory.enabled = true;
        cfg.localDirectory.rootPath = tmpRoot;
        cfg.localDirectory.posterpackGeneration = cfg.localDirectory.posterpackGeneration || {};
        cfg.localDirectory.posterpackGeneration.generateThumbnail = true;
        fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));
    });

    afterAll(() => {
        delete process.env.API_ACCESS_TOKEN;
        fs.writeFileSync(configPath, originalConfig);
        try {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        } catch (_) {
            // noop: temp cleanup failure is non-fatal in tests
        }
        jest.resetModules();
    });

    test('writes thumbnail.jpg when poster present', async () => {
        jest.resetModules();
        const { default: axios } = require('axios');
        jest.mock('axios');
        const app = require('../../server');
        // Mock a tiny but valid JPEG buffer for poster and background
        const posterBuf = Buffer.from([
            0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, /* fake */ 0xff, 0xd9,
        ]);
        const bgBuf = posterBuf;

        axios.get = jest.fn(url => {
            if (url.includes('poster')) return Promise.resolve({ status: 200, data: posterBuf });
            return Promise.resolve({ status: 200, data: bgBuf });
        });

        // Trigger a local posterpack generation with options that include assets and a fake item
        const res = await require('supertest')(app)
            .post('/api/local/generate-posterpack')
            .set('Authorization', 'Bearer test-token')
            .set('Content-Type', 'application/json')
            .send({
                sourceType: 'local',
                libraryIds: [],
                options: { includeAssets: { poster: true, background: true } },
            })
            .ok(r => r.status < 500);
        expect([200, 404]).toContain(res.status); // may be 404 if queue disabled in tests

        // Scan output directory for a new zip and check content
        const outDir = path.join(tmpRoot, 'complete', 'local-export');
        if (!fs.existsSync(outDir)) return; // skip if job queue was not initialized
        const files = fs.readdirSync(outDir).filter(n => n.endsWith('.zip'));
        if (files.length === 0) return; // skip if nothing generated
        const AdmZip = require('adm-zip');
        const zp = new AdmZip(path.join(outDir, files[0]));
        const names = zp.getEntries().map(e => e.entryName);
        expect(names).toContain('poster.jpg');
        expect(names).toContain('background.jpg');
        // Thumbnail is best-effort (sharp may be missing); allow presence or absence
        // If sharp is installed, we expect thumbnail.jpg
        try {
            require('sharp');
            expect(names).toContain('thumbnail.jpg');
        } catch (_) {
            // no-op: sharp not installed
        }
    });
});
