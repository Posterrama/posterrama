// The parts of System that only show something: the log, how fast it goes, and stored pictures.
import {
    h,
    fill,
    icon,
    button,
    seg,
    note,
    toast,
    plural,
    bytes,
    ago,
    debounce,
    dialog,
    copy,
    loading,
    field,
} from './ui.js';
import { get, post } from './api.js';
import { select } from './fields.js';

/* ---- Log ---- */

const LEVELS = [
    ['all', 'Everything'],
    ['warn', 'Warnings and errors'],
    ['error', 'Only errors'],
];
const WRITES = [
    ['error', 'Only errors'],
    ['warn', 'Warnings and errors'],
    ['info', 'Normal'],
    ['debug', 'Everything, for finding a problem'],
];
const kindOf = level =>
    /^(ERROR|FATAL)$/i.test(level) ? 'error' : /^WARN/i.test(level) ? 'warn' : 'info';
// In the time of the server, like the log on its disk
const timeOf = line => String(line.timestamp || '').replace(/^.*[ T](\d\d:\d\d:\d\d).*$/, '$1');
const MOST = 1000;

export async function logs(box) {
    let all = [];
    let waiting = [];
    let level = 'all';
    let query = '';
    let paused = false;
    let source;
    let again;
    let ended = false;
    const status = h('span', { class: 'soft', role: 'status', style: { 'align-self': 'center' } });
    const list = h('div', { class: 'loglist', role: 'log', 'aria-label': 'Log', tabindex: '0' });
    const fits = line => {
        const kind = kindOf(line.level);
        if (level === 'error' && kind !== 'error') return false;
        if (level === 'warn' && kind === 'info') return false;
        return !query || JSON.stringify(line).toLowerCase().includes(query);
    };
    const capital = word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    const draw = line => {
        const kind = kindOf(line.level);
        const rest = Object.entries(line).filter(
            ([key, value]) =>
                !['timestamp', 'level', 'message'].includes(key) &&
                !/^\d+$/.test(key) &&
                value !== null &&
                value !== undefined
        );
        const text = String(line.message ?? '');
        const summary = h(
            'summary',
            {},
            h('time', {}, timeOf(line)),
            h(
                'span',
                { class: `kind ${kind}` },
                { error: 'Error', warn: 'Warning' }[kind] || capital(String(line.level))
            ),
            h('span', { class: 'text' }, text.split('\n')[0])
        );
        const node = h('details', {}, summary);
        // Most lines are never opened, so their details are made when that happens
        node.addEventListener(
            'toggle',
            () => {
                const details = [
                    text,
                    `${line.timestamp} ${line.level}`,
                    ...rest.map(
                        ([key, value]) =>
                            `${key}: ${typeof value === 'object' ? JSON.stringify(value, null, 2) : value}`
                    ),
                ].join('\n');
                node.append(
                    h(
                        'div',
                        { class: 'more' },
                        h('pre', {}, details),
                        button('Copy', { small: true, icon: 'copy', onClick: () => copy(details) })
                    )
                );
            },
            { once: true }
        );
        return node;
    };
    const drawAll = () => {
        const shown = all.filter(fits).reverse(); // newest on top
        fill(
            list,
            shown.length
                ? shown.map(draw)
                : h('p', { class: 'soft empty-line' }, query ? 'Nothing found' : 'Nothing here')
        );
    };
    const flush = debounce(() => {
        const fresh = waiting;
        waiting = [];
        if (!fresh.length) return;
        all = [...all, ...fresh].slice(-MOST);
        const before = list.scrollHeight;
        const top = list.scrollTop;
        const lines = fresh.filter(fits).reverse().map(draw);
        if (lines.length) list.querySelector('.empty-line')?.remove();
        list.prepend(...lines);
        while (list.children.length > MOST) list.lastChild.remove();
        // Reading further down: what is read stays in place
        if (top > 8) list.scrollTop = top + list.scrollHeight - before;
    }, 250);
    const read = async () => {
        const answer = await get(`/api/admin/logs?limit=${MOST}`);
        all = answer.logs || [];
        waiting = [];
        drawAll();
    };
    const watch = () => {
        clearTimeout(again);
        source?.close();
        if (ended || paused || document.hidden) return;
        source = new EventSource('/api/admin/logs/stream');
        source.addEventListener('open', () => (status.textContent = 'Live'));
        source.addEventListener('message', event => {
            try {
                const message = JSON.parse(event.data);
                if (message.type !== 'log') return;
                waiting.push(message.data);
                flush();
            } catch (_) {
                /* not a line of the log */
            }
        });
        source.addEventListener('error', () => {
            source.close();
            status.textContent = 'Connecting again';
            again = setTimeout(watch, 5000);
        });
    };
    const visible = () => {
        if (document.hidden) source?.close();
        else if (!paused)
            read()
                .catch(() => {})
                .then(watch);
    };
    const hold = button('Pause', {
        icon: 'pause',
        onClick: async () => {
            paused = !paused;
            hold.setLabel(paused ? 'Continue' : 'Pause');
            hold.querySelector('.icon').replaceWith(icon(paused ? 'play' : 'pause'));
            if (paused) {
                source?.close();
                status.textContent = 'Paused';
            } else {
                await read();
                watch();
            }
        },
    });
    const { currentLevel } = await get('/api/admin/logs/level').catch(() => ({}));
    fill(
        box,
        h(
            'div',
            { class: 'finder' },
            h('input', {
                type: 'search',
                class: 'input',
                placeholder: 'Search in the log',
                'aria-label': 'Search in the log',
                onInput: debounce(event => {
                    query = event.target.value.trim().toLowerCase();
                    drawAll();
                }, 200),
            }),
            hold,
            h(
                'a',
                { class: 'btn', href: '/api/admin/logs/download?format=txt', download: '' },
                icon('download'),
                h('span', {}, 'Download')
            )
        ),
        h(
            'div',
            { class: 'group' },
            seg(
                LEVELS,
                level,
                next => {
                    level = next;
                    drawAll();
                },
                { 'aria-label': 'What to show' }
            ),
            status
        ),
        list,
        currentLevel &&
            field(
                'What Posterrama writes down',
                select(
                    WRITES.some(([id]) => id === currentLevel)
                        ? WRITES
                        : [...WRITES, [currentLevel, currentLevel]],
                    currentLevel,
                    async next => {
                        const done = await post('/api/admin/logs/level', { level: next });
                        toast(done?.stored === false ? 'Until Posterrama restarts' : 'Saved');
                    },
                    { 'aria-label': 'What Posterrama writes down' }
                )
            )
    );
    await read();
    watch();
    document.addEventListener('visibilitychange', visible);
    return () => {
        ended = true;
        clearTimeout(again);
        source?.close();
        document.removeEventListener('visibilitychange', visible);
    };
}

/* ---- Performance ---- */

const clock = time =>
    new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** One line over time, with its values under the pointer and for the arrow keys */
function chart({ title, help, points, unit, min = 0 }) {
    const W = 600;
    const H = 150;
    const svg = (tag, props) => {
        const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [key, value] of Object.entries(props)) node.setAttribute(key, value);
        return node;
    };
    const say = value => `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10}${unit}`;
    const last = points[points.length - 1];
    const now = h('b', {}, last ? say(last.y) : 'Nothing yet');
    const head = h(
        'figcaption',
        {},
        h('div', {}, h('span', {}, title), help && h('span', { class: 'soft small' }, help)),
        now
    );
    if (points.length < 2)
        return h(
            'figure',
            { class: 'chart' },
            head,
            h('p', { class: 'soft small' }, 'The line appears after a few minutes.')
        );
    const top = niceTop(Math.max(min, ...points.map(one => one.y)));
    const from = points[0].x;
    const span = last.x - from || 1;
    const at = one => [((one.x - from) / span) * W, H - (one.y / top) * H];
    const path = points
        .map((one, i) => `${i ? 'L' : 'M'}${at(one).map(n => n.toFixed(1))}`)
        .join('');
    const plot = svg('svg', {
        viewBox: `0 0 ${W} ${H}`,
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
    });
    for (const part of [0, 0.5, 1])
        plot.append(
            svg('line', {
                x1: 0,
                x2: W,
                y1: H * part,
                y2: H * part,
                class: part === 1 ? 'base' : 'grid',
            })
        );
    plot.append(
        svg('path', { d: `${path}L${W},${H}L0,${H}Z`, class: 'area' }),
        svg('path', { d: path, class: 'line' })
    );
    const dot = h('i', { class: 'dot', hidden: true });
    const tip = h('span', { class: 'tip', hidden: true });
    const area = h(
        'div',
        {
            class: 'plot',
            tabindex: '0',
            role: 'img',
            'aria-label': `${title}: now ${say(last.y)}, highest ${say(Math.max(...points.map(one => one.y)))}`,
        },
        plot,
        dot,
        tip
    );
    let chosen = points.length - 1;
    const show = i => {
        chosen = Math.min(points.length - 1, Math.max(0, i));
        const one = points[chosen];
        const [x, y] = at(one);
        for (const node of [dot, tip]) node.hidden = false;
        dot.style.left = tip.style.left = `${(x / W) * 100}%`;
        dot.style.top = `${(y / H) * 100}%`;
        tip.style.translate = `${-(x / W) * 100}% 0`;
        fill(tip, h('b', {}, say(one.y)), ` ${clock(one.x)}`);
    };
    const hide = () => (dot.hidden = tip.hidden = true);
    area.addEventListener('pointermove', event => {
        const { left, width } = area.getBoundingClientRect();
        const time = from + ((event.clientX - left) / width) * span;
        let near = 0;
        points.forEach((one, i) => {
            if (Math.abs(one.x - time) < Math.abs(points[near].x - time)) near = i;
        });
        show(near);
    });
    area.addEventListener('pointerleave', hide);
    area.addEventListener('blur', hide);
    area.addEventListener('keydown', event => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        show(tip.hidden ? chosen : chosen + step);
    });
    return h(
        'figure',
        { class: 'chart' },
        head,
        h(
            'div',
            { class: 'with-scale' },
            h(
                'div',
                { class: 'scale soft small' },
                h('span', {}, say(top)),
                h('span', {}, `0${unit}`)
            ),
            area
        ),
        h(
            'div',
            { class: 'times soft small' },
            h('span', {}, clock(from)),
            h('span', {}, clock(last.x))
        )
    );
}

const niceTop = value => {
    const size = 10 ** Math.floor(Math.log10(value || 1));
    return [1, 2, 2.5, 5, 10].map(one => one * size).find(one => one >= value) || value;
};

export async function performance(box) {
    let sort = 'count';
    const now = h('dl', { class: 'facts even' });
    const charts = h('div', { class: 'charts' });
    const table = h('div', { class: 'scroll-x' });
    let data;
    const drawTable = () => {
        const list = [...(data.requests.topEndpoints || [])]
            .sort((a, b) => (sort === 'path' ? a.path.localeCompare(b.path) : b[sort] - a[sort]))
            .slice(0, 40);
        const head = (id, label) =>
            h(
                'th',
                {
                    scope: 'col',
                    'aria-sort':
                        sort === id ? (id === 'path' ? 'ascending' : 'descending') : undefined,
                },
                h(
                    'button',
                    {
                        type: 'button',
                        class: sort === id ? 'sort on' : 'sort',
                        onClick: () => {
                            sort = id;
                            drawTable();
                        },
                    },
                    label
                )
            );
        fill(
            table,
            h(
                'table',
                { class: 'table' },
                h(
                    'thead',
                    {},
                    h(
                        'tr',
                        {},
                        head('path', 'Address'),
                        head('count', 'Times'),
                        head('avgLatency', 'Takes'),
                        head('errorRate', 'Went wrong')
                    )
                ),
                h(
                    'tbody',
                    {},
                    list.map(one =>
                        h(
                            'tr',
                            {},
                            h('td', { class: 'mono' }, one.path),
                            h('td', { class: 'num' }, one.count.toLocaleString('en-US')),
                            h('td', { class: 'num' }, `${Math.round(one.avgLatency)} ms`),
                            h('td', { class: 'num' }, `${one.errorRate || 0}%`)
                        )
                    )
                )
            )
        );
    };
    const read = async () => {
        ({ data } = await get('/api/admin/performance/metrics?period=24h'));
        const speed = data.requests.current;
        const cache = data.cache.current;
        const fact = (name, value) => h('div', {}, h('dt', {}, name), h('dd', {}, value));
        fill(
            now,
            fact('Half of the answers within', `${speed.latency.median} ms`),
            fact('Nearly all within', `${speed.latency.p95} ms`),
            fact('Went wrong', `${speed.errorRate}%`),
            fact('Answered from memory', `${Math.round(cache.hitRate)}%`),
            fact('Screens connected', String(data.websocket?.current?.activeDevices ?? 0))
        );
        const points = (list, key) =>
            (list || [])
                .filter(one => Number.isFinite(one[key]))
                .map(one => ({ x: one.timestamp, y: one[key] }));
        // Not while someone is reading a value from it
        if (charts.querySelector('.plot:hover, .plot:focus')) return;
        const system = data.system?.history || data.cache.history;
        fill(
            charts,
            chart({
                title: 'Time for an answer',
                help: '95 of 100 are faster',
                points: points(data.requests.history, 'p95'),
                unit: ' ms',
                min: 10,
            }),
            chart({
                title: 'Questions per minute',
                points: points(data.requests.history, 'requestsPerMinute'),
                unit: '',
                min: 10,
            }),
            chart({
                title: 'Processor',
                points: points(system, 'cpu'),
                unit: '%',
                min: 100,
            }),
            chart({
                title: 'Memory of this computer',
                points: points(system, 'memory'),
                unit: '%',
                min: 100,
            })
        );
        drawTable();
    };
    fill(
        box,
        h(
            'p',
            { class: 'soft' },
            'Since the last start, at most one day. ms is a thousandth of a second.'
        ),
        now,
        charts,
        h('section', { class: 'block' }, h('h3', { class: 'title' }, 'What is asked for'), table)
    );
    await read();
    const timer = setInterval(() => !document.hidden && read().catch(() => {}), 30000);
    return () => clearInterval(timer);
}

/* ---- Stored pictures ---- */

const SIZES = [
    ['thumbnail', 'Very small'],
    ['preview', 'Small'],
    ['medium', 'Middle'],
    ['high', 'Large'],
    ['original', 'As the source has it'],
];

export async function pictures(box) {
    let page = 1;
    let sort = 'newest';
    const wall = h('div', { class: 'posters titles' });
    const said = h('p', { class: 'soft', role: 'status' });
    const more = button('Show more', {
        onClick: () => {
            page++;
            return read(true);
        },
    });
    const read = async add => {
        const data = await get(`/api/admin/cache/browser?page=${page}&limit=120&sort=${sort}`);
        said.textContent = data.pagination.totalFiles
            ? `${plural(data.pagination.totalFiles, 'picture')}, together ${bytes(data.analytics.totalSizeMB * 1048576)}`
            : 'Nothing is stored yet. Copies come by themselves when screens show posters.';
        if (!add) fill(wall);
        wall.append(
            ...data.files.map(file =>
                h(
                    'button',
                    {
                        type: 'button',
                        'aria-label': `Picture of ${bytes(file.size)}, ${ago(file.mtime)}`,
                        onClick: () =>
                            dialog({
                                title: bytes(file.size),
                                body: () => [
                                    h('img', { class: 'stored', src: file.url, alt: '' }),
                                    h(
                                        'p',
                                        { class: 'soft' },
                                        `Stored: ${ago(file.mtime).toLowerCase()}`
                                    ),
                                    h('p', { class: 'soft small mono file' }, file.filename),
                                ],
                            }),
                    },
                    h('img', { src: file.thumbnailUrl, alt: '', loading: 'lazy' })
                )
            )
        );
        more.hidden = !data.pagination.hasNext;
    };
    const about = h('div');
    fill(
        box,
        h(
            'div',
            { class: 'group' },
            seg(
                [
                    ['newest', 'Newest'],
                    ['oldest', 'Oldest'],
                    ['largest', 'Largest'],
                    ['smallest', 'Smallest'],
                ],
                sort,
                next => {
                    sort = next;
                    page = 1;
                    read().catch(error => toast(error.message, { kind: 'bad' }));
                },
                { 'aria-label': 'Order' }
            ),
            button('Why so many?', {
                onClick: async () => {
                    fill(about, loading());
                    const { analysis } = await get('/api/admin/cache/analyze');
                    const sizes = SIZES.filter(([id]) => analysis.qualityTiers[id]?.count);
                    fill(
                        about,
                        note(
                            h(
                                'div',
                                {},
                                h(
                                    'p',
                                    {},
                                    'A poster is stored in every size a screen asks for, so a tablet does not have to load the picture of a large TV.' +
                                        (sizes.length ? ' These are now stored:' : '')
                                ),
                                sizes.length > 0 &&
                                    h(
                                        'dl',
                                        { class: 'pairs' },
                                        sizes.map(([id, name]) => [
                                            h('dt', {}, name),
                                            h(
                                                'dd',
                                                {},
                                                `${plural(analysis.qualityTiers[id].count, 'picture')}, ${bytes(analysis.qualityTiers[id].totalMB * 1048576)}`
                                            ),
                                        ])
                                    )
                            )
                        )
                    );
                },
            })
        ),
        about,
        said,
        wall,
        h('div', { class: 'group' }, more)
    );
    await read();
}
