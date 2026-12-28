/**
 * Time of a log line: in the zone of the server, like the other logs on it. The offset at the end
 * tells a reader in another zone how long ago it was.
 * @param {Date} [date]
 * @returns {string} Such as "2026-05-01 20:15:00+02:00"
 */
function logTime(date = new Date()) {
    const two = number => String(Math.floor(number)).padStart(2, '0');
    const east = -date.getTimezoneOffset();
    const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-');
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':');
    const offset = `${two(Math.abs(east) / 60)}:${two(Math.abs(east) % 60)}`;
    return `${day} ${time}${east < 0 ? '-' : '+'}${offset}`;
}

module.exports = { logTime };
