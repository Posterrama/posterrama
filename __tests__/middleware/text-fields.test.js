const express = require('express');
const request = require('supertest');
const textFields = require('../../middleware/text-fields');

const app = express();
app.use(express.json());
app.post('/', textFields(), (req, res) => res.json(req.body));

test.each([[{ token: { a: 1 } }], [{ hostname: ['a'] }], [{ apiKey: true }]])(
    'refuses %j',
    async body => {
        const res = await request(app).post('/').send(body);
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/must be text/);
    }
);

test('leaves valid input alone and turns numbers into text', async () => {
    const res = await request(app).post('/').send({ hostname: 5, token: null, port: 32400 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hostname: '5', token: null, port: 32400 });
});
