/**
 * A big made-up library for the fake Plex: 1200 films or more, 250 series and 50 albums, with posters
 * that weigh as much as real ones. The posters are made once and shared, so the Mac hardly notices.
 */
const sharp = require('sharp');

const FIRST =
    'Amber Brass Copper Crooked Distant Drowsy Electric Empty Feather Final Foggy Gentle Glass Hidden Hollow Iron Ivory Lazy Little Lost Lunar Marble Midnight Narrow Paper Patient Quiet Restless Rusty Salt Second Silver Sleepy Slow Tin Velvet Wandering Winter Wooden Yellow'.split(
        ' '
    );
const SECOND =
    'Almanac Balcony Bridge Canal Carousel Clockmaker Compass Corridor Ferry Garden Gardener Harbour Hotel Kettle Ladder Lantern Library Lighthouse Mapmaker Market Meadow Museum Orchard Orchestra Parade Piano Postman Quarry Railway Reservoir Staircase Station Tailor Teapot Theatre Tower Umbrella Village Weather Windmill'.split(
        ' '
    );
const PEOPLE = FIRST.slice(0, 30).map((name, i) => `${name} ${SECOND[39 - i]}son`);
const GENRES = ['Comedy', 'Drama', 'Mystery', 'Adventure', 'Documentary', 'Family'];

const FILMS = 1200;
const SHOWS = 250;
const ALBUMS = 50;
const PICTURES = 24;

const tag = (list, n) => ({ tag: list[n % list.length] });

function makeTitle(id, type) {
    const name = `The ${FIRST[id % 40]} ${SECOND[Math.floor(id / 40) % 40]}`;
    // The first 1600 numbers have a name of their own, later ones get a number behind it
    const title = id < 1600 ? name : `${name} ${Math.floor(id / 1600) + 1}`;
    const common = {
        ratingKey: String(id),
        key: `/library/metadata/${id}${type === 'movie' ? '' : '/children'}`,
        type,
        title,
        year: 1950 + (id % 75),
        summary: `${title} is a made-up title for a test that takes long. `.repeat(6),
        thumb: `/library/metadata/${id}/thumb/1`,
        art: `/library/metadata/${id}/art/1`,
        addedAt: 1700000000 + id * 60,
        Genre: [tag(GENRES, id), tag(GENRES, id + 2)],
    };
    if (type === 'album')
        return {
            ...common,
            parentTitle: PEOPLE[id % 10],
            parentKey: `/library/metadata/${900000 + (id % 10)}`,
            parentRatingKey: String(900000 + (id % 10)),
            userRating: 8,
        };
    return {
        ...common,
        tagline: 'It never existed',
        rating: 5 + (id % 50) / 10,
        audienceRating: 5 + (id % 45) / 10,
        duration: 5400000 + id * 1000,
        contentRating: 'PG',
        studio: `${FIRST[id % 12]} Pictures`,
        Director: [tag(PEOPLE, id)],
        Writer: [tag(PEOPLE, id + 7)],
        Role: [1, 2, 3, 4, 5].map(n => ({ ...tag(PEOPLE, id + n * 3), role: `Person ${n}` })),
        Media: [{ width: 3840, height: 2160, videoResolution: '4k', videoCodec: 'hevc', Part: [] }],
    };
}

/**
 * @param {{films?: number, limits: {movies: number, shows: number}}} options - limits: how many of
 *   them Posterrama takes
 * @returns {{sections: any[], total: number, change: (count: number) => string[]}} total: as many
 *   as Posterrama should have
 */
function createLibrary({ films: count = FILMS, limits }) {
    let next = 1;
    const make = (count, type) => Array.from({ length: count }, () => makeTitle(next++, type));
    const films = make(count, 'movie');
    const shows = make(SHOWS, 'show');
    const albums = make(ALBUMS, 'album');
    return {
        sections: [
            { key: '1', type: 'movie', title: 'Films', items: films },
            { key: '2', type: 'show', title: 'Series', items: shows },
            { key: '3', type: 'artist', title: 'Music', items: albums },
        ],
        // Music is not on the screens
        total: Math.min(count, limits.movies) + Math.min(SHOWS, limits.shows),
        /** Take out the oldest films and add as many new ones. Returns the numbers of the old ones */
        change(count) {
            const gone = films.splice(0, count).map(film => film.ratingKey);
            films.push(...make(count, 'movie'));
            return gone;
        },
    };
}

/** The pictures: noise, as that does not compress. Every title gets a file of its own */
async function createPictures() {
    const make = async (width, height, quality) => {
        const pictures = [];
        for (let i = 0; i < PICTURES; i++) {
            const noise = { type: /** @type {const} */ ('gaussian'), mean: 128, sigma: 40 };
            const color = { r: (i * 47) % 256, g: (i * 91) % 256, b: (i * 139) % 256 };
            const create = { width, height, channels: /** @type {3} */ (3), noise };
            pictures.push(
                await sharp({ create: { ...create, background: color } })
                    .composite([
                        {
                            input: {
                                create: {
                                    width,
                                    height,
                                    channels: 4,
                                    background: { ...color, alpha: 0.6 },
                                },
                            },
                        },
                    ])
                    .jpeg({ quality })
                    .toBuffer()
            );
        }
        return pictures;
    };
    const posters = await make(600, 900, 80);
    const backdrops = await make(1280, 720, 80);
    return (id, wide) => {
        const picture = (wide ? backdrops : posters)[Number(id) % PICTURES];
        // The number of the title as a remark in the file
        const text = Buffer.from(`title ${id}`.padEnd(20));
        const remark = Buffer.concat([Buffer.from([0xff, 0xfe, 0, text.length + 2]), text]);
        return Buffer.concat([picture.subarray(0, 2), remark, picture.subarray(2)]);
    };
}

module.exports = { createLibrary, createPictures };
