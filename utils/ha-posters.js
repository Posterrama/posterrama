/**
 * The dashboard for Home Assistant: for every screen its poster from edge to edge, and below it a
 * cinema ticket with the title and the buttons.
 *
 * It only uses cards that Home Assistant has itself. What does not change (the ticket and the name
 * of the screen) is drawn as SVG in the address of the picture; poster, texts and buttons lie on
 * top of it. The demo uses this too, so nothing of Node.js here.
 */

const COLORS = ['#ff8a5c', '#ff4f9a', '#ffb43c', '#4fd1ff', '#a48bff', '#5fe08a'];
const FONT = 'Roboto,Helvetica,Arial,sans-serif';
/** Every live picture keeps a connection open, and a browser has six for one address */
const MOST_LIVE = 3;
/** Size of the drawing for one screen; places on the card are in these units */
const WIDTH = 400;
const HEIGHT = 752;
/** A poster is 2:3, the ticket starts below it */
const POSTER = 600;

/** The code of a screen in the names of its entities, as in mqttBridge */
const codeOf = id =>
    String(id || '')
        .substring(0, 8)
        .replace(/-/g, '')
        .toLowerCase();

const escapeXml = text =>
    String(text).replace(
        /[&<>"']/g,
        one => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[one]
    );

/** A drawing as the address of a picture */
const picture = (width, height, content) => {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${width} ${height}' width='${width}' height='${height}'>${content}</svg>`;
    return `data:image/svg+xml,${svg.replace(/[%#<>"\s]|[^ -~]/gu, encodeURIComponent)}`;
};

/* ---- The ticket ---- */

const TEAR = "<path d='M22 693H378' stroke-width='1.5' stroke-dasharray='5 5'";

/** The name of the screen at the top of the ticket */
function label(name, color) {
    const letters = [...name];
    const text = letters.length > 40 ? `${letters.slice(0, 39).join('')}…` : name;
    return `<text x='22' y='625' font-family='${FONT}' font-weight='700' font-size='12' letter-spacing='.6' fill='${color}'>${escapeXml(text)}</text>`;
}

/** Nobody there, or switched off: no poster and a dark ticket */
const offCard = name =>
    picture(
        WIDTH,
        HEIGHT,
        `<rect width='${WIDTH}' height='${HEIGHT}' fill='#15141c'/><rect y='${POSTER}' width='${WIDTH}' height='${HEIGHT - POSTER}' fill='#211f2b'/>` +
            `<path d='M216 258A42 42 0 1 0 238 318A34 34 0 0 1 216 258Z' fill='none' stroke='#4a4658' stroke-width='5' stroke-linejoin='round'/>` +
            `${label(name, '#c9c4d8')}${TEAR} stroke='#454155'/>` +
            `<text x='22' y='657' font-family='${FONT}' font-size='16' fill='#a7a2b8'>This screen is off</text>`
    );

const onCard = name =>
    picture(
        WIDTH,
        HEIGHT,
        // A little under the poster, so that no line shows between them
        `<rect y='${POSTER - 3}' width='${WIDTH}' height='${HEIGHT}' fill='#fff4dc'/>` +
            `${label(name, '#8a6a2c')}${TEAR} stroke='#d3bf95'/>`
    );

/* ---- One screen ---- */

/** A place on the card in percent, so it fits every width */
const place = (x, y, more = {}) => ({
    left: `${+((x / WIDTH) * 100).toFixed(2)}%`,
    top: `${+((y / HEIGHT) * 100).toFixed(2)}%`,
    ...more,
});
const wide = x => `${+((x / WIDTH) * 100).toFixed(2)}%`;
const high = y => `${+((y / HEIGHT) * 100).toFixed(2)}%`;
const none = { action: 'none' };

/** A round button on the ticket */
const round = (
    x,
    icon,
    title,
    press,
    { size = 22, pad = 8, fill = '#eadfc4', ink = '#241c12' } = {}
) => ({
    type: 'icon',
    icon,
    title,
    tap_action: press,
    hold_action: none,
    style: place(x, 722, {
        '--mdc-icon-size': `${size}px`,
        padding: `${pad}px`,
        'line-height': '0',
        'border-radius': '50%',
        background: fill,
        color: ink,
    }),
});

function screenCard(device, index, live) {
    const color = COLORS[index % COLORS.length];
    const name = device.name || 'Without a name';
    const code = codeOf(device.id);
    const entity = (kind, what) => `${kind}.${what}_${code}`;
    const camera = entity('camera', 'camera_preview');
    const title = entity('sensor', 'media_title');
    const details = entity('sensor', 'media_details');
    const playback = entity('sensor', 'media_playback');
    const mode = entity('select', 'mode_select');
    const power = entity('switch', 'power_toggle');

    const press = what => ({
        action: 'perform-action',
        perform_action: 'button.press',
        target: { entity_id: entity('button', what) },
    });
    const turn = { action: 'toggle' };
    const when = (id, conditions, elements) => ({
        type: 'conditional',
        conditions: [{ condition: 'state', entity: id, ...conditions }],
        elements,
    });
    const scenery = (image, style = {}) => ({
        type: 'image',
        image,
        tap_action: none,
        hold_action: none,
        style: { left: '50%', top: '50%', width: '100%', 'pointer-events': 'none', ...style },
    });
    // A text that is too long fades out at the end
    const text = (id, y, style) =>
        when(id, { state_not: ['unavailable', 'unknown', 'Unknown', 'None', ''] }, [
            {
                type: 'state-label',
                entity: id,
                hold_action: none,
                style: place(0, y, {
                    // Home Assistant leaves 8 pixels before the text; in line with the name
                    left: 'calc(5.5% - 8px)',
                    width: wide(376),
                    overflow: 'hidden',
                    transform: 'translateY(-50%)',
                    'mask-image': 'linear-gradient(90deg, #000 90%, transparent)',
                    ...style,
                }),
            },
        ]);
    const middle = { size: 26, pad: 8, fill: color, ink: '#1a0f1f' };

    return {
        type: 'picture-elements',
        image: offCard(name),
        grid_options: { columns: 12, rows: 'auto' },
        elements: [
            when(power, { state: 'on' }, [
                scenery(onCard(name)),
                // The colours of the poster behind it, for a square cover that leaves room
                {
                    type: 'image',
                    camera_image: camera,
                    aspect_ratio: '2x3',
                    filter: 'blur(18px) saturate(1.5) brightness(.75)',
                    tap_action: none,
                    hold_action: none,
                    style: place(200, POSTER / 2, {
                        width: '100%',
                        height: high(POSTER),
                        overflow: 'hidden',
                        'pointer-events': 'none',
                    }),
                },
                {
                    type: 'image',
                    camera_image: camera,
                    ...(live ? { camera_view: 'live' } : {}),
                    entity: camera,
                    title: name,
                    style: place(200, POSTER / 2, {
                        width: '100%',
                        'max-height': high(POSTER),
                        overflow: 'hidden',
                    }),
                },
                text(title, 647, { color: '#241c12', 'font-size': '19px', 'font-weight': 700 }),
                text(details, 671, { color: '#6b5530', 'font-size': '13px', 'font-weight': 500 }),
                round(40, 'mdi:skip-previous', 'Previous', press('playback_previous')),
                when(playback, { state_not: 'paused' }, [
                    round(96, 'mdi:pause', 'Pause', press('playback_pause'), middle),
                ]),
                when(playback, { state: 'paused' }, [
                    round(96, 'mdi:play', 'Continue', press('playback_resume'), middle),
                ]),
                round(152, 'mdi:skip-next', 'Next', press('playback_next')),
                {
                    type: 'state-label',
                    entity: mode,
                    title: 'Choose what the screen shows',
                    hold_action: none,
                    style: place(326, 722, {
                        transform: 'translate(-100%, -50%)',
                        color: '#241c12',
                        'font-size': '13px',
                        'font-weight': 700,
                        'text-transform': 'capitalize',
                    }),
                },
                {
                    ...round(360, 'mdi:power', 'Switch off', turn),
                    entity: power,
                },
            ]),
            when(power, { state: 'off' }, [
                {
                    ...round(40, 'mdi:power', 'Switch on', turn, middle),
                    entity: power,
                },
            ]),
        ],
    };
}

/* ---- The whole section ---- */

/** The section of a dashboard, as Home Assistant keeps it */
const postersSection = devices => ({
    type: 'grid',
    column_span: Math.min(Math.max(devices.length, 1), 4),
    cards: devices.map((device, index) => screenCard(device, index, devices.length <= MOST_LIVE)),
});

/** Plain values as YAML. Every text is between quotes, so nothing in it can mean something else. */
function toYaml(value, depth = 0) {
    const space = '    '.repeat(depth);
    if (Array.isArray(value)) {
        if (!value.length) return ' []';
        if (value.every(one => typeof one !== 'object')) return ` ${JSON.stringify(value)}`;
        return value.map(one => `\n${space}-   ${toYaml(one, depth + 1).trimStart()}`).join('');
    }
    if (value && typeof value === 'object') {
        return Object.entries(value)
            .map(([key, one]) => {
                const name = /^[a-z_]+$/.test(key) ? key : JSON.stringify(key);
                const inside = Array.isArray(one) ? depth : depth + 1;
                return `\n${space}${name}:${toYaml(one, inside)}`;
            })
            .join('');
    }
    return ` ${JSON.stringify(value)}`;
}

module.exports = {
    postersSection,
    postersYaml: devices => `${toYaml(postersSection(devices)).trim()}\n`,
};
