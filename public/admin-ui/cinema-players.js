// Library, other players: the players of a home cinema. There can be several, so each is a line.
import { h, fill, button, field, formDialog, confirm, toast, toggle, row } from './ui.js';
import { post, loadSettings, saveSettings } from './api.js';
import { select } from './controls.js';

const MOST = 20;
const ISSUES = 'https://github.com/Posterrama/posterrama/issues';

/** `help` says what has to be right at the player itself */
export const KINDS = {
    kaleidescape: {
        name: 'Kaleidescape',
        port: 10000,
        help: 'The address of the player, such as a Strato; not of the movie server that keeps the films.',
    },
    zidoo: {
        name: 'Zidoo',
        port: 9529,
        help: 'It gives the poster of a film that is in its own library. One with a password on its Control Center does not work yet.',
    },
    dune: {
        name: 'Dune HD',
        port: 80,
        help: 'Models with Google TV answer on port 11080: type that below.',
    },
    rvolution: {
        name: 'R_volution and Zappiti Neo',
        port: 80,
        help: 'The poster comes from your own library. Older players of Zappiti do not work.',
    },
};

const nameOf = one => one.name || KINDS[one.type]?.name || one.type;
const newId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
const listOf = config => (Array.isArray(config.players?.devices) ? config.players.devices : []);

/** For the list of the library: the kinds that are in use */
export const cinemaPlayersInUse = config => [
    ...new Set(
        listOf(config)
            .filter(one => one.enabled && KINDS[one.type])
            .map(one => KINDS[one.type].name)
    ),
];

/**
 * @param {HTMLElement} box
 * @param {{config: any, changed: () => void}} options
 */
export function cinemaPlayers(box, { config, changed }) {
    let players = listOf(config);
    const lines = h('div', { class: 'rows' });

    /** Change the list as it is stored now: another page can have changed it meanwhile */
    async function change(edit) {
        const { config: now } = await loadSettings(true);
        const next = edit(listOf(now));
        await saveSettings({ players: { devices: next } });
        players = next;
        draw();
        changed();
    }

    /** Whether to keep it; what does not answer can be off now, and is then right all the same */
    async function answers(player) {
        try {
            const { message } = await post('/api/admin/test-player', {
                type: player.type,
                hostname: player.hostname,
                ...(player.port && { port: player.port }),
            });
            return message;
        } catch (error) {
            const isSure = await confirm({
                title: 'It does not answer',
                text: `${error.message} When it is only turned off now, you can save it all the same.`,
                yes: 'Save it',
                no: 'Back',
            });
            return isSure && 'Saved. It is on your screens as soon as it answers.';
        }
    }

    async function edit(before) {
        const player = before || { id: newId(), type: Object.keys(KINDS)[0], enabled: true };
        let { type } = player;
        const text = (name, value, props = {}) =>
            h('input', { class: 'input', name, value, autocomplete: 'off', ...props });
        const hostname = text('hostname', player.hostname || '', {
            required: true,
            maxlength: 253,
            placeholder: '192.168.1.40',
        });
        const name = text('name', player.name || '', { maxlength: 60, placeholder: 'Film room' });
        const port = text('port', player.port || '', { type: 'number', min: 1, max: 65535 });
        const help = h('p', { class: 'help' });
        const show = () => {
            help.textContent = KINDS[type].help;
            port.placeholder = KINDS[type].port;
        };
        show();
        await formDialog({
            title: before ? nameOf(before) : 'Add a player',
            yes: 'Connect',
            content: () => [
                field(
                    'Which player',
                    select(
                        Object.entries(KINDS).map(([id, kind]) => [id, kind.name]),
                        type,
                        value => {
                            type = value;
                            show();
                        }
                    )
                ),
                field('Address', hostname),
                help,
                field('What you call it', name, 'So that you recognise it when there are more'),
                field('Port', port, 'Only when it is another one than usual'),
            ],
            submit: async () => {
                const next = {
                    ...player,
                    type,
                    name: name.value.trim(),
                    hostname: hostname.value
                        .trim()
                        .replace(/^https?:\/\//i, '')
                        .replace(/\/.*$/, ''),
                };
                delete next.port;
                if (Number(port.value)) next.port = Number(port.value);
                const message = await answers(next);
                if (!message) return false;
                await change(list => {
                    const others = list.filter(one => one.id !== next.id);
                    if (others.length >= MOST) throw new Error(`There can be ${MOST} players`);
                    return list.length === others.length
                        ? [...list, next]
                        : list.map(one => (one.id === next.id ? next : one));
                });
                toast(message, { time: 5000 });
            },
        });
    }

    async function remove(player) {
        const isSure = await confirm({
            title: `Remove ${nameOf(player)}?`,
            text: 'Your screens no longer show what plays on it. You can add it again later.',
            yes: 'Remove',
            danger: true,
        });
        if (isSure) await change(list => list.filter(one => one.id !== player.id));
    }

    function draw() {
        fill(
            lines,
            players.map(player =>
                row(
                    nameOf(player),
                    [
                        player.name && (KINDS[player.type]?.name || player.type),
                        [player.hostname, player.port].filter(Boolean).join(':'),
                    ]
                        .filter(Boolean)
                        .join(', '),
                    KINDS[player.type] &&
                        button('Change', {
                            'aria-label': `Change ${nameOf(player)}`,
                            onClick: () => edit(player),
                        }),
                    button('Remove', {
                        square: true,
                        plain: true,
                        icon: 'trash',
                        'aria-label': `Remove ${nameOf(player)}`,
                        onClick: () => remove(player),
                    }),
                    toggle(
                        !!player.enabled,
                        enabled =>
                            change(list =>
                                list.map(one => (one.id === player.id ? { ...one, enabled } : one))
                            ),
                        { 'aria-label': `Use ${nameOf(player)}` }
                    )
                )
            )
        );
    }
    draw();
    fill(
        box,
        h('h3', { class: 'title' }, 'Players of a home cinema'),
        h(
            'p',
            { class: 'soft' },
            `${Object.values(KINDS)
                .map(one => one.name)
                .join(', ')
                .replace(
                    /, ([^,]*)$/,
                    ' and $1'
                )}. Posterrama only asks what plays, and never operates them. `,
            'This was made from what the makers write about them, and not tried on real ones yet. ',
            h('a', { href: ISSUES, target: '_blank', rel: 'noopener' }, 'Tell us how it goes'),
            '.'
        ),
        lines,
        h(
            'div',
            { class: 'group' },
            button('Add a player', { icon: 'plus', onClick: () => edit() })
        )
    );
}
