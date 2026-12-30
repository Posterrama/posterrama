/** What Front Row may use of Posterrama: film night, and nothing when that is not there */

const night = {
    settings: { screens: [] },
    status: () => ({ settings: night.settings }),
    change: jest.fn(async () => {}),
    start: jest.fn(async () => {}),
    current: () => null,
};
const mockAsk = jest.fn();
const mockSent = jest.fn();
const mockLeaving = jest.fn();
let leave;
jest.mock('../../services/playerRequest', () => ({ askPlayer: (...args) => mockAsk(...args) }));
jest.mock('../../lib/players', () => ({
    HOME_ASSISTANT: 'homeassistant',
    playerServers: config => config.players || [],
}));
jest.mock('../../utils/wsHub', () => ({
    isConnected: id => id === 'hall',
    sendToDevice: (...args) => mockSent(...args),
    sendCommand: (...args) => mockSent(...args),
}));
const home = { type: 'homeassistant', hostname: 'home.test' };
let mockNight = null;
let mockApp = null;
jest.mock('../../lib/film-night-runner', () => ({ filmNight: () => mockNight }));
jest.mock('../../lib/front-row/index', () => ({
    createFrontRow: options => {
        mockApp = options.app;
        return { leaving: mockLeaving };
    },
}));

const plan = {
    time: '20:30',
    zone: 'Europe/Amsterdam',
    film: { key: 'k1', title: 'Moth', year: 2030 },
};

beforeEach(() => {
    jest.clearAllMocks();
    mockAsk.mockResolvedValue({ data: { state: 'on' } });
    mockNight = night;
    const on = jest.spyOn(process, 'on').mockImplementation((name, fn) => {
        if (name === 'exit') leave = fn;
        return process;
    });
    require('../../lib/front-row/start')({
        config: { players: [home] },
        getTitles: () => [],
        onRefresh: () => {},
    });
    on.mockRestore();
});

test('hears it when Posterrama stops by itself', () => {
    leave();
    expect(mockLeaving).toHaveBeenCalledTimes(1);
});

test('plans film night, on these screens when none were chosen yet', async () => {
    night.settings = { screens: [] };
    await mockApp.planEvening({ ...plan, screens: ['hall'] });
    expect(night.change).toHaveBeenCalledWith({ screens: ['hall'] });
    expect(night.start).toHaveBeenCalledWith(plan);
});

test('leaves the screens that somebody chose', async () => {
    night.settings = { screens: ['stairs'] };
    await mockApp.planEvening({ ...plan, screens: ['hall'] });
    expect(night.change).not.toHaveBeenCalled();
    expect(night.start).toHaveBeenCalledWith(plan);
});

test('says so when film night is not there', async () => {
    mockNight = null;
    await expect(mockApp.planEvening(plan)).rejects.toThrow('not ready');
    expect(mockApp.evening()).toBeNull();
});

test('reads one device of Home Assistant, and nothing with a strange name', async () => {
    await expect(mockApp.homeAssistantState('binary_sensor.hall')).resolves.toBe('on');
    expect(mockAsk).toHaveBeenCalledWith(home, '/api/states/binary_sensor.hall', {
        timeoutMs: 3000,
    });
    for (const id of ['', '../config', 'light.a/../b', 'light.a?x=1'])
        await expect(mockApp.homeAssistantState(id)).rejects.toThrow('not a device');
    expect(mockAsk).toHaveBeenCalledTimes(1);
});

test('wakes the layer on the screens that are connected', () => {
    mockApp.poke(['hall', 'stairs']);
    expect(mockSent.mock.calls).toEqual([['hall', { kind: 'front-row' }]]);
});

test('turns the screens on that are connected', () => {
    mockApp.wake(['hall', 'stairs']);
    expect(mockSent.mock.calls).toEqual([['hall', { type: 'power.on', payload: {} }]]);
});
