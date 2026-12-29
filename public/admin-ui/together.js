// Whether screens show the same poster (config key syncEnabled): the same choices for all screens
// and for a profile.
import { h, seg } from './ui.js';

export const TOGETHER = [
    [false, 'Each on its own'],
    [true, 'The same together'],
    ['different', 'Always different'],
];

const HELP = {
    false: 'Every screen chooses its own posters. Now and then two of them can show the same one.',
    true: 'Screensavers show the same poster and change at the same moment. Screens with Cinema or Wallart go their own way.',
    different:
        'No two of your screens show the same poster at the same time. With Wallart only the large poster counts. With fewer titles than screens, a poster can still be on two of them.',
};

const LIKE = 'like';
const nameOf = value => TOGETHER.find(([id]) => id === (value ?? true))?.[1] || '';

/**
 * @param {boolean|string|undefined} value - undefined for a profile without a choice of its own
 * @param {(value: any) => void} onChange
 * @param {{like?: string, usual?: any}} [options] - like: name of what else counts, such as “As all
 *   screens”, with that choice in `usual`
 */
export function togetherInput(value, onChange, { like, usual } = {}) {
    const hint = h('p', { class: 'help soft', role: 'status' });
    const shown = now => (like && now === undefined ? LIKE : (now ?? true));
    const tell = now => {
        hint.textContent = now === LIKE ? `Now: ${nameOf(usual).toLowerCase()}` : HELP[now];
    };
    const kind = seg(
        [...(like ? [[LIKE, like]] : []), ...TOGETHER],
        shown(value),
        next => {
            tell(next);
            onChange(next === LIKE ? undefined : next);
        },
        { 'aria-label': 'Posters on several screens' }
    );
    // Four choices: two by two
    kind.classList.add(like ? 'pairs' : 'wrap');
    tell(shown(value));
    const node = h('div', { class: 'together' }, kind, hint);
    node.set = next => {
        kind.set(shown(next));
        tell(shown(next));
    };
    return node;
}
