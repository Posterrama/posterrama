// The players and libraries that count for "Now playing": the same choice for everybody and for one
// screen.
import { h, fill } from './ui.js';
import { get } from './api.js';
import { multi } from './fields.js';

const SOURCES = {
    plex: 'Plex',
    jellyfin: 'Jellyfin',
    kodi: 'Kodi',
    homeassistant: 'Home Assistant',
    kaleidescape: 'Kaleidescape',
    zidoo: 'Zidoo',
    dune: 'Dune HD',
    rvolution: 'R_volution',
};

/** What can be chosen; without an answer only what was chosen before */
export const askPlayers = () =>
    get('/api/players').then(
        answer => ({ players: answer?.players || [], libraries: answer?.libraries || [] }),
        () => ({ players: [], libraries: [] })
    );

/** Two with the same name get what they differ in; one that is playing is easy to recognise */
function optionsOf(players) {
    const count = name => players.filter(one => one.name === name).length;
    return players.map(one => {
        const more =
            count(one.name) > 1 && [one.detail, SOURCES[one.source]].filter(Boolean).join(', ');
        return [
            one.id,
            `${one.name}${more ? ` (${more})` : ''}${one.playing ? ', playing now' : ''}`,
        ];
    });
}

/**
 * Chips with players. The value is a list of { id, name }: a player that is off for a long time
 * keeps its name that way.
 * @param {any[]} value
 * @param {(next: any[]) => void} onChange
 */
export function playerChips(value, onChange, { label, asked = askPlayers() } = {}) {
    let chosen = value || [];
    let known = [];
    let inner;
    const box = h('div', {}, h('span', { class: 'soft' }, 'Loading'));
    const ids = () => chosen.map(one => one.id);
    const draw = () => {
        const ours = chosen.filter(one => !known.some(other => other.id === one.id));
        const all = [...known, ...ours.map(one => ({ ...one, name: one.name || one.id }))];
        inner = multi(
            optionsOf(all),
            ids(),
            next => {
                chosen = next.map(id => {
                    const { name } = all.find(one => one.id === id);
                    return { id, name };
                });
                onChange(chosen);
            },
            {
                label,
                empty: 'No players seen yet. Play something on one, and it comes here.',
            }
        );
        fill(box, inner);
    };
    box.set = next => {
        const isNew = (next || []).some(one => !known.some(other => other.id === one.id));
        chosen = next || [];
        if (inner && isNew) draw();
        else inner?.set(ids());
    };
    asked.then(answer => {
        known = answer.players;
        draw();
    });
    return box;
}
