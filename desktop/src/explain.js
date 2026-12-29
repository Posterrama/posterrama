/** Why the server does not start, in words for somebody who never saw a log. */

/** The line with the error itself, without the time and the colours around it */
const errorIn = lines =>
    (lines.find(line => /error|fatal|cannot/i.test(line) && !/^\s+at |^node:/.test(line)) || '')
        .replace(/^(error|warn): /, '')
        .replace(/ \{"timestamp".*$/, '')
        .trim()
        .slice(0, 220);

/**
 * @param {string[]} lines - What the server said in its last attempt
 * @returns {{text: string, action: 'download'|'folder'|null}} action: what helps
 */
function explain(lines) {
    const all = lines.join('\n');
    const says = pattern => pattern.test(all);

    if (says(/Cannot find (module|package)|MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|dlopen\(/))
        return {
            text: 'A part of the program is missing or damaged. Download Posterrama again and put it in the place of this one.',
            action: 'download',
        };
    if (says(/ENOSPC|no space left/i))
        return { text: 'The disk of this computer is full. Make some room.', action: null };
    if (says(/config\.json/) && says(/parse|JSON input|in JSON/i))
        return {
            text: 'The file with your settings, config.json, is damaged. Copies of it are in the folder backups/config, next to it. Put the newest one in its place.',
            action: 'folder',
        };
    if (says(/Configuration validation failed/)) {
        const wrong = [...all.matchAll(/^(?:error: )?\s*- (.+?)(?: \{"timestamp".*)?$/gm)]
            .map(found => found[1])
            .slice(0, 3);
        return {
            text: `A value in config.json, the file with your settings, cannot be used.\n\n${wrong.join('\n')}`.trim(),
            action: 'folder',
        };
    }
    if (says(/EACCES|EPERM|cannot write in/i))
        return {
            text: 'Posterrama may not write in the folder with your files.',
            action: 'folder',
        };
    const error = errorIn(lines);
    return {
        text: `The server of Posterrama stops as soon as it starts.${error ? ` It says:\n\n${error}` : ''}`,
        action: null,
    };
}

module.exports = { explain };
