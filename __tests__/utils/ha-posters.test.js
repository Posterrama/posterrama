/**
 * The dashboard for Home Assistant with a poster and a ticket for every screen.
 */
const yaml = require('js-yaml');
const { postersSection, postersYaml } = require('../../utils/ha-posters');
const generator = require('../../utils/haDashboardGenerator');

const screens = (...names) =>
    names.map((name, i) => ({ id: `ab12cd3${i}-0000-4000-8000-000000000000`, name }));
const drawing = address => decodeURIComponent(address.replace('data:image/svg+xml,', ''));
const all = element => [element, ...(element.elements || []).flatMap(all)];
const cardsOf = devices => postersSection(devices).cards;

test('the text is exactly the dashboard, whatever a screen is called', () => {
    const devices = screens('Hall: "upstairs" # 1', "Mum's <b>&amp;</b> room\n- x", 'Küche 🎬');
    expect(yaml.load(postersYaml(devices))).toEqual(postersSection(devices));
    expect(yaml.load(generator.generateDashboard(devices))).toEqual(postersSection(devices));
});

test('every drawing is valid and shows the name of the screen', () => {
    const name = 'Mum\'s <b>&</b> "room" 🎬';
    const [card] = cardsOf(screens(name));
    const images = all(card).flatMap(one => one.image || []);
    expect(images).toHaveLength(2);
    for (const image of images) {
        expect(image).toMatch(/^data:image\/svg\+xml,[!-~]+$/);
        const page = new (require('jsdom').JSDOM)().window;
        const svg = new page.DOMParser().parseFromString(drawing(image), 'image/svg+xml');
        expect(svg.querySelector('parsererror')).toBeNull();
        expect(svg.querySelector('text').textContent).toBe(name);
    }
});

test('a very long name is cut off', () => {
    const [card] = cardsOf(screens('A very long name for a screen that goes on and on'));
    expect(drawing(card.image)).toContain('>A very long name for a screen that goes…</text>');
});

test('as wide as there are screens, at most four', () => {
    const span = n => postersSection(screens(...Array(n).fill('Hall'))).column_span;
    expect([0, 1, 3, 4, 9].map(span)).toEqual([1, 1, 3, 4, 4]);
});

test('posters are live as long as the browser has connections left', () => {
    const live = n =>
        cardsOf(screens(...Array(n).fill('Hall')))
            .flatMap(all)
            .filter(one => one.camera_view === 'live').length;
    expect([live(1), live(3), live(4)]).toEqual([1, 3, 0]);
});

test('a screen that is off has no poster, and can be switched on again', () => {
    const [card] = cardsOf(screens('Hall'));
    const [on, off] = card.elements;
    expect(card.elements).toHaveLength(2);
    expect([on, off].map(one => one.conditions[0])).toEqual([
        { condition: 'state', entity: 'switch.power_toggle_ab12cd30', state: 'on' },
        { condition: 'state', entity: 'switch.power_toggle_ab12cd30', state: 'off' },
    ]);
    expect(off.elements).toEqual([
        expect.objectContaining({
            entity: 'switch.power_toggle_ab12cd30',
            tap_action: { action: 'toggle' },
        }),
    ]);
});

test('the big button pauses, and continues while it is paused', () => {
    const [card] = cardsOf(screens('Hall'));
    const buttons = all(card)
        .filter(one => one.conditions?.[0].entity === 'sensor.media_playback_ab12cd30')
        .map(({ conditions: [{ state, state_not }], elements: [button] }) => [
            state ? `is ${state}` : `not ${state_not}`,
            button.tap_action.target.entity_id,
        ]);
    expect(buttons).toEqual([
        ['not paused', 'button.playback_pause_ab12cd30'],
        ['is paused', 'button.playback_resume_ab12cd30'],
    ]);
});

test('the plain list with every control is still there', () => {
    const section = yaml.load(generator.generateDashboard(screens('Hall'), { style: 'controls' }));
    expect(section.cards.map(one => one.type)).toEqual(['heading', 'vertical-stack']);
});
