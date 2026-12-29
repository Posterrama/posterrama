/** What the admin hears about sources that did not answer */
const express = require('express');
const request = require('supertest');

test('names every source that failed since when, without the message', async () => {
    const error = (source, type, more) => ({
        source,
        type,
        message: 'http://10.0.0.1:32400 refused',
        since: 1000,
        ...more,
    });
    const app = express().use(
        require('../../routes/admin-refresh-media')({
            isAuthenticated: (req, res, next) => next(),
            asyncHandler: handler => handler,
            isPlaylistRefreshing: () => false,
            getPlaylistCache: () => ({
                cache: [{}],
                timestamp: 5,
                errors: [
                    error('Home', 'plex'),
                    error('Home', 'plex'),
                    error('Home', 'jellyfin'),
                    error('Netflix', 'streaming', { minor: true }),
                ],
            }),
        })
    );
    const { body, text } = await request(app).get('/api/admin/refresh-media');
    expect(body.failedSources).toEqual(['Home']);
    expect(body.failures).toEqual([
        { source: 'Home', type: 'plex', since: 1000 },
        { source: 'Home', type: 'jellyfin', since: 1000 },
    ]);
    expect(text).not.toContain('10.0.0.1');
});
