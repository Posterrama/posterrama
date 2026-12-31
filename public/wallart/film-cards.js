/**
 * Film cards: a card for every director, genre, actor or collection. Which films belong together is
 * decided here, how a card looks in cards.js.
 */
(function () {
    'use strict';

    // People and genres: a name, or something with a name. A list can come from a posterpack that
    // somebody else made, so holes in it do not count
    const nameOf = one => (typeof one === 'string' ? one : one?.name);
    const named = list =>
        (Array.isArray(list) ? list : []).filter(one => nameOf(one) && isText(nameOf(one)));
    const isText = value => typeof value === 'string';
    // A film that is in two libraries is still one film
    const oncePerFilm = films => {
        const seen = new Set();
        return films.filter(film => {
            if (!film?.title) return true;
            const id = `${film.type || ''}|${film.title.toLowerCase()}|${film.year || ''}`;
            return !seen.has(id) && seen.add(id);
        });
    };
    const MODES = ['director', 'genre', 'actor', 'collection'];
    const LABELS = {
        director: 'Director',
        genre: 'Genre',
        actor: 'Actor',
        collection: 'Collection',
    };

    /** The people or things that a film gets a card for, as {name, photo} */
    const OWNERS = {
        director(film) {
            // The first one is the director, others helped
            const [name] = named(film.directors).map(nameOf);
            if (!name) return [];
            const more = named(film.directorsDetailed).find(one => nameOf(one) === name);
            return [{ name, photo: more?.thumbUrl }];
        },
        genre: film =>
            named(film.genres)
                .slice(0, 1)
                .map(one => ({ name: nameOf(one) })),
        actor: film => named(film.cast).map(one => ({ name: nameOf(one), photo: one.thumbUrl })),
        collection: film => named(film.collections).map(one => ({ name: nameOf(one) })),
    };

    /** @returns {Map<string, {name: string, photo: string|null, films: any[]}>} */
    const groupFilms = (films, mode, minSize) => {
        const groups = new Map();
        for (const film of films) {
            if (!film) continue;
            for (const { name, photo } of OWNERS[mode](film)) {
                if (!groups.has(name)) groups.set(name, { name, photo: null, films: [] });
                const group = groups.get(name);
                if (!group.films.includes(film)) group.films.push(film);
                group.photo = group.photo || photo || null;
            }
        }
        return new Map([...groups].filter(([, group]) => group.films.length >= minSize));
    };

    /** The genres of these films, the one of most films first */
    const genresOf = films => {
        const times = new Map();
        for (const name of films.flatMap(film => named(film.genres).map(nameOf)))
            times.set(name, (times.get(name) || 0) + 1);
        return [...times].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    };

    const shuffled = list =>
        list
            .map(item => [Math.random(), item])
            .sort((a, b) => a[0] - b[0])
            .map(([, item]) => item);

    const contentOf = (group, mode) => {
        const count = group.films.length;
        const isGames = group.films.every(film => film.type === 'game');
        return {
            name: group.name,
            label: LABELS[mode],
            count: `${count} ${isGames ? 'game' : 'film'}${count === 1 ? '' : 's'}`,
            photo: group.photo,
            genres: mode === 'genre' ? [] : genresOf(group.films),
            films: group.films.map(film => ({
                title: film.title || '',
                year: film.year,
                line: [film.year, ...named(film.genres).map(nameOf).slice(0, 2)]
                    .filter(Boolean)
                    .join('  ·  '),
                poster: film.posterUrl,
                back: film.backgroundUrl || film.backdropUrl || film.backgroundArt,
                logo: film.clearLogoUrl,
            })),
        };
    };

    window.FilmCards = {
        _run: null,
        groupFilms,
        contentOf,

        /** The next group right away (remote control) */
        next() {
            this._run?.next();
        },

        /** Another media list, from the next group on */
        updateMedia(mediaQueue) {
            const built = this._build?.(mediaQueue);
            if (built) this._run?.update(built);
        },

        stop() {
            this._run?.stop();
            this._run = null;
            this._build = null;
        },

        /**
         * @param {{container: HTMLElement, mediaQueue?: any[], appConfig?: any, isPreview?: boolean}} params
         * @returns {{currentPosters: any[], usedPosters: Set<any>}}
         */
        initialize({ container, mediaQueue = [], appConfig = {}, isPreview = false }) {
            this.stop(); // The preview starts again with every setting
            const nothing = { currentPosters: [], usedPosters: new Set() };
            if (!container || !mediaQueue.length) return nothing;

            const settings = appConfig?.wallartMode?.layoutSettings?.filmCards || {};
            const isChosen = MODES.includes(settings.groupBy) || !settings.groupBy;
            const preferred = isChosen
                ? settings.groupBy || 'director'
                : MODES[Math.floor(Math.random() * MODES.length)];
            const others = MODES.filter(mode => mode !== preferred);
            const smallest = Math.max(1, parseInt(settings.minGroupSize, 10) || 3);

            // A small library can have no group of the wanted size: then the largest there are
            const largest = (films, modes) => {
                for (let size = smallest; size >= 1; size--)
                    for (const mode of modes) {
                        const groups = [...groupFilms(films, mode, size).values()];
                        if (groups.length)
                            return shuffled(groups).map(group => ({ ...group, mode }));
                    }
                return null;
            };
            this._build = queue => {
                const films = oncePerFilm(queue);
                return isChosen
                    ? // A library without collections, for one: then cards by genre
                      largest(films, [preferred]) ||
                          largest(films, ['genre', ...others.filter(mode => mode !== 'genre')])
                    : largest(films, [preferred, ...others]);
            };

            const groups = this._build(mediaQueue);
            if (!groups) return nothing;
            this._run = window.PosterCards.run({
                container,
                className: 'film-card',
                look: settings.look,
                // The preview does not have to know all of them
                groups: isPreview ? groups.slice(0, 12) : groups,
                contentOf: group => contentOf(group, group.mode),
                cardSeconds: parseInt(settings.cardRotationSeconds, 10) || 60,
                turnSeconds: parseInt(settings.posterRotationSeconds, 10) || 10,
            });
            const currentPosters = groups.flatMap(group => group.films);
            const usedPosters = new Set(currentPosters.map(film => film.key || film.id));
            return { currentPosters, usedPosters };
        },
    };
})();
