const { youtubeId } = require('../../utils/youtube');

test.each([
    'madeUpFilm1',
    'https://www.youtube.com/watch?v=madeUpFilm1',
    'http://youtube.com/watch?feature=share&v=madeUpFilm1&t=3',
    'https://youtu.be/madeUpFilm1?si=a',
    'https://www.youtube-nocookie.com/embed/madeUpFilm1',
])('knows the video of %s', address => {
    expect(youtubeId(address)).toBe('madeUpFilm1');
});

test.each([
    '',
    null,
    undefined,
    'too-short',
    'https://videos.example/watch?v=madeUpFilm1',
    'https://youtube.com.evil.example/watch?v=madeUpFilm1',
    'https://www.youtube.com/watch?v=madeUpFilm1tooLong',
])('is no video on YouTube: %s', address => {
    expect(youtubeId(address)).toBeUndefined();
});
