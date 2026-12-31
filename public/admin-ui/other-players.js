// Library: players that Posterrama asks itself what they play: those of a home cinema, Kodi and those
// of Home Assistant.
import { h, fill, button, toast, warn, note } from './ui.js';
import { post, loadSettings, saveSettings } from './api.js';
import { finish } from './reading.js';
import { settingsForm } from './form.js';
import { useNow, wrong, live, gone } from './sources.js';
import { cinemaPlayers, cinemaPlayersInUse } from './cinema-players.js';

const KODI_PORT = 8080;
const MOST = 20;
const SECRETS = { kodi: 'KODI_PASSWORD', home: 'HOME_ASSISTANT_TOKEN' };
const NAMES = { kodi: 'Kodi', home: 'Home Assistant' };
const isHttps = address => /^https:\/\//i.test(address || '');

/** For the list of the library: what is in use */
export function otherPlayersLine(config) {
    const { players = {} } = config;
    const inUse = [
        players.kodi?.enabled && NAMES.kodi,
        players.homeAssistant?.enabled && NAMES.home,
        ...cinemaPlayersInUse(config),
    ].filter(Boolean);
    return (
        inUse.join(', ').replace(/, ([^,]*)$/, ' and $1') ||
        'Kodi, Home Assistant, Kaleidescape and more, for Now playing'
    );
}

const ownCertificate = (part, address) => ({
    key: `${part}.insecureHttps`,
    label: 'Accept its own certificate',
    help: 'Only when you made the certificate yourself',
    type: 'switch',
    def: false,
    when: v => isHttps(v(address)),
});

export async function otherPlayers(box, { app, changed }) {
    const { config, env } = await loadSettings(true);
    const { kodi = {}, homeAssistant: home = {} } = config.players || {};
    const has = { kodi: !!env[SECRETS.kodi], home: !!env[SECRETS.home] };
    const values = {
        kodi: {
            enabled: !!kodi.enabled,
            hostname: kodi.hostname || '',
            port: kodi.port || KODI_PORT,
            username: kodi.username || '',
            insecureHttps: !!kodi.insecureHttps,
        },
        home: {
            enabled: !!home.enabled,
            url: home.url || '',
            entities: home.entities || [],
            insecureHttps: !!home.insecureHttps,
        },
    };
    // Whether to use it was already asked here
    const decided = {};
    let form = null;
    const value = key => {
        const [part, name] = key.split('.');
        return form ? form.value(key) : values[part][name];
    };
    const typed = part => {
        const secret = value(part === 'kodi' ? 'kodi.password' : 'home.token');
        if (part === 'home')
            return {
                type: 'homeassistant',
                url: value('home.url'),
                insecureHttps: value('home.insecureHttps'),
                ...(secret ? { token: secret } : {}),
            };
        return {
            type: 'kodi',
            hostname: value('kodi.hostname'),
            port: value('kodi.port'),
            username: value('kodi.username'),
            insecureHttps: value('kodi.insecureHttps'),
            ...(secret ? { password: secret } : {}),
        };
    };
    const test = part => post('/api/admin/test-player', typed(part));
    const canAskHome = () => !!value('home.url') && (has.home || !!value('home.token'));

    form = settingsForm({
        sections: [
            {
                title: NAMES.kodi,
                list: [
                    {
                        key: 'kodi.enabled',
                        label: 'Use Kodi',
                        help: 'Shows the film that plays on it',
                        type: 'switch',
                        def: false,
                    },
                    {
                        key: 'kodi.hostname',
                        label: 'Address',
                        help: 'Of the computer or box where Kodi runs. First turn on “Allow remote control via HTTP” in Kodi, under Settings, Services, Control.',
                        type: 'text',
                        placeholder: '192.168.1.20',
                        trim: true,
                        maxlength: 253,
                        def: '',
                    },
                    {
                        key: 'kodi.port',
                        label: 'Port',
                        type: 'number',
                        min: 1,
                        max: 65535,
                        def: KODI_PORT,
                    },
                    {
                        key: 'kodi.username',
                        label: 'User name',
                        help: 'With the password, as they are there in Kodi',
                        type: 'text',
                        trim: true,
                        maxlength: 200,
                        def: '',
                    },
                    { key: 'kodi.password', label: 'Password', type: 'secret' },
                    ownCertificate('kodi', 'kodi.hostname'),
                ],
            },
            {
                title: NAMES.home,
                list: [
                    {
                        key: 'home.enabled',
                        label: 'Use Home Assistant',
                        help: 'Shows what plays on a television, box or speaker that it knows',
                        type: 'switch',
                        def: false,
                    },
                    {
                        key: 'home.url',
                        label: 'Address',
                        type: 'text',
                        placeholder: 'http://homeassistant.local:8123',
                        trim: true,
                        maxlength: 500,
                        def: '',
                    },
                    {
                        key: 'home.token',
                        label: 'Token',
                        help: 'In Home Assistant: click your name, then Security, and make a long-lived access token',
                        type: 'secret',
                    },
                    ownCertificate('home', 'home.url'),
                    live({
                        key: 'home.entities',
                        label: 'Players to follow',
                        help: 'A film from your own library gets the poster from there. Music shows the cover of its album.',
                        empty: () =>
                            canAskHome() ? 'No players found' : 'Fill in the connection first',
                        gone: gone(NAMES.home),
                        load: async () => {
                            if (!canAskHome()) return [];
                            const { players = [] } = await test('home');
                            return {
                                sure: true,
                                options: players.map(one => [one.id, one.name]),
                            };
                        },
                    }),
                ],
            },
        ],
        stored: values,
        secrets: { 'kodi.password': has.kodi, 'home.token': has.home },
        restarts: ['kodi.password', 'home.token'],
        save: async (draft, keys) => {
            const { kodi: player, home: house } = draft;
            if (player.enabled && !player.hostname)
                throw wrong('kodi.hostname', 'Type the address of Kodi first');
            if (house.enabled && !house.url)
                throw wrong('home.url', 'Type the address of Home Assistant first');
            if (house.url && !/^https?:\/\//i.test(house.url))
                throw wrong('home.url', 'The address starts with http:// or https://');
            if (house.enabled && !has.home && !house.token)
                throw wrong('home.token', 'Type the token first');
            if (house.enabled && !house.entities.length)
                throw wrong('home.entities', 'Choose a player first');
            if (house.entities.length > MOST)
                throw wrong('home.entities', `Choose at most ${MOST} players`);
            const problems = [];
            const isComplete = {
                kodi: !!player.hostname,
                home: !!house.url && (has.home || !!house.token) && !!house.entities.length,
            };
            for (const [part, name] of Object.entries(NAMES)) {
                const isNew = keys.some(key => key.startsWith(`${part}.`));
                if (draft[part].enabled || !isComplete[part] || !isNew || decided[part]) continue;
                if (keys.includes(`${part}.enabled`)) continue;
                const answer = await useNow(name, () => test(part), {
                    text: 'Then your screens show what plays there.',
                });
                if (answer.yes) {
                    draft[part].enabled = true;
                    keys.push(`${part}.enabled`);
                }
                if (answer.problem) problems.push(answer.problem);
                decided[part] ||= answer.yes !== undefined;
            }
            const { password, ...ofKodi } = player;
            const { token, ...ofHome } = house;
            ofKodi.hostname = ofKodi.hostname.replace(/\/+$/, '');
            ofHome.url = ofHome.url.replace(/\/+$/, '');
            const stored = (await loadSettings(true)).config.players || {};
            // Only what was changed here: the rest can have been changed on another page. A part
            // that is new is stored as a whole.
            const mine = (part, all, stored) =>
                Object.fromEntries(
                    Object.entries(all).filter(
                        ([key]) => !stored || keys.includes(`${part}.${key}`)
                    )
                );
            const change = {
                ...(password && { [SECRETS.kodi]: password.trim() }),
                ...(token && { [SECRETS.home]: token.trim() }),
            };
            const answer = await saveSettings(
                {
                    players: {
                        kodi: mine('kodi', ofKodi, stored.kodi),
                        homeAssistant: mine('home', ofHome, stored.homeAssistant),
                    },
                },
                change
            );
            has.kodi ||= !!password;
            has.home ||= !!token;
            // A password or token is read when Posterrama starts
            if (answer && Object.keys(change).length) answer.restartRequired = true;
            await finish(answer);
            for (const problem of problems) warn(problem);
            changed();
        },
    });
    Object.entries(NAMES).forEach(([part, name], index) =>
        form.section(index).append(
            h(
                'div',
                { class: 'group' },
                button('Connect', {
                    icon: 'link',
                    'aria-label': `Connect ${name}`,
                    onClick: async () => {
                        if (!value(part === 'kodi' ? 'kodi.hostname' : 'home.url'))
                            throw new Error('Type the address first');
                        const { message } = await test(part);
                        if (part === 'home') await form.reload();
                        if (value(`${part}.enabled`)) return void toast(message);
                        decided[part] = true;
                        form.change(`${part}.enabled`, true);
                        toast(
                            part === 'home' && !value('home.entities').length
                                ? `${message}. Choose the players to follow, then save.`
                                : `${message}, and is turned on. Save to use it.`,
                            { time: 7000 }
                        );
                    },
                })
            )
        )
    );
    const cinema = h('section', { class: 'block' });
    cinemaPlayers(cinema, { config, changed });
    form.node.prepend(cinema);
    fill(
        box,
        !config.cinema?.nowPlaying?.enabled &&
            note(
                'Your screens show this in Cinema when “Show what is playing” is on. It is off now.',
                {
                    action: button('Go there', { onClick: () => app.go('look/playing/cinema') }),
                }
            ),
        form.node,
        form.bar
    );
    return form;
}
