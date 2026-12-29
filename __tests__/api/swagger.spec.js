/**
 * Basic swagger spec shape test to ensure critical component schemas are present
 * and internal endpoints (x-internal) are stripped from the exported spec.
 */

// Import swagger module (exports spec and generate())
const swagger = require('../../swagger');

function getSpec() {
    return swagger && swagger.generate ? swagger.generate() : swagger;
}

describe('OpenAPI schema (swagger)', () => {
    let spec;
    beforeAll(() => {
        spec = getSpec();
    });

    test('has components.schemas', () => {
        expect(spec).toBeTruthy();
        expect(spec.components).toBeTruthy();
        expect(spec.components.schemas).toBeTruthy();
    });

    const requiredSchemas = [
        'StandardOkResponse',
        'BackupCreateResponse',
        'BackupCleanupResponse',
        'BackupRestoreResponse',
        'BackupDeleteResponse',
        'BackupSchedule',
        'StandardErrorResponse',
    ];

    test.each(requiredSchemas)('schema %s exists', name => {
        expect(spec.components.schemas[name]).toBeTruthy();
    });

    test('BackupCreateResponse references BackupRecord', () => {
        const s = spec.components.schemas.BackupCreateResponse;
        expect(s.properties.backup).toBeTruthy();
    });

    test('tells what the server really answers', () => {
        const answer = (method, route) => spec.paths[route][method].responses;
        // The schedule itself, not wrapped in anything
        for (const method of ['get', 'post']) {
            const { schema } = answer(method, '/api/admin/config-backups/schedule')['200'].content[
                'application/json'
            ];
            expect(schema.$ref).toMatch(/\/BackupSchedule$/);
        }
        // Only a redirect
        expect(Object.keys(answer('get', '/performance')).sort()).toEqual(['302']);
        // Counts per operation of the source
        const errors = answer('get', '/api/metrics/source-errors/{source}')['200'].content;
        const { properties } = errors['application/json'].schema.additionalProperties;
        expect(Object.keys(properties)).toEqual(['total', 'errors', 'retries']);
        for (const [method, route] of [
            ['get', '/api/local/motion-jobs'],
            ['get', '/api/local/motion-jobs/{jobId}'],
            ['post', '/api/local/motion-jobs/{jobId}/cancel'],
        ]) {
            expect([route, spec.paths[route][method].security?.length]).toEqual([route, 1]);
            expect(answer(method, route)).toHaveProperty('401');
        }
    });

    test('the sample code uses settings that are in the answer', () => {
        const { properties } = require('../../config.schema.json');
        for (const route of ['/api/v1/config', '/get-config']) {
            const samples = spec.paths[route]?.get['x-codeSamples'] || [];
            const used = samples.flatMap(({ source }) =>
                [...source.matchAll(/config(?:\.|\[')(\w+)/g)].map(match => match[1])
            );
            expect(used.filter(name => !(name in properties))).toEqual([]);
            if (route === '/api/v1/config') expect(used).toHaveLength(2);
        }
    });

    test('internal health-debug route is stripped', () => {
        const hasInternal = Object.keys(spec.paths || {}).some(p =>
            p.includes('_internal/health-debug')
        );
        expect(hasInternal).toBe(false);
    });
});
