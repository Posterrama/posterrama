// Library: what is on its way, from Radarr, Sonarr and Lidarr.
import { h, fill, button, toast, warn } from './ui.js';
import { post, loadSettings, saveSettings } from './api.js';
import { finish } from './reading.js';
import { settingsForm } from './form.js';
import { useNow, wrong } from './sources.js';

const PROGRAMS = {
    radarr: { name: 'Radarr', what: 'films', port: 7878 },
    sonarr: { name: 'Sonarr', what: 'series', port: 8989 },
    lidarr: { name: 'Lidarr', what: 'albums', port: 8686 },
};
const DAYS = { min: 1, max: 365, def: 60 };
const TITLES = { min: 1, max: 100, def: 20 };

const isComplete = one => !!(one?.url && one.apiKey);

/** The switch in the list of sources; false when there is nothing to turn on yet */
export function turnedComing(stored = {}, on) {
    const sources = stored.sources || [];
    if (!on) return { ...stored, enabled: false };
    if (!sources.some(isComplete)) return false;
    // Everything was turned off one by one: then all of them come back
    const some = sources.some(one => one.enabled && isComplete(one));
    return {
        ...stored,
        enabled: true,
        sources: some ? sources : sources.map(one => ({ ...one, enabled: isComplete(one) })),
    };
}

export async function coming(box, { changed, counted }) {
    const stored = (await loadSettings(true)).config.comingSoon || {};
    const first = (from, type) => (from.sources || []).find(one => one.type === type) || {};
    const has = {};
    const values = {
        daysAhead: stored.daysAhead ?? DAYS.def,
        maxItems: stored.maxItems ?? TITLES.def,
    };
    for (const type of Object.keys(PROGRAMS)) {
        const one = first(stored, type);
        has[type] = !!one.apiKey;
        values[type] = {
            enabled: !!(stored.enabled && one.enabled),
            url: one.url || '',
            insecureHttps: !!one.insecureHttps,
        };
    }
    // Whether to use it was already asked here
    const decided = {};
    let form = null;
    const typed = type => {
        const apiKey = form.value(`${type}.apiKey`);
        return {
            type,
            url: form.value(`${type}.url`),
            insecureHttps: form.value(`${type}.insecureHttps`),
            ...(apiKey ? { apiKey } : {}),
        };
    };
    const isNew = type =>
        !decided[type] &&
        (!!form.value(`${type}.apiKey`) ||
            ['url', 'insecureHttps'].some(
                key => form.value(`${type}.${key}`) !== values[type][key]
            ));

    const program = (type, { name, what, port }) => ({
        title: `${what[0].toUpperCase()}${what.slice(1)} from ${name}`,
        list: [
            {
                key: `${type}.enabled`,
                label: `Use ${name}`,
                help: `Posters of ${what} it is waiting for`,
                type: 'switch',
                def: false,
            },
            {
                key: `${type}.url`,
                label: 'Address',
                type: 'text',
                placeholder: `http://192.168.1.10:${port}`,
                trim: true,
                def: '',
                maxlength: 500,
            },
            {
                key: `${type}.apiKey`,
                label: 'API key',
                help: `In ${name}, under Settings and then General`,
                type: 'secret',
            },
            {
                key: `${type}.insecureHttps`,
                label: 'Accept its own certificate',
                help: 'Only when it uses https with a certificate you made yourself',
                type: 'switch',
                def: false,
            },
        ],
    });

    form = settingsForm({
        sections: [
            ...Object.entries(PROGRAMS).map(([type, about]) => program(type, about)),
            {
                title: 'What to show',
                list: [
                    {
                        type: 'note',
                        text: 'Posterrama only reads the calendar. What is in your library already does not come by here, except when a new season starts.',
                    },
                    {
                        key: 'daysAhead',
                        label: 'Days ahead',
                        help: `From ${DAYS.min} to ${DAYS.max}`,
                        type: 'number',
                        ...DAYS,
                    },
                    {
                        key: 'maxItems',
                        label: 'At most this many titles',
                        help: `From ${TITLES.min} to ${TITLES.max}. Films, albums and new seasons go first.`,
                        type: 'number',
                        ...TITLES,
                    },
                ],
            },
        ],
        stored: values,
        secrets: Object.fromEntries(Object.keys(PROGRAMS).map(one => [`${one}.apiKey`, has[one]])),
        save: async (draft, keys) => {
            const problems = [];
            for (const [type, { name }] of Object.entries(PROGRAMS)) {
                const one = draft[type];
                if (one.enabled && !one.url)
                    throw wrong(`${type}.url`, `Type the address of ${name} first`);
                if (one.url && !/^https?:\/\//i.test(one.url))
                    throw wrong(`${type}.url`, 'The address starts with http:// or https://');
                if (one.enabled && !has[type] && !one.apiKey)
                    throw wrong(`${type}.apiKey`, 'Type the API key first');
            }
            for (const [type, { name }] of Object.entries(PROGRAMS)) {
                const one = draft[type];
                const complete = one.url && (has[type] || one.apiKey);
                if (one.enabled || !complete || !isNew(type) || keys.includes(`${type}.enabled`))
                    continue;
                const answer = await useNow(name, () => post('/api/admin/test-arr', typed(type)), {
                    text: `Then posters of the ${PROGRAMS[type].what} it is waiting for come between the others.`,
                });
                if (answer.yes) {
                    one.enabled = true;
                    keys.push(`${type}.enabled`);
                }
                if (answer.problem) problems.push(answer.problem);
                decided[type] ||= answer.yes !== undefined;
            }
            const fresh = (await loadSettings(true)).config.comingSoon || {};
            const sources = [...(fresh.sources || [])];
            // What was not changed here can have been changed on another page
            const mine = key => (keys.includes(key) ? draft[key] : (fresh[key] ?? draft[key]));
            for (const type of Object.keys(PROGRAMS)) {
                const { apiKey, ...one } = draft[type];
                const at = sources.findIndex(source => source.type === type);
                if (at < 0 && !one.url && !apiKey) continue;
                one.url = one.url.replace(/\/+$/, '');
                const next = at < 0 ? { type, ...one } : { ...sources[at] };
                // Turned off as a whole, all of them are shown as off
                next.enabled = at < 0 ? one.enabled : !!(fresh.enabled && next.enabled);
                for (const key of Object.keys(one))
                    if (keys.includes(`${type}.${key}`) || next[key] === undefined)
                        next[key] = one[key];
                if (apiKey) next.apiKey = apiKey.trim();
                if (at < 0) sources.push(next);
                else sources[at] = next;
                has[type] ||= !!apiKey;
            }
            const answer = await saveSettings({
                comingSoon: {
                    ...fresh,
                    enabled: sources.some(one => one.enabled),
                    daysAhead: mine('daysAhead'),
                    maxItems: mine('maxItems'),
                    sources,
                },
            });
            await finish(answer, undefined, counted);
            for (const problem of problems) warn(problem);
            changed();
        },
    });
    Object.entries(PROGRAMS).forEach(([type, { name }], index) =>
        form.section(index).append(
            h(
                'div',
                { class: 'group' },
                button('Connect', {
                    icon: 'link',
                    'aria-label': `Connect ${name}`,
                    onClick: async () => {
                        if (!typed(type).url) throw new Error('Type the address first');
                        const { message } = await post('/api/admin/test-arr', typed(type));
                        if (form.value(`${type}.enabled`)) return void toast(message);
                        if (!isNew(type))
                            return void toast(`${message}. Turn on “Use ${name}” to show it.`);
                        decided[type] = true;
                        form.change(`${type}.enabled`, true);
                        toast(`${message}, and is turned on. Save to use it.`, { time: 7000 });
                    },
                })
            )
        )
    );
    fill(box, form.node, form.bar);
    return form;
}
