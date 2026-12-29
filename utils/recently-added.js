/**
 * "Only what was added in the last ... days", for the choices of making posterpacks
 * @param {{recentOnly?: boolean, recentDays?: number|string}} [filters]
 * @returns {null|((added: any) => boolean)} Whether something added at this moment (milliseconds or a
 *   date as text) is new enough, or null when everything is. Without a date it is not, as in the
 *   library itself.
 */
function recentTester(filters) {
    const days = Number(filters?.recentDays);
    if (!filters?.recentOnly || !(days > 0)) return null;
    const since = Date.now() - days * 24 * 60 * 60 * 1000;
    return added => !!added && new Date(added).getTime() >= since;
}

module.exports = { recentTester };
