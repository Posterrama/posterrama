/** What Front Row may use of Posterrama: film night, and nothing when that is not there */

const night = {
    settings: { screens: [] },
    status: () => ({ settings: night.settings }),
    change: jest.fn(async () => {}),
    start: jest.fn(async () => {}),
    current: () => null,
};
let mockNight = null;
let mockApp = null;
jest.mock('../../lib/film-night-runner', () => ({ filmNight: () => mockNight }));
jest.mock('../../lib/front-row/index', () => ({
    createFrontRow: options => {
        mockApp = options.app;
        return {};
    },
}));

const plan = {
    time: '20:30',
    zone: 'Europe/Amsterdam',
    film: { key: 'k1', title: 'Moth', year: 2030 },
};

beforeEach(() => {
    jest.clearAllMocks();
    mockNight = night;
    require('../../lib/front-row/start')({ config: {}, getTitles: () => [], onRefresh: () => {} });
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
