#!/usr/bin/env node
/**
 * Builds posterrama.app/help: the same help as in Posterrama itself (public/help), as a page for each
 * topic. Needs no packages.
 *
 *   node scripts/build-help.js [folder]      (website/help without a folder)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'public', 'help');
const PAGE = path.join(__dirname, 'help');
const { version } = require('../package.json');

/** @param {string} target */
async function build(target) {
    const help = await import(
        `data:text/javascript;base64,${fs.readFileSync(path.join(SOURCE, 'help.js')).toString('base64')}`
    );
    const page = fs.readFileSync(path.join(PAGE, 'page.html'), 'utf8');
    const topics = help.read(fs.readFileSync(path.join(SOURCE, 'help.html'), 'utf8'));
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(path.join(SOURCE, 'img'), path.join(target, 'img'), { recursive: true });
    for (const name of ['help.css', 'help.js', 'help.html'])
        fs.copyFileSync(path.join(SOURCE, name), path.join(target, name));
    for (const name of ['site.css', 'site.js'])
        fs.copyFileSync(path.join(PAGE, name), path.join(target, name));

    const write = (/** @type {any} */ topic) => {
        const up = topic ? '../' : '';
        const ways = {
            topic: (/** @type {string} */ id) => `${up}${id ? `${id}/` : './'}`,
            pictures: `${up}img/`,
            address: 'http://your-posterrama-ip:4000',
        };
        const parts = {
            title: topic ? `${topic.title} · Posterrama help` : 'Help · Posterrama',
            sub: topic
                ? topic.sub
                : 'How to install Posterrama, put it on your TV and make it yours.',
            path: topic ? `${topic.id}/` : '',
            up,
            version,
            help: topic ? help.topicPage(topics, topic.id, ways) : help.startPage(topics, ways),
        };
        const folder = path.join(target, topic ? topic.id : '');
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(
            path.join(folder, 'index.html'),
            page.replace(/\{\{(\w+)\}\}/g, (_all, name) =>
                name === 'help' ? parts.help : help.escape(parts[/** @type {'title'} */ (name)])
            )
        );
    };
    write(null);
    topics.forEach(write);
    return topics.length;
}

module.exports = { build };

if (require.main === module) {
    const target = path.resolve(process.argv[2] || path.join(ROOT, 'website', 'help'));
    build(target).then(
        count => console.log(`The help: ${count} topics in ${path.relative(ROOT, target)}`),
        error => {
            console.error(error);
            process.exitCode = 1;
        }
    );
}
