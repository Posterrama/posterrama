/**
 * What a film or episode is called, from the name of its file. For players that only know the file.
 */

const VIDEO = /\.(mkv|mp4|m4v|avi|mov|wmv|m?ts|m2ts|iso|img|webm|mpe?g|vob|ifo|bdmv|mpls|strm)$/i;
// The files of a disc have no name of their own: the folder has it
const PART_OF_DISC =
    /^(bdmv|video_ts|stream|playlist|certificate|index|movieobject|vts_\d+_\d+|\d{5})$/i;
// From here on a name is about the file, not about the film
const ABOUT_FILE =
    /^(\d{3,4}[pi]|[48]k|uhd|remux|bdremux|blu-?ray|bd-?rip|br-?rip|bd(25|50|66|100)?|dvd(-?rip|5|9)?|web(-?dl|-?rip)?|hd-?tv|hdr(10)?(\+|plus)?|hlg|sdr|dv|dovi|[xh]\.?26[45]|hevc|avc|av1|vc-?1|10bit|dts.*|truehd.*|atmos|e?ac-?3|ddp?\d?|aac.*|flac.*|multi|proper|repack|imax|3d|h?sbs|h?ou)$/i;
// No disk takes a longer name
const MAX_NAME = 255;

const isYear = text => /^(19|20)\d\d$/.test(text) && Number(text) <= new Date().getFullYear() + 1;
/** "Some_Film.Name" → "Some Film Name"; a name that has spaces keeps its full stops */
const spaced = text =>
    (/\s/.test(text) ? text.replace(/_/g, ' ') : text.replace(/[._]+/g, ' ')).trim();
const tidy = text =>
    text
        .replace(/[([{]\s*[)\]}]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s\-–,([]+|[\s\-–,([]+$/g, '');

/** The part of a path that has the name of the film in it */
function nameOf(path) {
    const parts = String(path || '')
        .split(/[\\/]+/)
        .map(part => part.trim())
        .filter(Boolean);
    for (let last = parts.pop(); last !== undefined; last = parts.pop()) {
        const name = last.replace(VIDEO, '');
        if (!PART_OF_DISC.test(name) || !parts.length) return name.slice(0, MAX_NAME);
    }
    return '';
}

/** "Paper Lantern (2019) [Remux]" → its title and year */
function titleAndYear(text) {
    const inBrackets = /^(.*?\S)\s*[([]((?:19|20)\d\d)[)\]]/.exec(text);
    if (inBrackets && isYear(inBrackets[2]))
        return { title: tidy(inBrackets[1]), year: Number(inBrackets[2]) };
    const words = text.split(/\s+/);
    const bare = word => word.replace(/^[([]+|[)\],]+$/g, '');
    // The first word is the title, whatever it looks like: "2048", "1923", "3D"
    const end = words.findIndex((word, at) => at > 0 && ABOUT_FILE.test(bare(word)));
    const about = end < 0 ? words : words.slice(0, end);
    // A year can be a part of the title as well: the last one tells when it was made
    const at = about.findLastIndex((word, index) => index > 0 && isYear(bare(word)));
    if (at > 0) return { title: tidy(about.slice(0, at).join(' ')), year: Number(bare(about[at])) };
    const later = words.slice(about.length).map(bare).find(isYear);
    return { title: tidy(about.join(' ')), year: later ? Number(later) : null };
}

/**
 * @param {string|null|undefined} path - A path, or only the name of a file
 * @returns {{title: string, year: number|null, series?: string, season?: number, episode?: number}}
 *   With `series` it is an episode; its title is that of the series when the name has no other
 */
function titleOfFile(path) {
    const name = spaced(
        nameOf(path)
            // {imdb-tt123}, [tmdbid=123]
            .replace(/[{[](imdb|tmdb|tvdb|edition)[^}\]]*[}\]]/gi, ' ')
            // [Name of a group], [1080p]; a year stays
            .replace(/\[(?!(?:19|20)\d\d\])[^\]]*\]/g, ' ')
    );
    const [found, before, long, season, short, episode, after] =
        /^(.*?)[\s\-–([]*(?:(s)(\d{1,2})\s*|\b(\d{1,2})(?=x\d\d))[ex](\d{1,3})(?=\b|e\d)(.*)$/i.exec(
            name
        ) || [];
    if (found && before) {
        const series = titleAndYear(before);
        const { title } = titleAndYear(after.replace(/^([\s-]*e\d{1,3})+/i, '').trim() || ' ');
        if (series.title)
            return {
                title: title && !ABOUT_FILE.test(title) ? title : series.title,
                year: series.year,
                series: series.title,
                season: Number(long ? season : short),
                episode: Number(episode),
            };
    }
    return titleAndYear(name);
}

module.exports = { titleOfFile };
