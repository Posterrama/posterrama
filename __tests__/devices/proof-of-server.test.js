/** A TV that lost its server only believes one that can prove that it knows this TV */
const crypto = require('crypto');
const { checkDeviceStatus } = require('../../lib/device-operations');
const { proofFor } = require('../../utils/deviceStore');

const secret = 'a secret of the den';
const secretHash = `sha256:${crypto.createHash('sha256').update(secret).digest('hex')}`;
const den = { id: 'den', secretHash, installId: 'tv-1' };
const store = {
    getById: async id => (id === den.id ? den : null),
    getAll: async () => [den],
    proofFor,
};
const ask = params => checkDeviceStatus(store, /** @type {any} */ (params));

test('the proof is the one that the app expects', async () => {
    // The same numbers as in ProberTest.kt
    const answer = await ask({ deviceId: 'den', question: 'ab'.repeat(32) });
    expect(answer).toMatchObject({ isRegistered: true, valid: false });
    expect(answer.proof).toBe('f7cee2d55bc7a254cb2d61257bf43ba67d8adfd3be69b469a86b55cf9fa02e33');
    expect(JSON.stringify(answer)).not.toContain(secretHash);
});

test('only a real question gets one', async () => {
    for (const question of [undefined, '', 'ab', 'x'.repeat(64), ['ab'.repeat(32)], { a: 1 }])
        expect(await ask({ deviceId: 'den', question })).not.toHaveProperty('proof');
    expect(await ask({ deviceId: 'other', question: 'ab'.repeat(32) })).not.toHaveProperty('proof');
});
