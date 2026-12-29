/** A logs folder that Posterrama cannot fully use: files of another user, and names that lead elsewhere */
const fs = require('fs');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server;
afterEach(async () => {
    await server?.stop('SIGKILL');
    if (dir) fs.chmodSync(`${dir}/logs`, 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
});

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = () =>
    fetch(`${server.url}/health`).then(
        answer => answer.ok,
        () => false
    );
const download = file =>
    server.admin(`/api/admin/logs/download?file=${encodeURIComponent(file)}`).then(
        async answer => ({
            status: answer.status,
            text: await answer.text(),
            name: answer.headers.get('content-disposition'),
        }),
        () => 'no answer'
    );
// Nothing is unreadable for root, and Windows has other permissions
const needsPermissions =
    process.platform === 'win32' || process.getuid?.() === 0 ? test.skip : test;

needsPermissions(
    'the server starts without being able to write the log of backups',
    async () => {
        dir = createAppFolder();
        fs.mkdirSync(`${dir}/logs`);
        fs.chmodSync(`${dir}/logs`, 0o555);
        server = await startServer(dir);
        await pause(1000);
        expect(await alive()).toBe(true);
        expect(server.output()).toContain('Cannot write the log of backups');
    },
    60000
);

needsPermissions(
    'a log file that cannot be read gives an error and nothing worse',
    async () => {
        dir = createAppFolder();
        server = await startServer(dir);
        fs.writeFileSync(`${dir}/logs/old.log`, 'x', { mode: 0o000 });
        expect(await download('old.log')).toMatchObject({ status: 500 });
        await pause(300);
        expect(await alive()).toBe(true);
    },
    60000
);

test('only files in the logs folder itself, whatever their name', async () => {
    dir = createAppFolder();
    server = await startServer(dir);
    fs.mkdirSync(`${dir}/logs-old`);
    fs.writeFileSync(`${dir}/logs-old/private.log`, 'private');
    fs.writeFileSync(`${dir}/logs/€.log`, 'one line');
    expect(await download('../logs-old/private.log')).toMatchObject({ status: 403 });
    expect(await download('€.log')).toMatchObject({
        status: 200,
        text: 'one line',
        name: expect.stringContaining("filename*=UTF-8''%E2%82%AC.log"),
    });
}, 60000);
