const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const createProfilePhotoRouter = require('../../routes/profile-photo');
const { getAvatarPath } = require('../../lib/utils-helpers');

describe('profile photo', () => {
    const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
    const JPG = Buffer.from('ffd8ffe000104a4649460001', 'hex');
    let dir;
    let app;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-avatar-'));
        app = express();
        app.use((req, _res, next) => {
            req.session = { user: { username: '../mark' } };
            next();
        });
        app.use(
            createProfilePhotoRouter({
                adminAuth: (_req, _res, next) => next(),
                getAvatarPath,
                avatarDir: path.join(dir, 'avatars'),
            })
        );
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const upload = (data, contentType) =>
        request(app)
            .post('/api/admin/profile/photo')
            .attach('avatar', data, { filename: 'me', contentType });
    const files = () => fs.readdirSync(path.join(dir, 'avatars'));

    test('a new photo replaces one of another type', async () => {
        expect((await upload(PNG, 'image/png')).status).toBe(200);
        expect(files()).toEqual(['_mark.png']);
        expect((await upload(JPG, 'image/jpeg')).status).toBe(200);
        expect(files()).toEqual(['_mark.jpg']);
        const res = await request(app).get('/api/admin/profile/photo');
        expect(res.headers['content-type']).toBe('image/jpeg');
        await request(app).delete('/api/admin/profile/photo');
        expect(files()).toEqual([]);
    });

    test('a file that is no image is refused and leaves the current photo alone', async () => {
        await upload(PNG, 'image/png');
        const res = await upload(Buffer.from('<script>alert(1)</script>'), 'image/png');
        expect(res.status).toBe(400);
        expect(fs.readFileSync(path.join(dir, 'avatars', '_mark.png'))).toEqual(PNG);
    });
});
