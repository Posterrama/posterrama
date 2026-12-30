/**
 * The card that film cards and artist cards show: a picture that fills the screen and slowly comes
 * closer, a color that flows into it, the name, and a row of posters or covers. How it looks is in
 * wallart.css.
 */
(function () {
    'use strict';

    const isPortrait = () => window.innerHeight > window.innerWidth;
    // How many posters are next to each other
    const columns = () => (isPortrait() ? 4 : 7);
    // Width of one of them, in pixels. As in the CSS: 5% at the sides, 2% or 1.4% in between.
    const tileWidth = () =>
        (window.innerWidth * (isPortrait() ? 90 - 3 * 2.4 : 90 - 6 * 1.4)) / 100 / columns();
    const sized = (url, width, height) =>
        window.PosterramaCore?.sizedImage
            ? window.PosterramaCore.sizedImage(url, width, height)
            : url;

    let leaving = []; // Timers of a card that comes in
    const stop = () => {
        leaving.forEach(timer => clearTimeout(timer));
        leaving = [];
        document.querySelectorAll('.spotlight-leaving').forEach(card => card.remove());
    };

    const element = (className, text) => {
        const el = document.createElement('div');
        el.className = className;
        if (text) el.textContent = text;
        return el;
    };

    // On a standing screen a wide picture is much wider than the screen. The camera goes along it,
    // so that a face at the side is seen too.
    let direction = 1;
    const travel = picture => {
        const high = window.innerHeight * 1.02;
        const wide = (high * picture.naturalWidth) / picture.naturalHeight || 0;
        const over = wide - window.innerWidth;
        const isWide = isPortrait() && over > window.innerWidth * 0.15;
        picture.classList.toggle('is-wide', isWide);
        if (!isWide) return;
        const [from, to] = direction > 0 ? [0.12, 0.88] : [0.88, 0.12];
        direction = -direction;
        picture.style.setProperty('--wide', `${Math.ceil(wide)}px`);
        picture.style.setProperty('--from', `${-Math.round(over * from)}px`);
        picture.style.setProperty('--to', `${-Math.round(over * to)}px`);
    };

    window.SpotlightCard = {
        columns,
        tileWidth,
        sized,
        stop,

        /** The background, sharp on this screen. A standing one shows a piece of a wide picture. */
        screenImage: url =>
            sized(url, isPortrait() ? window.innerHeight * 1.33 : window.innerWidth),

        /** @param {HTMLElement} card @param {string} color - As in #b40f0f */
        setColor(card, color) {
            const [, ...hex] = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(color) || [];
            const rgb = hex.length ? hex.map(value => parseInt(value, 16)) : [180, 15, 15];
            card.style.setProperty('--accent', rgb.join(', '));
            card.style.setProperty('--accent-dark', rgb.map(v => Math.round(v * 0.55)).join(', '));
        },

        /**
         * @param {object} what
         * @param {string} what.className - Name of this kind of card
         * @param {string} what.gridClass - Name of its row of pictures
         * @param {string} what.name
         * @param {string} [what.label] - What the name is: a director, a genre
         * @param {string[]} what.lines - Below the name
         * @param {string[]} [what.titles] - Only on a wide screen
         * @param {string} [what.photo] - Of a person
         * @param {string} [what.backdrop]
         * @param {string} what.color
         * @param {{poster: string, src: string, alt: string}[]} what.items
         */
        create(what) {
            const card = element(`spotlight ${what.className}`);
            this.setColor(card, what.color);

            if (what.backdrop) {
                const picture = document.createElement('img');
                picture.className = 'spotlight-picture';
                picture.src = this.screenImage(what.backdrop);
                picture.alt = '';
                picture.addEventListener('load', () => travel(picture));
                card.appendChild(picture);
            }
            card.appendChild(element('spotlight-color'));
            card.appendChild(element('spotlight-shade'));

            const text = element('spotlight-text');
            if (what.photo) {
                const photo = document.createElement('img');
                photo.className = 'spotlight-photo';
                photo.src = sized(what.photo, window.innerWidth * (isPortrait() ? 0.24 : 0.11));
                photo.alt = '';
                photo.onerror = () => photo.remove();
                text.appendChild(photo);
            }
            if (what.label) text.appendChild(element('spotlight-label', what.label));
            const name = element('spotlight-name', what.name);
            // Letters small enough for the longest word: one is about 0.6 times as wide as high
            const longest = Math.max(1, ...what.name.split(/[\s-]+/).map(word => word.length));
            const [largest, room] = isPortrait() ? [11, 90] : [5, 38];
            name.style.setProperty(
                '--name-size',
                Math.min(largest, room / (longest * 0.6)).toFixed(2)
            );
            text.appendChild(name);
            what.lines
                .filter(Boolean)
                .forEach(line => text.appendChild(element('spotlight-line', line)));
            if (what.titles?.length && !isPortrait())
                text.appendChild(element('spotlight-titles', what.titles.join(' · ')));
            card.appendChild(text);

            const grid = element(`spotlight-grid ${what.gridClass}`);
            what.items.forEach((item, i) => {
                const img = document.createElement('img');
                img.src = item.src || '';
                img.dataset.poster = item.poster || '';
                img.alt = item.alt || '';
                img.style.cssText = `opacity: 0; animation: spotlightTile 0.8s cubic-bezier(0.2, 0.7, 0.2, 1) ${(0.5 + i * 0.09).toFixed(2)}s forwards;`;
                img.onerror = () => img.classList.add('is-missing');
                grid.appendChild(img);
            });
            card.appendChild(grid);
            return card;
        },

        /** Lets a card come in over the one that is there */
        show(container, card) {
            stop();
            [...container.children].forEach(old => {
                old.className = 'spotlight is-ready spotlight-leaving';
            });
            container.appendChild(card);
            const picture = card.querySelector('.spotlight-picture');
            const comeIn = () => {
                if (card.classList.contains('is-ready')) return;
                card.classList.add('is-ready');
                leaving.push(setTimeout(stop, 1600));
            };
            if (!picture || picture.complete) return comeIn();
            picture.addEventListener('load', comeIn, { once: true });
            picture.addEventListener('error', comeIn, { once: true });
            leaving.push(setTimeout(comeIn, 2500));
        },
    };
})();
