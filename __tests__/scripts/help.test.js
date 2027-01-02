/**
 * The help: one text for the admin and for posterrama.app/help. Every link in it goes somewhere.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { build } = require('../../scripts/build-help');
const { read, find, startPage, topicPage, foundList } = require('../../public/help/help.js');
const { allSystemFields, topicsOf } = require('../../public/admin-ui/system-settings.js');

const ROOT = path.join(__dirname, '../..');
const HELP = path.join(ROOT, 'public/help');
const topics = read(fs.readFileSync(path.join(HELP, 'help.html'), 'utf8'));
const ids = topics.map(one => one.id);
const all = (text, pattern) => [...text.matchAll(pattern)].map(([, one]) => one);
const ways = {
    topic: id => `#help/${id}`,
    pictures: '/help/img/',
    admin: to => `#${to}`,
    address: 'http://tv:4000',
};

test('every topic is complete, and has a name of its own', () => {
    expect(topics.length).toBeGreaterThan(20);
    expect(new Set(ids).size).toBe(ids.length);
    for (const topic of topics)
        for (const part of ['id', 'group', 'sub', 'also', 'title', 'body'])
            expect([topic.id, part, !!topic[part]]).toEqual([topic.id, part, true]);
});

test.each(topics.map(one => [one.id, one]))(
    '%s: its links and pictures are there',
    (_id, topic) => {
        for (const to of all(topic.body, /href="#([\w-]+)"/g)) expect(ids).toContain(to);
        for (const picture of all(topic.body, /src="img\/([^"]+)"/g))
            expect(fs.existsSync(path.join(HELP, 'img', picture))).toBe(true);
        const system = new Set([
            ...allSystemFields().map(one => one.topic.id),
            ...topicsOf({}).map(one => one.id),
        ]);
        for (const to of all(topic.body, /data-go="([^"]+)"/g)) {
            const [page, part] = to.split('/');
            expect(['screens', 'look', 'library', 'system']).toContain(page);
            if (page === 'system' && part) expect([...system]).toContain(part);
        }
        const page = topicPage(topics, topic.id, ways);
        expect(page).not.toMatch(/<var>|data-go|undefined/);
    }
);

test('every film is there, as a small sign behind a word, and none is left over', () => {
    const used = topics.flatMap(one => all(one.body, /href="film\/([^"]+)"/g));
    expect(fs.readdirSync(path.join(ROOT, 'scripts/help/films')).sort()).toEqual(used.sort());
    const page = topicPage(topics, 'library', ways);
    expect(page).toContain('class="help-film" href="https://posterrama.app/help/films/plex.mp4"');
    expect(page).not.toContain('"film/');
    // In the admin the word itself is a link already: the sign stands beside it, not in it
    const inAdmin = topicPage(topics, 'library', { ...ways, admin: path => `#/${path}` });
    expect(inAdmin).toContain('<dt><a href="#/library/plex">Plex</a>\u2060<a class="help-film"');
});

test('no picture is left over', () => {
    const used = topics.flatMap(one => [
        ...all(one.body, /src="img\/([^"]+)"/g),
        ...all(one.body, /href="film\/([\w-]+)\.mp4"/g).map(name => `film-${name}.webp`),
    ]);
    expect(fs.readdirSync(path.join(HELP, 'img')).sort()).toEqual([...new Set(used)].sort());
});

test('finds a topic by what people call it, and says so when there is none', () => {
    expect(find(topics, 'apk')[0].id).toBe('tv-app');
    expect(find(topics, 'remote control')[0].id).toBe('remote');
    expect(foundList(topics, '<b>zzz', ways)).toContain('Nothing found');
    expect(foundList(topics, '<b>zzz', ways)).not.toContain('<b>zzz');
    expect(topicPage(topics, 'nothing', ways)).toBe('');
    expect(startPage(topics, ways)).toContain('#help/tv-app');
});

test('the website gets a page for every topic, with links that work there', () => {
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'help-'));
    try {
        expect(build(target)).toBe(topics.length);
        for (const id of ['', ...ids]) {
            const folder = path.join(target, id);
            const page = fs.readFileSync(path.join(folder, 'index.html'), 'utf8');
            expect(page).not.toMatch(/\{\{|undefined/);
            const here = [...all(page, /(?:href|src)="([^"#?]+)/g)].filter(
                to => !/^https?:/.test(to)
            );
            for (const to of here) {
                const file = path.resolve(folder, to);
                // Outside its folder it is the rest of the website
                const there = file.startsWith(target)
                    ? file
                    : path.join(ROOT, 'website', path.relative(path.dirname(target), file));
                if (path.relative(path.join(ROOT, 'website'), there) === 'demo') continue;
                expect([id, to, fs.existsSync(there)]).toEqual([id, to, true]);
            }
        }
    } finally {
        fs.rmSync(target, { recursive: true, force: true });
    }
});
