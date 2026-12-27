const loggableUrl = require('../../middleware/loggableUrl');

test('hides the values of credentials and nothing else', () => {
    expect(loggableUrl('/get-media?count=5&apiKey=abc&x_token=d=e&q=a?b')).toBe(
        '/get-media?count=5&apiKey=[hidden]&x_token=[hidden]&q=a?b'
    );
    expect(loggableUrl('/api/token')).toBe('/api/token');
    expect(loggableUrl('/x?token')).toBe('/x?token');
    expect(loggableUrl(undefined)).toBe('');
});

test('a hostile URL does not keep the server busy', () => {
    const started = Date.now();
    loggableUrl('/' + '?token'.repeat(2600));
    expect(Date.now() - started).toBeLessThan(200);
});
