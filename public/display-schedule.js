/**
 * On and off times of a display (config key displaySchedule), and turning it on and off by hand.
 *
 * Loaded before anything is drawn, so that a screen that reloads in the off hours is dark at once.
 * The display decides by its own clock and remembers the times, so it goes on without the server.
 *
 * {
 *   enabled: true,
 *   on: '08:00',
 *   off: '23:00',                      // earlier than on: the next day. The same: on day and night
 *   days: {                            // days that differ, named after the day they start on
 *     sat: { on: '10:00', off: '01:00' },
 *     sun: { allDayOff: true },
 *   },
 * }
 */
(function () {
    const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const DAY_MS = 24 * 60 * 60 * 1000;
    const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

    // ----- Time calculation: no page needed -----

    const clocks = new Map();
    // Reads the clock on the wall in a time zone. Unknown zones and 'auto' are the zone of this device.
    function clockOf(zone) {
        if (!clocks.has(zone)) {
            const options = {
                hourCycle: 'h23',
                year: 'numeric',
                month: 'numeric',
                day: 'numeric',
                hour: 'numeric',
                minute: 'numeric',
                second: 'numeric',
            };
            let format;
            try {
                format = new Intl.DateTimeFormat('en-US', {
                    ...options,
                    timeZone: zone && zone !== 'auto' ? zone : undefined,
                });
            } catch (_) {
                format = new Intl.DateTimeFormat('en-US', options);
            }
            clocks.set(zone, format);
        }
        return clocks.get(zone);
    }

    // What the wall clock shows, written as if it were UTC, to calculate with
    function wallTime(ms, zone) {
        const part = {};
        for (const { type, value } of clockOf(zone).formatToParts(ms)) part[type] = Number(value);
        return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
    }

    // The moment at which the wall clock shows this. A time that is skipped when summer time starts
    // moves along with the clock; of a time that comes twice when it ends, this is the first.
    function momentOf(wall, zone) {
        const offsetAt = ms => wallTime(ms, zone) - ms;
        const before = offsetAt(wall - DAY_MS);
        const after = offsetAt(wall + DAY_MS);
        const fits = [wall - before, wall - after].filter(ms => wallTime(ms, zone) === wall);
        return fits.length ? Math.min(...fits) : wall - before;
    }

    const minutes = (time, otherwise) => {
        const [, h, m] = TIME.exec(time) || TIME.exec(otherwise);
        return h * 60 + Number(m);
    };

    /**
     * Whether the screen is on at a moment, and when that changes next.
     * @param {object} schedule - displaySchedule from the config
     * @param {string} zone - Time zone, or 'auto' for the one of this device
     * @param {number} now - Moment in milliseconds
     * @returns {{on: boolean, next: number|null}} next is null when it never changes
     */
    function scheduleAt(schedule, zone, now) {
        if (!schedule || !schedule.enabled) return { on: true, next: null };

        const wall = new Date(wallTime(now, zone));
        const midnight = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
        // From yesterday, whose evening can end today, to the same day next week and its evening
        const periods = [];
        for (let i = -1; i <= 9; i++) {
            const day = midnight + i * DAY_MS;
            const own = (schedule.days || {})[DAYS[new Date(day).getUTCDay()]] || {};
            if (own.allDayOff) continue;
            const on = minutes(own.on || schedule.on, '08:00');
            let off = minutes(own.off || schedule.off, '23:00');
            if (off <= on) off += 24 * 60;
            const start = momentOf(day + on * 60000, zone);
            const end = momentOf(day + off * 60000, zone);
            const last = periods[periods.length - 1];
            if (last && start <= last.end) last.end = Math.max(last.end, end);
            else periods.push({ start, end });
        }

        const period = periods.find(({ end }) => end > now);
        if (!period) return { on: false, next: null };
        if (period.start > now) return { on: false, next: period.start };
        // Longer than a week without a pause: always on
        return { on: true, next: period.end > now + 8 * DAY_MS ? null : period.end };
    }

    /** When a screen that is off now goes on by itself, or null when it does not. */
    function nextOn(schedule, zone, now) {
        const plan = scheduleAt(schedule, zone, now);
        if (!plan.on || plan.next === null) return plan.next;
        return scheduleAt(schedule, zone, plan.next).next;
    }

    /** A moment as the clock of the screen shows it: '2026-12-29T08:00' */
    const clockText = (ms, zone) => new Date(wallTime(ms, zone)).toISOString().slice(0, 16);

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { scheduleAt, nextOn, clockText, wallTime, momentOf };
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // ----- This display -----

    const RULE_KEY = 'posterrama.displaySchedule';
    const MANUAL_KEY = 'posterrama.power';
    const OVERLAY_ID = 'posterrama-power-off-overlay';

    // The preview in the admin shows how a screen looks, also at night
    const preview =
        new URLSearchParams(window.location.search).get('preview') === '1' ||
        (window.self !== window.top && !window.PosterramaTurn?.inside) ||
        window.IS_PREVIEW === true;

    function load(key) {
        try {
            return JSON.parse(localStorage.getItem(key));
        } catch (_) {
            return null;
        }
    }
    function save(key, value) {
        try {
            if (value) localStorage.setItem(key, JSON.stringify(value));
            else localStorage.removeItem(key);
        } catch (_) {
            /* works until the next reload */
        }
    }

    let rule = (!preview && load(RULE_KEY)) || null; // { schedule, zone }, or null without a schedule
    let manual = (rule && load(MANUAL_KEY)) || null; // { on, until }: turned on or off by hand
    let plan = null; // The answer of scheduleAt, and since when it holds
    let dark = null;
    let waiting = [];
    let silenced = [];

    function planNow() {
        const now = Date.now();
        // Also when the clock of the device was set to another time
        if (!plan || now < plan.since || (plan.next !== null && now >= plan.next)) {
            plan = { since: now, ...scheduleAt(rule && rule.schedule, rule && rule.zone, now) };
        }
        return plan;
    }

    // By hand holds until the next time in the schedule. Without a schedule until the page reloads.
    function setManual(on) {
        const { on: planned, next } = planNow();
        manual = on === planned ? null : { on, until: next };
        save(MANUAL_KEY, manual && next !== null ? manual : null);
    }

    const style = document.createElement('style');
    style.textContent = `
html.is-dark,html.is-dark body{background:#000!important;cursor:none}
html.is-dark body,html.is-dark body *,html.is-dark body::before,html.is-dark body::after{visibility:hidden!important;animation-play-state:paused!important}
html.is-dark #pr-welcome-overlay,html.is-dark #pr-welcome-overlay *,html.is-dark #${OVERLAY_ID},html.is-dark #${OVERLAY_ID} *{visibility:visible!important}
#${OVERLAY_ID}{position:fixed;inset:0;z-index:999999;display:flex;align-items:center;justify-content:center;background:#000;color:rgba(255,255,255,.3);font:24px system-ui,-apple-system,sans-serif}`;
    (document.head || document.documentElement).appendChild(style);

    // Says so on a screen that was turned off by hand. In the off hours it is only black.
    function showOverlay(show) {
        const overlay = document.getElementById(OVERLAY_ID);
        if (!show && overlay) overlay.remove();
        if (!show || overlay || !document.body) return;
        const el = document.createElement('div');
        el.id = OVERLAY_ID;
        el.innerHTML = '<div>Display Off</div>';
        document.body.appendChild(el);
    }

    function silence() {
        for (const el of document.querySelectorAll('video, audio')) {
            if (el.paused) continue;
            el.pause();
            silenced.push(el);
        }
    }

    function apply() {
        const { on: planned } = planNow();
        if (manual && manual.until !== null && Date.now() >= manual.until) {
            manual = null;
            save(MANUAL_KEY, null);
        }
        const on = manual ? manual.on : planned;
        showOverlay(!on && !!manual);
        if (!on) silence();
        if (dark === !on) return;

        const first = dark === null;
        dark = !on;
        // Rotations, downloads and heartbeats look at this
        window.__posterramaPoweredOff = dark;
        document.documentElement.classList.toggle('is-dark', dark);
        if (on) {
            for (const el of silenced) if (el.isConnected) el.play()?.catch?.(() => {});
            silenced = [];
            for (const go of waiting) go();
            waiting = [];
        }
        if (!first) window.dispatchEvent(new CustomEvent('posterrama:power', { detail: { on } }));
    }

    /** Take over the times from the config */
    function update(cfg) {
        if (preview || !cfg || cfg.displaySchedule === undefined) return;
        const schedule = cfg.displaySchedule;
        const next = schedule?.enabled ? { schedule, zone: cfg.clockTimezone || 'auto' } : null;
        if (JSON.stringify(next) === JSON.stringify(rule)) return;
        rule = next;
        plan = null;
        save(RULE_KEY, rule);
        if (manual) setManual(manual.on);
        apply();
    }

    window.PosterramaPower = {
        update,
        set(on) {
            setManual(on);
            apply();
        },
        toggle() {
            this.set(dark);
        },
        /** Resolves when the screen is on. Takes over the config first. */
        whenOn(cfg = window.appConfig) {
            update(cfg);
            return dark ? new Promise(resolve => waiting.push(resolve)) : Promise.resolve();
        },
        /** For the heartbeat: when a dark screen goes on by itself, by its own clock. Or null. */
        offUntil() {
            const at = dark && rule ? nextOn(rule.schedule, rule.zone, Date.now()) : null;
            return at ? clockText(at, rule.zone) : null;
        },
    };

    apply();
    setInterval(apply, 1000);
    document.addEventListener('DOMContentLoaded', apply);
    window.addEventListener('settingsUpdated', () => {
        // Dark in the middle of choosing the times would be the end of choosing
        if (!window.PosterramaCore?.screenMenu?.isOpen?.()) update(window.appConfig);
    });
    window.addEventListener('posterrama:menu-closed', () => update(window.appConfig));
})();
