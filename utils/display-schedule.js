/**
 * Finish a deep merge of settings: the days with other times (displaySchedule.days) of the source
 * replace those of the target as a whole. Merged one by one, a day could never be removed, or be
 * off all day and have times as well.
 * @param {object} target - Result of deepMerge(…, source)
 * @param {object|null|undefined} source
 * @returns {object} target
 */
function replaceDays(target, source) {
    const days = source?.displaySchedule?.days;
    if (days && typeof days === 'object') target.displaySchedule.days = { ...days };
    return target;
}

module.exports = { replaceDays };
