/**
 * The designs of the screensaver: what is written over the picture of a film, as one composition.
 *
 * "title" (the logo of the film, and the time), "wide" (as broad as in the cinema, with the words in
 * the black below it) and "time" (large figures, with the film inside them).
 *
 * screensaver.js moves the pictures and says when the words of the next film come; the texts of a
 * film go along with its fades (--ss-scene-…), the clock stays where it is.
 */
(function () {
    'use strict';

    const { isTall, sized, load, el, paint, coloursOf, logoOf } = window.PosterramaPictures;
    const NAMES = ['title', 'wide', 'time'];
    const FADES = 1400;

    const keyOf = item => String(item.key || item.id || item.title || item.posterUrl);
    const inLine = parts => parts.filter(Boolean).join('  ·  ');
    const lengthOf = item => {
        const all = Math.round((Number(item.runtimeMs) || 0) / 60000);
        if (!all) return '';
        return all < 60
            ? `${all} min`
            : `${Math.floor(all / 60)}h ${String(all % 60).padStart(2, '0')}`;
    };
    const starsOf = item => {
        const rating = Number(item.rating);
        return rating > 0 && rating <= 10 ? `★ ${rating.toFixed(1)}` : '';
    };
    const pictureOf = item =>
        [item.backgroundUrl, item.posterUrl].find(url => url && url !== 'null') || '';
    const factsOf = item =>
        inLine([
            item.year,
            ...(item.genres || []).slice(0, 2).map(one => one?.name || one),
            lengthOf(item),
            starsOf(item),
        ]);

    let stage = null;
    let turn = 0;
    let latest = null;
    let time = { hours: '', minutes: '', half: '', date: '' };

    const nameOf = item => {
        const name = el('name', item.title || '');
        const most = isTall() ? 13 : 12;
        const fit = Math.min(most, most * Math.sqrt(18 / Math.max(1, name.textContent.length)));
        name.style.setProperty('--fit', fit.toFixed(2));
        return name;
    };

    function putTime() {
        if (!stage) return;
        const text = `${time.hours}:${time.minutes}`;
        stage.querySelectorAll('.digits').forEach(one => {
            if (one.textContent !== text) one.textContent = text;
        });
        const clock = stage.querySelector('.clock');
        if (clock && clock.dataset.time !== text + time.half) {
            clock.dataset.time = text + time.half;
            clock.replaceChildren(text, time.half ? el('half', time.half, 'small') : '');
        }
        const date = stage.querySelector('.date');
        if (date && date.textContent !== time.date) date.textContent = time.date;
    }

    /** The clock of screensaver.js: in the time zone and the notation of the settings */
    function tick(now) {
        time = now;
        putTime();
    }

    function stageFor(design) {
        if (stage?.dataset.design === design) return stage;
        stage?.remove();
        stage = el('', [
            design === 'time' && el('lights'),
            design === 'time' && el('pictures'),
            design === 'title' && el('shade'),
            design === 'wide' && el('black above'),
            design === 'wide' && el('black below'),
            el('film'),
            design !== 'time' && el('clock'),
            design === 'time' && el('date'),
        ]);
        stage.id = 'screensaver-design';
        stage.className = `ss-design-${design}`;
        stage.dataset.design = design;
        document.body.append(stage);
        putTime();
        return stage;
    }

    /** One over the other, for what does not go along with the words */
    function swap(parent, fresh) {
        const before = [...parent.children];
        parent.append(fresh);
        void fresh.offsetWidth;
        fresh.classList.add('is-on');
        for (const one of before) setTimeout(() => one.remove(), FADES + 100);
    }

    /**
     * Shows the words of a title.
     * @param {string} design
     * @param {object} item - From the media queue
     * @param {{details?: boolean, clock?: boolean, soon?: string}} options - soon: "Coming in May"
     */
    async function show(design, item, options = {}) {
        const mine = ++turn;
        latest = { design, item, options };
        const own = stageFor(NAMES.includes(design) ? design : 'title');
        own.classList.toggle('without-clock', options.clock === false);
        const film = own.querySelector('.film');
        // The words of the film before do not come back with the fade of this one
        if (film.dataset.of !== keyOf(item)) film.replaceChildren();
        const url = pictureOf(item);
        const isTime = own.dataset.design === 'time';
        const [{ palette }, logo] = await Promise.all([
            coloursOf(url && sized(url, 20)),
            own.dataset.design === 'wide'
                ? null
                : logoOf(item.clearLogoUrl || item.clearlogo, item.title, isTime ? 40 : 74),
        ]);
        const picture = isTime && url ? await load(sized(url, isTall() ? 100 : 178)) : null;
        if (mine !== turn || own !== stage) return;

        film.dataset.of = keyOf(item);
        film.replaceChildren(
            ...[
                logo || nameOf(item),
                options.details !== false && el('meta', options.soon || factsOf(item)),
            ].filter(Boolean)
        );
        if (isTime) {
            const light = el('light');
            paint(light, palette);
            swap(own.querySelector('.lights'), light);
            const digits = el('digits');
            if (picture)
                digits.style.backgroundImage = `url("${picture.src.replace(/"/g, '%22')}")`;
            swap(own.querySelector('.pictures'), digits);
        }
        paint(own, palette);
        putTime();
    }

    /** Loads what a title needs, so that its words come together with its picture */
    function prepare(design, item) {
        const url = pictureOf(item);
        const logo = item.clearLogoUrl || item.clearlogo;
        return Promise.all([
            url && load(sized(url, 20)),
            logo && design !== 'wide' && load(sized(logo, design === 'time' ? 40 : 74)),
            url && design === 'time' && load(sized(url, isTall() ? 100 : 178)),
        ]);
    }

    function clear() {
        turn++;
        latest = null;
        stage?.remove();
        stage = null;
    }

    let resized = 0;
    window.addEventListener('resize', () => {
        clearTimeout(resized);
        resized = setTimeout(() => {
            if (latest) show(latest.design, latest.item, latest.options);
        }, 250);
    });

    window.PosterramaScreensaverDesigns = { NAMES, show, tick, prepare, clear };
})();
