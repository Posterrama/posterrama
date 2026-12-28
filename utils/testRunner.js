/**
 * True inside Jest, where any token counts as a login. NODE_ENV alone does not say that: a server
 * that is started with NODE_ENV=test is a server like any other.
 */
const inTestRunner = () => process.env.NODE_ENV === 'test' && !!process.env.JEST_WORKER_ID;

module.exports = { inTestRunner };
