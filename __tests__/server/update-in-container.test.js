/** In a container an update is a new image: the server says so, and does not start one itself */
const fs = require('fs');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server;
afterEach(async () => {
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the admin page hears that this is a container', async () => {
    dir = createAppFolder();
    // No questions to GitHub from a test
    fs.writeFileSync(
        `${dir}/no-github.js`,
        "require('./utils/github').getLatestRelease = async () => ({ tag_name: 'v99.0.0', assets: [] });"
    );
    server = await startServer(dir, {
        env: { POSTERRAMA_IN_CONTAINER: 'true', NODE_OPTIONS: `--require=${dir}/no-github.js` },
    });
    expect(server.ready).toBe(true);
    const answer = await (await server.admin('/api/admin/update-check')).json();
    expect(answer).toMatchObject({ latestVersion: '99.0.0', hasUpdate: true, container: true });

    const start = await server.admin('/api/admin/update/start', { method: 'POST', body: {} });
    expect(start.status).toBe(409);
    expect((await start.json()).error).toContain('docker compose pull && docker compose up -d');
}, 60000);
