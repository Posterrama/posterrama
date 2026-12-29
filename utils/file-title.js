/**
 * The title in the name of a file: "Paper Comet (2021)" is Paper Comet. The number that keeps two
 * files with the same name apart, as in "Paper Comet (2021) (2)", does not belong to it either.
 * @param {string} name - Without extension
 * @returns {string}
 */
const titleFromName = name => name.replace(/\s*\(\d{4}\)(\s*\(\d{1,3}\))?\s*$/, '').trim() || name;

module.exports = { titleFromName };
