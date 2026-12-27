jest.mock('../../utils/logger', () => ({
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
}));
const JobQueue = require('../../utils/job-queue');

describe('JobQueue housekeeping', () => {
    test('finished jobs older than a week are forgotten when a job is added', async () => {
        const queue = new JobQueue({ localDirectory: {} });
        const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
        queue.jobs.set('old', { id: 'old', status: 'completed', completed: old });
        queue.jobs.set('failed', { id: 'failed', status: 'failed', completed: old });
        queue.jobs.set('recent', { id: 'recent', status: 'completed', completed: new Date() });
        queue.jobs.set('running', { id: 'running', status: 'running', completed: null });
        queue.maxConcurrentJobs = 0; // do not start the new job

        const id = await queue.addPosterpackGenerationJob('local', [], {});

        expect([...queue.jobs.keys()].sort()).toEqual([id, 'recent', 'running'].sort());
    });
});
