/** The address of a player of a home cinema, however it is typed */
const Ajv = require('ajv');
const schema = require('../../config.schema.json');
const { deviceServers } = require('../../lib/players');
const { resolveServerBase } = require('../../routes/helpers/image-origin');

const server = (hostname, port) =>
    deviceServers({
        players: { devices: [{ id: 'one', type: 'zidoo', enabled: true, hostname, port }] },
    })[0];

test.each([
    ['192.168.1.40', undefined, 'http://192.168.1.40:9529'],
    ['http://192.168.1.40/', undefined, 'http://192.168.1.40:9529'],
    ['192.168.1.40:11080', undefined, 'http://192.168.1.40:11080'],
    ['192.168.1.40:11080', 81, 'http://192.168.1.40:81'],
    ['192.168.1.40:99999', undefined, 'http://192.168.1.40:9529'],
    ['cinema.local', 70000, 'http://cinema.local:9529'],
    ['fd00::40', undefined, 'http://[fd00::40]:9529'],
    ['[fd00::40]', undefined, 'http://[fd00::40]:9529'],
    ['[fd00::40]:11080', undefined, 'http://[fd00::40]:11080'],
])('%s, port %s', (hostname, port, origin) => {
    expect(resolveServerBase(server(hostname, port))?.origin).toBe(origin);
});

test('nothing typed', () => expect(server(' http:// ')).toBeUndefined());

test('a kind of a newer version is left alone, and does not keep the server from starting', () => {
    const validate = new Ajv({ strict: false }).compile(schema.properties.players);
    const devices = [{ id: 'one', type: 'from-later', enabled: true, hostname: '192.168.1.40' }];
    expect(validate({ devices })).toBe(true);
    expect(deviceServers({ players: { devices } })).toEqual([]);
});
