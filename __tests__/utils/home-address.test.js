const { isHomeAddress } = require('../../utils/home-address');

test.each([
    '127.0.0.1',
    '::1',
    '::ffff:192.168.1.20',
    '10.1.2.3',
    '172.17.0.1',
    'fe80::1%en0',
    'fd12::1',
])('%s is at home', ip => expect(isHomeAddress(ip)).toBe(true));

test.each(['8.8.8.8', '172.32.0.1', '::ffff:8.8.8.8', '2001:db8::1', '', undefined, 'home'])(
    '%s is not',
    ip => expect(isHomeAddress(ip)).toBe(false)
);
