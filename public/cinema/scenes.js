/**
 * More to see of one film than its poster: a teaser poster made of a scene, its cast, and the day
 * it came out. Each takes a part of the time that the film is on the screen.
 *
 * Everything is loaded and drawn before a picture comes in, and only moves by transform and
 * opacity, so that a simple TV shows it without a hitch.
 */
(function () {
    'use strict';

    const SHORTEST = 9000; // Less is too short to look at something
    const LEAVES = 1000;
    const DRAWS = 350;
    const LETTERS = "'League Gothic', Impact, 'Arial Narrow', sans-serif";
    const SMALL = "Archivo, 'Helvetica Neue', Arial, sans-serif";

    const CSS = `
@font-face{font-family:'League Gothic';src:url('/fonts/league-gothic.woff2') format('woff2');font-display:swap}
@font-face{font-family:'Archivo';src:url('/fonts/archivo.woff2') format('woff2');font-weight:400 700;font-display:swap}
.scn{position:fixed;inset:0;z-index:99;overflow:hidden;opacity:.005;transition:opacity ${LEAVES}ms ease;
  background:var(--dark);color:var(--light);font-family:${SMALL};text-align:center;pointer-events:none}
.scn.is-on{opacity:1}
.scn:not(.is-live) *{animation-play-state:paused!important}
.scn *{box-sizing:border-box;margin:0;padding:0}
.scn p{font-weight:500}
.scn canvas.air{position:absolute;inset:-12%;width:124%;height:124%;opacity:.62;filter:saturate(1.7)}
.scn .logo{display:block;object-fit:contain;filter:drop-shadow(0 calc(5*var(--u)) calc(16*var(--u)) rgba(0,0,0,.5))}
.scn .logo.is-dark{filter:brightness(0) invert(1)}
.scn .name{font-family:${LETTERS};text-transform:uppercase;line-height:.92;color:#fff;font-weight:400;letter-spacing:.01em;text-wrap:balance}
.scn .up{animation:scn-up 1.5s cubic-bezier(.2,.7,.2,1) var(--after,0s) both}
@keyframes scn-up{from{opacity:0;transform:translate3d(0,calc(18*var(--u)),0)}to{opacity:1;transform:none}}
.scn .film{position:absolute;top:0;left:0;will-change:transform;animation:scn-pan var(--pan,26s) cubic-bezier(.3,0,.2,1) both}
@keyframes scn-pan{from{transform:var(--from)}to{transform:var(--to)}}

.scn-teaser .picture{position:absolute;inset:0 0 auto;overflow:hidden}
.scn-teaser .picture::after{content:'';position:absolute;inset:0 0 -1px;background:linear-gradient(to top,var(--dark) 0,rgb(var(--tone)/.86) 14%,rgb(var(--tone)/.35) 34%,rgb(var(--tone)/0) 56%)}
.scn-teaser .words{position:absolute;display:flex;flex-direction:column;align-items:center;left:calc(44*var(--u));right:calc(44*var(--u));bottom:calc(36*var(--u));gap:calc(23*var(--u))}
.scn-teaser .glow{position:absolute;inset:44% -30% -14%;background:radial-gradient(closest-side,rgb(var(--bright)/.4),rgb(var(--bright)/.16) 52%,transparent)}
.scn-teaser.is-wide .glow{inset:-10% 34% -10% -24%}
.scn-teaser.is-wide.at-right .glow{inset:-10% -24% -10% 34%}
.scn-teaser .tagline{color:var(--bright);font-size:calc(17*var(--u));line-height:1.45;letter-spacing:.14em;margin-right:-.14em;text-transform:uppercase;text-wrap:balance;max-width:calc(430*var(--u));text-shadow:0 0 calc(14*var(--u)) var(--dark)}
.scn-teaser .tagline.is-long{font-size:calc(14.5*var(--u))}
.scn-teaser .when{font-size:calc(15*var(--u));font-weight:600;letter-spacing:.34em;margin-right:-.34em;color:#fff;text-transform:uppercase}
.scn-teaser .when.is-long{letter-spacing:.16em;margin-right:-.16em}
.scn-teaser .bill{font-family:${LETTERS};font-size:calc(15*var(--u));line-height:1.28;letter-spacing:.07em;text-transform:uppercase;text-wrap:balance;opacity:.88}
.scn-teaser .bill b{font-weight:400;font-size:calc(25*var(--u));letter-spacing:.045em}
.scn-teaser .bill span{margin:0 calc(5*var(--u));display:inline-block}
.scn-teaser .facts{display:flex;gap:calc(14*var(--u));align-items:center;justify-content:center;font-size:calc(13*var(--u));font-weight:600;letter-spacing:.06em;opacity:.92;margin-top:calc(-5*var(--u))}
.scn-teaser .facts i{font-style:normal;border:max(1px,calc(1*var(--u))) solid currentColor;border-radius:calc(3*var(--u));padding:calc(3*var(--u)) calc(6*var(--u))}
.scn-teaser.is-wide .picture{inset:0}
.scn-teaser.is-wide .picture::after{background:linear-gradient(to var(--side),var(--dark) 0,rgb(var(--tone)/.9) 24%,rgb(var(--tone)/.45) 44%,rgb(var(--tone)/0) 66%)}
.scn-teaser.is-wide .words{top:0;bottom:0;justify-content:center;left:auto;right:auto;width:calc(372*var(--u));gap:calc(20*var(--u))}
.scn-teaser.is-wide.at-left .words{left:calc(34*var(--u))}
.scn-teaser.is-wide.at-right .words{right:calc(34*var(--u))}
.scn-teaser.is-wide .bill{font-size:calc(13*var(--u))}
.scn-teaser.is-wide .bill b{font-size:calc(21*var(--u))}

.scn-cast .faces{position:absolute;inset:0 0 auto;display:grid;gap:calc(3*var(--u))}
.scn-cast figure{position:relative;overflow:hidden;background:var(--dark)}
.scn-cast figure img{position:absolute;top:0;left:0;width:100%;height:82%;object-fit:cover;object-position:50% 18%}
.scn-cast figure::after{content:'';position:absolute;inset:46% 0 -1px;background:linear-gradient(to top,var(--dark) 33%,rgb(var(--tone)/.78) 50%,rgb(var(--tone)/0))}
.scn-cast .veil{position:absolute;inset:0;background:var(--dark);opacity:.3;animation:scn-look 20s linear var(--turn) infinite both}
@keyframes scn-look{0%,25%,100%{opacity:.3}4%,21%{opacity:0}}
.scn-cast figcaption{position:absolute;z-index:2;left:calc(12*var(--u));right:calc(12*var(--u));bottom:calc(16*var(--u))}
.scn-cast figcaption .role{font-size:calc(14*var(--u));font-weight:600;line-height:1.3;color:var(--bright);margin-top:calc(6*var(--u));display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.scn-cast .under{position:absolute;left:0;right:0;bottom:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(14*var(--u));padding:0 calc(30*var(--u))}
.scn-cast .meet{font-size:calc(14*var(--u));font-weight:600;letter-spacing:.34em;margin-right:-.34em;text-transform:uppercase;color:var(--bright)}

.scn-years .words{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(20*var(--u))}
.scn-years .number{font-family:${LETTERS};line-height:.8;padding:.06em .04em 0;color:transparent;background-size:cover;background-position:50% 30%;-webkit-background-clip:text;background-clip:text;-webkit-text-stroke:calc(1.6*var(--u)) var(--bright);filter:brightness(var(--more)) saturate(1.25);animation:scn-near 14s cubic-bezier(.2,.6,.2,1) both;will-change:transform}
@keyframes scn-near{from{transform:scale(.93)}to{transform:none}}
.scn-years .ago{font-family:${LETTERS};font-size:calc(66*var(--u));line-height:1;letter-spacing:.05em;margin-right:-.05em;text-transform:uppercase;color:#fff}
.scn-years .day{font-size:calc(16*var(--u));font-weight:600;letter-spacing:.28em;margin-right:-.28em;text-transform:uppercase;color:var(--bright)}
.scn-years .logo,.scn-years .name{margin-top:calc(16*var(--u))}
.scn-years.is-wide .words{gap:calc(12*var(--u))}
.scn-years.is-wide .ago{font-size:calc(48*var(--u))}
.scn-years.is-wide .logo,.scn-years.is-wide .name{margin-top:calc(8*var(--u))}

body.cinema-scene-covers :is(#info-container,.cinema-header,.cinema-footer,.cinema-ambilight,.cinema-vignette,.cinema-background,.cinema-starfield){visibility:hidden!important}
body.cinema-scene-on .cinema-rating-badge,body.cinema-scene-on .cinema-awards-badge{visibility:hidden}
body.cinema-scene-teaser .cinema-qr-code{top:2rem!important;bottom:auto!important;left:auto!important;right:2rem!important;animation:scn-qr 1.2s .6s both}
body.cinema-scene-teaser.cinema-scene-qr-left .cinema-qr-code{left:2rem!important;right:auto!important}
@keyframes scn-qr{from{opacity:0}to{opacity:1}}
body.cinema-scene-cast .cinema-qr-code,body.cinema-scene-years .cinema-qr-code{visibility:hidden}
@media (prefers-reduced-motion:reduce){.scn *{animation-duration:1ms!important;animation-delay:0s!important}.scn-cast .veil{animation:none!important;opacity:0}}
`;

    const make = (tag, name, parent, text) => {
        const node = document.createElement(tag);
        if (name) node.className = name;
        if (text !== undefined) node.textContent = text;
        parent?.append(node);
        return node;
    };
    const nameOf = person => (person && typeof person === 'object' ? person.name : person) || '';
    const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
    const listOf = value => (Array.isArray(value) ? value : value ? [value] : []);

    /** @returns {boolean} Not for games, music and what the owner made */
    const isFilm = media =>
        !!media &&
        !media.ownPoster &&
        !media.isWhole && // The cover of an album that plays
        !['game', 'music', 'album', 'track', 'motion'].includes(
            String(media.type || '').toLowerCase()
        );

    const FACES = 4;
    const facesOf = media => listOf(media.cast).filter(one => one?.name && one.thumbUrl);

    /**
     * What comes one after the other while a film is on the screen
     * @param {any} media
     * @param {{teaser?: string, cast?: boolean, years?: number|null, turnMs: number, count?: number}} wishes
     * @returns {{kind: string, ms: number}[]}
     */
    function planOf(media, { teaser = 'never', cast = false, years = null, turnMs, count = 0 }) {
        const poster = [{ kind: 'poster', ms: turnMs }];
        if (!isFilm(media)) return poster;
        const hasTeaser = teaser !== 'never' && !!media.backgroundUrl;
        const main = hasTeaser
            ? teaser === 'always'
                ? ['teaser']
                : ['poster', 'teaser']
            : ['poster'];
        const others = [];
        if (years > 0 && media.backgroundUrl)
            others.push({ kind: 'years', ms: clamp(turnMs * 0.2, SHORTEST, 20000) });
        if (cast && facesOf(media).length >= FACES)
            others.push({ kind: 'cast', ms: clamp(turnMs * 0.25, SHORTEST, 40000) });

        // Another film comes soon: one thing of each, and with the next film something else
        if ((main.length + others.length) * SHORTEST > turnMs) {
            const all = [...others.map(one => one.kind), ...main];
            // The day itself is only today
            const kind = all[0] === 'years' ? 'years' : all[count % all.length];
            return [{ kind, ms: turnMs }];
        }
        const rest = turnMs - others.reduce((sum, one) => sum + one.ms, 0);
        const long = main.map(kind => ({ kind, ms: rest / main.length }));
        return [
            ...others.filter(one => one.kind === 'years'),
            ...long,
            ...others.filter(one => one.kind === 'cast'),
        ];
    }

    // ----- Pictures -----
    const core = () => window.PosterramaCore;
    async function pictureOf(url, width) {
        if (!url) return null;
        const own = core();
        const sized = own?.sizedImage ? own.sizedImage(url, width) : url;
        const image = await own?.loadImage?.(sized);
        if (!image?.naturalWidth) return null;
        await image.decode?.().catch(() => {});
        image.alt = '';
        return image;
    }

    /** The same picture very small: to read a large one stops the page for a moment */
    const smallOf = url => pictureOf(url, 200 / (window.devicePixelRatio || 1));

    /** Only the light of a scene: a few spots of colour that flow into each other */
    function airOf(image) {
        const canvas = document.createElement('canvas');
        const isWide = window.innerWidth > window.innerHeight;
        [canvas.width, canvas.height] = isWide ? [8, 5] : [5, 8];
        const context = canvas.getContext('2d');
        if (context) {
            context.imageSmoothingQuality = 'high';
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
        }
        canvas.className = 'air';
        return canvas;
    }

    /** The colours of a scene, and where in it something is to be seen */
    function readScene(image) {
        const [w, h] = [48, 27];
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const columns = new Array(w).fill(0);
        let sum = [0, 0, 0];
        let brightest = [0, 0, 0];
        let best = 0;
        let brightness = 0;
        try {
            context.drawImage(image, 0, 0, w, h);
            const { data } = context.getImageData(0, 0, w, h);
            for (let y = 0; y < h; y++)
                for (let x = 0; x < w; x++) {
                    const at = (y * w + x) * 4;
                    const [r, g, b] = [data[at], data[at + 1], data[at + 2]];
                    const most = Math.max(r, g, b);
                    const range = most - Math.min(r, g, b);
                    brightness += most / (w * h);
                    sum = sum.map((v, i) => v + data[at + i] * (range + 8));
                    if (range * most > best) {
                        best = range * most;
                        brightest = [r, g, b];
                    }
                    if (!x || y > h * 0.8) continue;
                    // Edges, and above all the colours of a face
                    const isSkin = r > g && g > b && r - b > 20 && r > 70;
                    columns[x] +=
                        Math.abs(r - data[at - 4]) +
                        Math.abs(g - data[at - 3]) +
                        Math.abs(b - data[at - 2]) +
                        (isSkin ? 45 : 0);
                }
        } catch (_) {
            // Not from our own server: without colours of its own
        }
        const scaled = (rgb, to, more, depth = 1) => {
            const most = Math.max(...rgb) || 1;
            return rgb.map(v => Math.round((v / most) ** depth * to + more));
        };
        const least = Math.min(...brightest);
        const vivid = best > 4000 ? brightest.map(v => v - least * 0.5) : [230, 190, 120];
        return {
            air: airOf(image),
            columns,
            brightness,
            tone: scaled(sum, 30, 2, 2.2).join(' '),
            light: scaled(sum, 55, 192).join(' '),
            bright: scaled(vivid, 150, 105).join(' '),
        };
    }

    /** A dark logo cannot be read on a dark poster */
    function isDark(logo) {
        const canvas = document.createElement('canvas');
        canvas.width = 40;
        canvas.height = 20;
        try {
            const context = canvas.getContext('2d', { willReadFrequently: true });
            context.drawImage(logo, 0, 0, 40, 20);
            const { data } = context.getImageData(0, 0, 40, 20);
            let light = 0;
            let count = 0;
            for (let at = 0; at < data.length; at += 4) {
                if (data[at + 3] < 128) continue;
                light += Math.max(data[at], data[at + 1], data[at + 2]);
                count++;
            }
            return count > 0 && light / count < 85;
        } catch (_) {
            return false;
        }
    }

    // ----- Letters -----
    const ruler = document.createElement('canvas');
    /** The size at which the longest line of these words is as wide as the room */
    function sizeFor(lines, room, most) {
        const context = ruler.getContext?.('2d');
        if (!context) return most;
        context.font = `100px ${LETTERS}`;
        const widest = Math.max(
            ...lines.map(line => context.measureText(line.toUpperCase()).width)
        );
        return widest ? Math.min(most, (room / widest) * 98) : most;
    }
    /** Over at most so many lines, with the longest of them as short as possible */
    function linesOf(text, most) {
        const words = text.split(/\s+/).filter(Boolean);
        const fits = room => {
            const lines = [];
            for (const word of words) {
                const both = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
                if (lines.length && both.length <= room) lines[lines.length - 1] = both;
                else lines.push(word);
            }
            return lines;
        };
        let room = Math.max(1, ...words.map(word => word.length));
        while (fits(room).length > most) room++;
        return fits(room);
    }

    /** The logo of the film, or its title in the letters of a film poster */
    function titleOf(media, [logo, small], parent, u, width, height) {
        if (logo) {
            const shape = logo.naturalWidth / logo.naturalHeight;
            const wide = Math.min(width, height * shape);
            logo.className = small && isDark(small) ? 'logo is-dark' : 'logo';
            logo.style.width = `${wide * u}px`;
            logo.style.height = `${(wide / shape) * u}px`;
            parent.append(logo);
            return logo;
        }
        const lines = linesOf(String(media.title || ''), 3);
        const name = make('h1', 'name', parent, media.title);
        name.style.fontSize = `${sizeFor(lines, width * u, (height / lines.length) * 1.05 * u)}px`;
        name.style.maxWidth = `${width * u}px`;
        return name;
    }

    const logoOf = (media, width) =>
        Promise.all([pictureOf(media.clearLogoUrl, width), smallOf(media.clearLogoUrl)]);

    const screen = () => {
        const [w, h] = [window.innerWidth, window.innerHeight];
        const isWide = w > h;
        return {
            w,
            h,
            isWide,
            u: isWide ? Math.min(w / 960, h / 540) : Math.min(w / 540, h / 900),
        };
    };

    function stageFor(kind, { isWide, u }, look) {
        const stage = make('section', `scn scn-${kind}${isWide ? ' is-wide' : ''}`);
        const set = (name, value) => stage.style.setProperty(name, value);
        set('--u', `${u}px`);
        set('--tone', look.tone);
        set('--dark', `rgb(${look.tone})`);
        set('--light', `rgb(${look.light})`);
        set('--bright', `rgb(${look.bright})`);
        return stage;
    }
    const comesUp = (node, after) => {
        node.classList.add('up');
        node.style.setProperty('--after', `${after}s`);
        return node;
    };

    // ----- The teaser poster -----
    function billOf(media, parent) {
        const bill = make('p', 'bill');
        const say = (before, names, after) => {
            const part = make('span', '', bill);
            if (before) part.append(`${before} `);
            names.forEach((name, at) => {
                if (at) part.append(' & ');
                make('b', '', part, name);
            });
            if (after) part.append(` ${after}`);
            bill.append(' ');
        };
        const isSeries = /show|series|tv/i.test(media.type || '');
        const studio = nameOf(listOf(media.studios)[0]) || media.studio;
        const makers = listOf(media.directors).map(nameOf).filter(Boolean).slice(0, 2);
        const cast = listOf(media.cast)
            .map(nameOf)
            .filter(name => name && !makers.includes(name))
            .slice(0, 6);
        if (studio) say('', [studio], 'presents');
        if (makers.length) say(isSeries ? 'a series by' : 'a film by', makers);
        cast.forEach((name, at) =>
            say(at === 0 ? 'starring' : at === cast.length - 1 ? 'and' : '', [name])
        );
        if (!bill.childElementCount) return null;
        parent.append(bill);
        return bill;
    }

    function factsOf(media, parent) {
        const facts = make('p', 'facts');
        const minutes = media.runtime || Math.round(media.runtimeMs / 60000) || 0;
        if (media.contentRating) make('i', '', facts, media.contentRating);
        if (minutes) make('span', '', facts, `${minutes} min`);
        const quality = media.resolution || media.qualityLabel;
        if (quality && !/^sd$/i.test(quality)) make('span', '', facts, quality);
        if (media.hasDolbyVision || media.hasHDR)
            make('span', '', facts, media.hasDolbyVision ? 'Dolby Vision' : 'HDR');
        if (!facts.childElementCount) return null;
        parent.append(facts);
        return facts;
    }

    async function makeTeaser(media, { coming, onlyPoster }, ms) {
        const place = screen();
        const { w, h, isWide, u } = place;
        const high = isWide ? h : h * 0.66;
        const [scene, small, logo] = await Promise.all([
            // A larger one costs memory, and nobody sees the difference
            pictureOf(media.backgroundUrl, 1920 / (window.devicePixelRatio || 1)),
            smallOf(media.backgroundUrl),
            logoOf(media, 400 * u),
        ]);
        if (!scene || !small) return null;
        const look = readScene(small);
        const stage = stageFor('teaser', place, look);
        const shape = scene.naturalWidth / scene.naturalHeight;
        const wide = Math.max(w, high * shape);
        const picture = make('div', 'picture', stage);
        picture.style.height = `${high}px`;
        scene.className = 'film';
        scene.style.width = `${wide}px`;
        scene.style.height = `${wide / shape}px`;
        picture.append(scene);

        const { columns } = look;
        if (isWide) {
            // The words stand where there is least to see
            const sum = list => list.reduce((all, one) => all + one, 0);
            const isLeft = sum(columns.slice(0, 20)) <= sum(columns.slice(-20));
            stage.classList.add(isLeft ? 'at-left' : 'at-right');
            stage.style.setProperty('--side', isLeft ? 'right' : 'left');
            stage.isCodeLeft = !isLeft;
            const up = Math.max(0, wide / shape - h) * 0.3;
            stage.style.setProperty('--from', `translate3d(0,${-up}px,0) scale(1.09)`);
            stage.style.setProperty('--to', `translate3d(0,${-up}px,0) scale(1)`);
        } else {
            // From beside it to the part of the scene where most is to be seen
            const part = clamp(Math.round((48 * w) / wide), 1, 48);
            let most = 0;
            let at = 0;
            for (let from = 0; from + part <= 48; from++) {
                let sum = 0;
                for (let i = 0; i < part; i++)
                    sum += columns[from + i] * (1 - Math.abs(i / part - 0.5) * 0.7);
                if (sum > most) [most, at] = [sum, from];
            }
            const room = wide - w;
            // The code goes to the corner where it hides the least
            const third = Math.max(1, Math.round(part / 3));
            const seen = columns.slice(at, at + part);
            const sum = list => list.reduce((all, one) => all + one, 0);
            stage.isCodeLeft = sum(seen.slice(0, third)) < sum(seen.slice(-third));
            const to = -Math.min(room, (at / 48) * wide);
            const from = clamp(
                to + (at > 24 - part / 2 ? 1 : -1) * Math.min(150 * u, w * 0.28),
                -room,
                0
            );
            stage.style.setProperty('--from', `translate3d(${from}px,0,0) scale(1.05)`);
            stage.style.setProperty('--to', `translate3d(${to}px,0,0) scale(1)`);
        }
        stage.style.setProperty('--pan', `${clamp(ms / 1000, 14, 40)}s`);

        make('div', 'glow', stage);
        const words = make('div', 'words', stage);
        const { tagline } = media;
        if (tagline && tagline.length < 130) {
            const line = make('p', 'tagline', words, tagline);
            line.classList.toggle('is-long', tagline.length > 60);
            comesUp(line, 1.2);
        }
        comesUp(
            titleOf(media, logo, words, u, isWide ? 350 : 400, isWide ? 130 : 165),
            tagline ? 0.5 : 0.7
        );
        const when = coming || (media.year ? String(media.year) : '');
        if (when) {
            const line = comesUp(make('p', 'when', words, when), 1.7);
            line.classList.toggle('is-long', when.length > 6);
        }
        const bill = billOf(media, words);
        if (bill) comesUp(bill, 2.1);
        const facts = !onlyPoster && factsOf(media, words);
        if (facts) comesUp(facts, 2.3);
        return stage;
    }

    // ----- The cast -----
    async function makeCast(media) {
        const place = screen();
        const { w, h, isWide, u } = place;
        const across = isWide ? 4 : 2;
        const width = w / across;
        const [scene, logo, ...photos] = await Promise.all([
            smallOf(media.backgroundUrl || media.posterUrl),
            logoOf(media, 330 * u),
            ...facesOf(media).map(async person => ({
                person,
                photo: await pictureOf(person.thumbUrl, width),
            })),
        ]);
        const faces = photos.filter(one => one.photo).slice(0, FACES);
        if (!scene || faces.length < FACES) return null;
        const look = readScene(scene);
        const stage = stageFor('cast', place, look);
        stage.append(look.air);
        const high = Math.round(h * (isWide ? 0.78 : 0.81));
        const grid = make('div', 'faces', stage);
        grid.style.height = `${high}px`;
        grid.style.gridTemplateColumns = `repeat(${across}, 1fr)`;
        faces.forEach(({ person, photo }, at) => {
            const card = make('figure', '', grid);
            photo.alt = '';
            card.append(photo);
            const veil = make('div', 'veil', card);
            veil.style.setProperty('--turn', `${2 + at * 5}s`);
            const words = make('figcaption', '', card);
            const lines = linesOf(person.name, 2);
            const name = make('h2', 'name', words);
            for (const line of lines) make('div', '', name, line);
            name.style.fontSize = `${sizeFor(lines, width - 26 * u, 46 * u)}px`;
            const role = String(person.role || '').trim();
            if (role && role !== 'Actor') make('p', 'role', words, role);
            comesUp(card, 0.25 + at * 0.22);
        });
        const under = make('div', 'under', stage);
        under.style.height = `${h - high}px`;
        comesUp(make('p', 'meet', under, 'Meet the cast'), 1.2);
        comesUp(titleOf(media, logo, under, u, 330, isWide ? 54 : 86), 1.4);
        return stage;
    }

    // ----- So many years ago today -----
    async function makeYears(media, { years }) {
        const place = screen();
        const { w, h, isWide, u } = place;
        const [scene, small, logo] = await Promise.all([
            pictureOf(media.backgroundUrl, 1920 / (window.devicePixelRatio || 1)),
            smallOf(media.backgroundUrl),
            logoOf(media, 330 * u),
        ]);
        if (!scene || !small) return null;
        const look = readScene(small);
        const stage = stageFor('years', place, look);
        stage.append(look.air);
        const words = make('div', 'words', stage);
        const [year, month, day] = String(media.releaseDate).slice(0, 10).split('-').map(Number);
        const date = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-GB', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
        });
        comesUp(make('p', 'day', words, date), 1);
        const number = make('div', 'number', words, String(years));
        const size = sizeFor([String(years)], w * (isWide ? 0.5 : 0.84), h * (isWide ? 0.56 : 0.6));
        number.style.fontSize = `${size}px`;
        // A night scene would make a number that nobody can read
        number.style.setProperty(
            '--more',
            clamp(165 / (look.brightness || 165), 1, 2.6).toFixed(2)
        );
        number.style.backgroundImage = `url("${scene.src.replace(/["\\\n]/g, encodeURIComponent)}")`;
        comesUp(make('p', 'ago', words, `${years === 1 ? 'Year' : 'Years'} ago today`), 0.7);
        comesUp(titleOf(media, logo, words, u, 330, isWide ? 66 : 110), 1.4);
        return stage;
    }

    // ----- One after the other -----
    const MAKERS = { teaser: makeTeaser, cast: makeCast, years: makeYears };
    let token = 0; // Another film came in the meantime
    let stage = null; // What is over the poster now
    let timer = 0;
    let count = 0;
    let sheet = null;

    function mark(kind) {
        const { classList } = document.body;
        classList.toggle('cinema-scene-on', !!kind);
        classList.toggle('cinema-scene-qr-left', !!stage?.isCodeLeft);
        for (const one of Object.keys(MAKERS))
            classList.toggle(`cinema-scene-${one}`, one === kind);
    }
    function takeAway(old) {
        if (!old) return;
        old.classList.remove('is-on');
        // Unless it came back in the meantime
        setTimeout(() => old !== stage && old.remove(), LEAVES + 100);
    }
    function leave() {
        takeAway(stage);
        stage = null;
        document.body.classList.remove('cinema-scene-covers');
        mark(null);
    }
    async function comeIn(next, kind) {
        const old = stage;
        stage = next;
        document.body.append(next);
        // Drawn, nearly invisible, before anything moves: large pictures take a simple TV a moment
        await new Promise(resolve => setTimeout(resolve, DRAWS));
        if (stage !== next) return next.remove();
        next.classList.add('is-on', 'is-live');
        mark(kind);
        setTimeout(() => {
            // The one before it stayed under it, or the poster would shine through
            old?.remove();
            // Nobody sees what is under it, so a simple TV does not have to draw that
            if (stage === next) document.body.classList.add('cinema-scene-covers');
        }, LEAVES + 100);
    }

    /**
     * @param {any} media - The film whose poster is on the screen
     * @param {any} wishes - See planOf, and: isBusy (something else has the screen, such as a
     *   trailer), makeRoom (told what comes, so that a trailer can go for a while), coming (words instead of the year), onlyPoster, first (what to begin with)
     */
    async function start(media, wishes) {
        const mine = ++token;
        clearTimeout(timer);
        let plan = planOf(media, { ...wishes, count: count++ });
        if (wishes.first && plan.some(one => one.kind === wishes.first))
            while (plan[0].kind !== wishes.first) plan.push(plan.shift());
        if (plan.every(one => one.kind === 'poster')) return leave();
        if (!sheet) {
            sheet = make('style', '', document.head, CSS);
            for (const font of ["40px 'League Gothic'", '500 16px Archivo'])
                document.fonts?.load?.(font).catch(() => {});
        }
        await document.fonts?.load?.("40px 'League Gothic'").catch(() => {});

        for (let at = 0; mine === token; at++) {
            const { kind, ms } = plan[at % plan.length];
            let next = null;
            if (kind !== 'poster') {
                next = await MAKERS[kind](media, wishes, ms).catch(() => null);
                if (mine !== token) return;
                if (!next) {
                    // Without its pictures: the others go on, and at least there is the poster
                    plan = plan.filter(one => one.kind !== kind);
                    if (!plan.length) plan = [{ kind: 'poster', ms }];
                    at = -1;
                    if (plan.every(one => one.kind === 'poster')) return leave();
                    continue;
                }
            }
            wishes.makeRoom?.(kind);
            if (next && !wishes.isBusy?.()) await comeIn(next, kind);
            else leave();
            for (let left = ms; left > 0 || plan.length === 1;) {
                await new Promise(resolve => (timer = setTimeout(resolve, 500)));
                if (mine !== token) return;
                const isBusy = !!wishes.isBusy?.();
                if (isBusy && stage) leave();
                else if (!isBusy && next && !stage) await comeIn(next, kind);
                const isHeld =
                    window.__posterramaPaused || window.__posterramaPoweredOff || document.hidden;
                if (!isHeld) left -= 500;
            }
        }
    }

    function stop() {
        token++;
        clearTimeout(timer);
        leave();
    }

    window.PosterramaScenes = { start, stop, planOf };
})();
