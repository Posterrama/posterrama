/**
 * The repository got another name or owner: GitHub answers the old address with the new one
 */
const { EventEmitter } = require('events');
const https = require('https');
const github = require('../../utils/github');

const OLD = '/repos/Posterrama/posterrama/releases/latest';
const NEW = `/repositories/${github.repositoryId}/releases/latest`;
const release = {
    tag_name: 'v9.0.0',
    zipball_url: 'https://api.github.com/repos/new/name/zipball',
};

let asked;
/** @param {Record<string, any>} answers - Per path: a release, or [status, location] */
function internet(answers) {
    asked = [];
    jest.spyOn(https, 'request').mockImplementation((options, done) => {
        asked.push(options.hostname + options.path);
        const answer = answers[options.path];
        const res = Object.assign(new EventEmitter(), {
            statusCode: Array.isArray(answer) ? answer[0] : 200,
            headers: Array.isArray(answer) ? { location: answer[1] } : {},
            resume: () => {},
        });
        const req = Object.assign(new EventEmitter(), { setTimeout: () => {}, destroy: () => {} });
        req.end = () => {
            done(res);
            res.emit('data', JSON.stringify(Array.isArray(answer) ? { message: 'Moved' } : answer));
            res.emit('end');
        };
        return req;
    });
}

beforeEach(() => github.clearCache());
afterEach(() => jest.restoreAllMocks());

test.each([301, 308])('an update is found at the new address (%i)', async status => {
    internet({ [OLD]: [status, `https://api.github.com${NEW}`], [NEW]: release });
    const found = await github.checkForUpdates('5.1.0');
    expect(found).toMatchObject({ hasUpdate: true, latestVersion: '9.0.0' });
    expect(found.downloadUrl).toBe(release.zipball_url);
    expect(asked).toEqual([`api.github.com${OLD}`, `api.github.com${NEW}`]);
});

test('what was asked stays the same', async () => {
    const [from, to] = ['/repos/Posterrama/posterrama', `/repositories/${github.repositoryId}`];
    internet({ [`${from}?per_page=2`]: [301, `${to}?per_page=2`], [`${to}?per_page=2`]: release });
    await expect(github.makeRequest(`${from}?per_page=2`)).resolves.toEqual(release);
});

test.each([
    ['another project', 'https://api.github.com/repositories/1/releases/latest'],
    [
        'a number that only starts the same',
        `https://api.github.com/repositories/${github.repositoryId}1/releases`,
    ],
    ['only a name', 'https://api.github.com/repos/somebody/posterrama/releases/latest'],
    ['another server', `https://example.com${NEW}`],
    ['no https', `http://api.github.com${NEW}`],
    ['another port', `https://api.github.com:8443${NEW}`],
    ['a way out of the folder', `https://api.github.com${NEW}/../../../1/releases/latest`],
    ['nothing that can be read', 'https://['],
])('does not follow to %s', async (_, location) => {
    internet({ [OLD]: [301, location] });
    await expect(github.checkForUpdates('5.1.0')).rejects.toThrow('not this project');
    expect(asked).toHaveLength(1);
});

test.each([302, 307])('does not follow for a moment (%i)', async status => {
    internet({ [OLD]: [status, `https://api.github.com${NEW}`] });
    await expect(github.checkForUpdates('5.1.0')).rejects.toThrow(String(status));
    expect(asked).toHaveLength(1);
});

test('does not go round and round', async () => {
    internet({ [OLD]: [301, NEW], [NEW]: [301, NEW] });
    await expect(github.checkForUpdates('5.1.0')).rejects.toThrow('not this project');
    expect(asked).toHaveLength(4);
});
