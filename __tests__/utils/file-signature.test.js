const { detectExtension } = require('../../utils/file-signature');

const bytes = text => Buffer.from(text.padEnd(64, '\0'), 'latin1');

describe('detectExtension', () => {
    test.each([
        ['jpg', '\xff\xd8\xff\xe0'],
        ['png', '\x89PNG\r\n\x1a\n'],
        ['gif', 'GIF89a'],
        ['webp', 'RIFF\x10\0\0\0WEBPVP8 '],
        ['avi', 'RIFF\x10\0\0\0AVI LIST'],
        ['avif', '\0\0\0\x1cftypavif'],
        ['mp4', '\0\0\0\x20ftypisom'],
        ['mp4', '\0\0\0\x20ftypM4V '],
        ['mov', '\0\0\0\x14ftypqt  '],
        ['webm', '\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\x82\x84webm'],
        ['mkv', '\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\x82\x88matroska'],
        ['zip', 'PK\x03\x04'],
        ['bmp', 'BM\x36\0\x0c\0\0\0\0\0'],
    ])('recognises %s', (extension, start) => {
        expect(detectExtension(bytes(start))).toBe(extension);
    });

    test.each([
        ['HTML', '<!doctype html><script>'],
        ['SVG with a byte order mark', '\xef\xbb\xbf<svg onload="x">'],
        ['PDF', '%PDF-1.7'],
        ['Windows program', 'MZ\x90'],
        ['script', '#!/bin/sh'],
        ['HEIC photo', '\0\0\0\x18ftypheic'],
    ])('marks %s as something else', (_name, start) => {
        expect(detectExtension(bytes(start))).toBe('other');
    });

    test('gives no answer for unknown or very short content', () => {
        expect(detectExtension(Buffer.from('some words'))).toBeNull();
        expect(detectExtension(Buffer.from([0xff]))).toBeNull();
    });
});
