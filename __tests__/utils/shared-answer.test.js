const { createSharedAnswers } = require('../../utils/shared-answer');

const make = (...answers) => {
    const calls = jest.fn(async () => {
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
    });
    return calls;
};
const good = value => ({ value, keep: true });
const bad = value => ({ value, keep: false });

describe('answers that screens share', () => {
    let now;
    const clock = () => now;
    beforeEach(() => (now = 1000));

    test('one question for everybody at once, and for a while after it', async () => {
        const { get } = createSharedAnswers({ freshMs: 60, clock });
        const ask = make(good('a'), good('b'));
        const all = await Promise.all([get('x', ask), get('x', ask), get('x', ask)]);
        expect(all.map(one => one.value)).toEqual(['a', 'a', 'a']);
        now += 59;
        expect(await get('x', ask)).toEqual({ value: 'a', age: 59 });
        expect(ask).toHaveBeenCalledTimes(1);
        now += 1;
        expect(await get('x', ask)).toEqual({ value: 'b', age: null });
        expect(ask).toHaveBeenLastCalledWith('a');
    });

    test('for longer the last answer is given at once, while a new one is made', async () => {
        const { get } = createSharedAnswers({ freshMs: 60, aheadMs: 100, clock });
        const ask = make(good('a'), good('b'), bad('c'), new Error('down'));
        await get('x', ask);
        now += 61;
        expect(await get('x', ask)).toEqual({ value: 'a', age: 61 });
        await new Promise(setImmediate);
        expect(await get('x', ask)).toEqual({ value: 'b', age: 0 });
        expect(ask).toHaveBeenCalledTimes(2);
        for (let i = 0; i < 2; i++) {
            now += 61 - i;
            expect((await get('x', ask)).value).toBe('b'); // The server is down: what it had
            await new Promise(setImmediate);
        }
        now += 200; // Too long ago
        await expect(get('x', make(new Error('down')))).rejects.toThrow('down');
    });

    test('an answer that is not worth keeping is asked again, and the last good one is known', async () => {
        const { get } = createSharedAnswers({ freshMs: 60, clock });
        const ask = make(bad([]), good([1]), bad([]), good([2]));
        await get('x', ask);
        await get('x', ask);
        now += 61;
        await get('x', ask);
        expect(ask).toHaveBeenLastCalledWith([1]);
        expect((await get('x', ask)).value).toEqual([2]);
    });

    test('a server that does not answer is left alone for a moment', async () => {
        const { get } = createSharedAnswers({ freshMs: 60, retryMs: 10, clock });
        const ask = make(bad([]), good([1]));
        await get('x', ask);
        now += 9;
        expect((await get('x', ask)).value).toEqual([]);
        now += 1;
        expect((await get('x', ask)).value).toEqual([1]);
    });

    test('an error goes to everybody who waits, and is not kept', async () => {
        const { get } = createSharedAnswers({ freshMs: 60, clock });
        const ask = make(new Error('down'), good('a'));
        const both = await Promise.allSettled([get('x', ask), get('x', ask)]);
        expect(both.map(one => one.reason?.message)).toEqual(['down', 'down']);
        expect((await get('x', ask)).value).toBe('a');
    });

    test('no more than a number of questions are kept', async () => {
        const { get } = createSharedAnswers({ freshMs: 60, max: 2, clock });
        const ask = jest.fn(async () => good('a'));
        for (const what of ['x', 'y', 'x', 'z', 'x']) await get(what, ask);
        expect(ask).toHaveBeenCalledTimes(4);
    });
});
