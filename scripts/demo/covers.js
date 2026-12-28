/**
 * Covers for the made-up music and games of the demo. The build draws them as small pictures, as
 * the website has no covers of its own.
 */
const file = title => `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.svg`;

const CD_COVERS = [
    ['Slow Tide', 'The Paper Boats', 2019, 'Indie', '#1f4e5f', '#f2c078'],
    ['Harbour Lights', 'The Paper Boats', 2022, 'Indie', '#2b2d42', '#ef8354'],
    ['Low Water', 'The Paper Boats', 2024, 'Indie', '#3a5a40', '#dad7cd'],
    ['Copper Sky', 'Odd Weather', 2018, 'Electronic', '#7f4f24', '#ffe6a7'],
    ['Forecast', 'Odd Weather', 2021, 'Electronic', '#264653', '#e9c46a'],
    ['Eye of It', 'Odd Weather', 2023, 'Electronic', '#432371', '#faae7b'],
    ['Second Floor', 'Lena Quist Trio', 2016, 'Jazz', '#283618', '#fefae0'],
    ['Stairwell', 'Lena Quist Trio', 2019, 'Jazz', '#5f0f40', '#fb8b24'],
    ['After Closing', 'Lena Quist Trio', 2023, 'Jazz', '#0b3954', '#bfd7ea'],
    ['Gravel', 'Northbound', 2015, 'Folk', '#6b705c', '#ffe8d6'],
    ['Long Way Up', 'Northbound', 2020, 'Folk', '#386641', '#f2e8cf'],
    ['Milestones and Sheep', 'Northbound', 2024, 'Folk', '#bc6c25', '#fefae0'],
].map(([title, artist, year, genre, dark, light]) => ({
    title,
    artist,
    year,
    genre,
    dark,
    light,
    file: file(`cd ${title}`),
}));

const GAMES = [
    ['Beetle Dash', 1989, 'Boxy 8', '#d62828', '#fcbf49'],
    ['Castle of Clocks', 1991, 'Boxy 8', '#3d348b', '#f7b801'],
    ['Moon Miner', 1990, 'Boxy 8', '#14213d', '#fca311'],
    ['Turnip King', 1993, 'Boxy 16', '#386641', '#a7c957'],
    ['Penguin Post', 1994, 'Boxy 16', '#0077b6', '#caf0f8'],
    ['Rust Riders', 1995, 'Boxy 16', '#6a040f', '#f48c06'],
    ['Lantern Bay', 1998, 'Cube 64', '#1b4965', '#ffd166'],
    ['Tiny Tractors', 1999, 'Cube 64', '#588157', '#ffb703'],
].map(([title, year, platform, dark, light]) => ({
    title,
    year,
    platform,
    dark,
    light,
    file: file(`game ${title}`),
}));

/** One cover as an SVG picture: a few shapes that belong to its title, and the title */
function draw({ title, artist, platform, dark, light }) {
    const isGame = !!platform;
    const [w, h] = isGame ? [400, 560] : [400, 400];
    const seed = [...title].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 9973, 7);
    const pick = (n, max) => (seed * (n + 3) * 17) % max;
    const shapes = [0, 1, 2, 3].map(n => {
        const x = 40 + pick(n, w - 80);
        const y = 60 + pick(n + 5, h - 220);
        const size = 40 + pick(n + 9, 90);
        const look = `fill="${light}" opacity="${0.25 + n * 0.2}"`;
        return (seed + n) % 2
            ? `<circle cx="${x}" cy="${y}" r="${size}" ${look}/>`
            : `<rect x="${x - size}" y="${y - size / 4}" width="${size * 2}" height="${size / 2}" ${look} transform="rotate(${pick(n, 90) - 45} ${x} ${y})"/>`;
    });
    const words = title.toUpperCase();
    const size = Math.min(54, 560 / words.length);
    const text = (y, px, what, more = '') =>
        `<text x="28" y="${y}" font-family="Impact, Arial Narrow, sans-serif" font-size="${px}" fill="${light}" ${more}>${what}</text>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${dark}"/>${shapes.join('')}<rect y="${h - 120}" width="${w}" height="120" fill="${dark}" opacity=".82"/>${text(h - 56, size, words)}${text(h - 24, 20, platform || artist, 'opacity=".85"')}</svg>\n`;
}

module.exports = { CD_COVERS, GAMES, draw };
