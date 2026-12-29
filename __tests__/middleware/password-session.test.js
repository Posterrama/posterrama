const { createSessionUser, dropOutdatedLogin } = require('../../middleware/password-session');

describe('login sessions and the admin password', () => {
    const original = process.env.ADMIN_PASSWORD_HASH;
    afterEach(() => {
        if (original === undefined) delete process.env.ADMIN_PASSWORD_HASH;
        else process.env.ADMIN_PASSWORD_HASH = original;
    });

    const userAfterRequest = session => {
        const next = jest.fn();
        dropOutdatedLogin({ session }, {}, next);
        expect(next).toHaveBeenCalledWith();
        return session?.user;
    };

    test('a login stays valid while the password is the same', () => {
        process.env.ADMIN_PASSWORD_HASH = 'hash-1';
        const session = { user: createSessionUser('admin') };
        expect(userAfterRequest(session)).toMatchObject({ username: 'admin' });
    });

    test('changing the password ends every earlier login', () => {
        process.env.ADMIN_PASSWORD_HASH = 'hash-1';
        const session = { user: createSessionUser('admin') };
        process.env.ADMIN_PASSWORD_HASH = 'hash-2';
        expect(userAfterRequest(session)).toBeUndefined();
    });

    test('logins from versions without this check have to log in again', () => {
        expect(userAfterRequest({ user: { username: 'admin' } })).toBeUndefined();
    });

    test('changing the password also ends a login that still waits for its 2FA code', () => {
        process.env.ADMIN_PASSWORD_HASH = 'hash-1';
        const session = { tfa_required: true, tfa_user: createSessionUser('admin') };
        userAfterRequest(session);
        expect(session.tfa_required).toBe(true);
        process.env.ADMIN_PASSWORD_HASH = 'hash-2';
        userAfterRequest(session);
        expect(session).toEqual({});
    });

    test('requests without a login or a session pass', () => {
        expect(userAfterRequest({})).toBeUndefined();
        expect(userAfterRequest(undefined)).toBeUndefined();
    });

    test('the session holds nothing of the hash', () => {
        process.env.ADMIN_PASSWORD_HASH = 'secret-hash';
        expect(JSON.stringify(createSessionUser('admin'))).not.toContain('secret-hash');
    });
});
