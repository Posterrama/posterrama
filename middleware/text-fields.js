/**
 * Connection fields in the admin API that must be plain text
 */
const FIELDS = ['hostname', 'host', 'url', 'username', 'password', 'token', 'apiKey', 'time'];

/**
 * Refuse objects and arrays in text fields, so the handlers can trim and compare them safely.
 * Numbers become text: a host such as 5 is wrong, but not a reason for an internal error.
 * @returns {import('express').RequestHandler}
 */
function textFields() {
    return (req, res, next) => {
        const body = req.body;
        if (!body || typeof body !== 'object') return next();
        for (const field of FIELDS) {
            const value = body[field];
            if (value === undefined || value === null || typeof value === 'string') continue;
            if (typeof value !== 'number') {
                return res.status(400).json({ error: `"${field}" must be text` });
            }
            body[field] = String(value);
        }
        next();
    };
}

module.exports = textFields;
