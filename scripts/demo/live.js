/** What moves in the demo: events for the admin, and commands for the made-up screens */
const { state } = require('./state');

const sources = new Set();

/** An EventSource without a server */
class LiveEvents extends EventTarget {
    constructor(address) {
        super();
        this.readyState = 0;
        this.isLog = /logs\/stream/.test(address);
        sources.add(this);
        setTimeout(() => {
            if (this.readyState === 2) return;
            this.readyState = 1;
            this.dispatchEvent(new Event('open'));
        }, 50);
    }
    close() {
        this.readyState = 2;
        sources.delete(this);
    }
}

const send = (source, name, data) =>
    source.dispatchEvent(new window.MessageEvent(name, { data: JSON.stringify(data) }));

/** Tell the admin, as /api/admin/events does */
function tell(name, data) {
    setTimeout(() => {
        for (const source of sources) if (!source.isLog) send(source, name, data);
    });
}

const two = n => String(n).padStart(2, '0');
function line(level, message, about = {}, at = Date.now()) {
    const time = new Date(at);
    const day = [time.getFullYear(), two(time.getMonth() + 1), two(time.getDate())].join('-');
    const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map(two).join(':');
    return { timestamp: `${day} ${clock}`, level, message, ...about };
}

/** Write something in the log, which the page with the log shows at once */
function log(level, message, about) {
    const entry = line(level, message, about);
    state.log = [...state.log, entry].slice(-1000);
    for (const source of sources)
        if (source.isLog) send(source, 'message', { type: 'log', data: entry });
}

const watched = new Map(); // The screens whose own log somebody is looking at
function watch(id, isOn) {
    clearInterval(watched.get(id));
    watched.delete(id);
    if (!isOn) return;
    const say = message =>
        tell('device-log', { deviceId: id, level: 'log', t: Date.now(), message });
    say('The live log of this made-up screen');
    let count = 0;
    watched.set(
        id,
        setInterval(() => say(count++ % 3 ? 'Heartbeat answered' : 'Next poster is ready'), 2500)
    );
}

/** A command for a screen. False when it is not connected. */
function command(id, type, payload = {}) {
    const screen = state.screens.find(one => one.id === id);
    if (!screen || screen.by.isAway || screen.by.isNew) return false;
    const { by } = screen;
    const is = name => type === name;
    if (is('playback.next') || (is('remote.key') && payload.key === 'right')) by.step++;
    if (is('playback.prev') || (is('remote.key') && payload.key === 'left')) by.step--;
    if (is('playback.pause')) by.paused = true;
    if (is('playback.resume')) by.paused = false;
    if (is('playback.toggle')) by.paused = !by.paused;
    if (is('power.off')) by.isDark = true;
    if (is('power.on')) by.isDark = false;
    if (is('power.toggle')) by.isDark = !by.isDark;
    if (is('core.mgmt.enableRemoteLogs')) watch(id, payload.enabled);
    else log('INFO', `[Device] ${screen.name} did ${type}`, { deviceId: id });
    tell('device-updated', { id });
    return true;
}

/** Something happens now and then, so that the log is alive */
function start() {
    const minute = 60 * 1000;
    const lines = [
        ['INFO', '[Server] Posterrama has started'],
        ['INFO', '[Plex] Library read', { titles: 9, took: '412 ms' }],
        ['INFO', '[Jellyfin] Library read', { titles: 4, took: '186 ms' }],
        ['INFO', '[MQTT] Connected to the broker'],
        ['WARN', '[Devices] Study is not connected any more'],
        ['INFO', '[Cache] Copies of posters tidied up', { removed: 0 }],
        ['INFO', '[Radarr] Calendar read', { titles: 2 }],
    ];
    state.log = lines.map(([level, message, about], index) =>
        line(level, message, about, Date.now() - (lines.length - index) * 17 * minute)
    );
    setInterval(() => {
        const on = state.screens.filter(one => !one.by.isAway && !one.by.isNew);
        const { name } = on[Math.floor(Math.random() * on.length)] || {};
        if (name) log('INFO', `[Device] ${name} shows the next poster`);
    }, 9000);
}

module.exports = { LiveEvents, tell, log, command, start };
