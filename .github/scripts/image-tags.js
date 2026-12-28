/**
 * Prints which tags the container image of a release gets, one per line: node image-tags.js v4.6.1
 * The list of releases comes in as JSON from "gh api --paginate --slurp".
 *
 * 4.6.1 always belongs to that release. 4.6, 4 and latest move, but only forward: publishing the image
 * of an older release again never takes them away from a newer one.
 */
const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;

const numbers = tag => STABLE.exec(tag)?.slice(1).map(Number);
const isNewer = (a, b) => {
    const at = a.findIndex((number, i) => number !== b[i]);
    return at >= 0 && a[at] > b[at];
};

function tagsFor(tag, releases) {
    const release = releases.find(one => one.tag_name === tag && !one.draft);
    if (!release) throw new Error(`There is no published release ${tag}`);
    const mine = numbers(tag);
    if (release.prerelease || !mine) return [tag.replace(/^v/, '')];

    const others = releases
        .filter(one => !one.draft && !one.prerelease)
        .map(one => numbers(one.tag_name))
        .filter(Boolean);
    // The first so many numbers are the same, and none of those releases is newer
    const isNewestOf = same =>
        !others.some(
            other => mine.slice(0, same).every((n, i) => n === other[i]) && isNewer(other, mine)
        );
    return [
        mine.join('.'),
        ...(isNewestOf(2) ? [mine.slice(0, 2).join('.')] : []),
        ...(isNewestOf(1) ? [String(mine[0])] : []),
        ...(isNewestOf(0) ? ['latest'] : []),
    ];
}

module.exports = { tagsFor };

if (require.main === module) {
    const releases = JSON.parse(require('fs').readFileSync(0, 'utf8')).flat();
    console.log(tagsFor(process.argv[2], releases).join('\n'));
}
