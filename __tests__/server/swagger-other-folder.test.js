const { execFileSync } = require('child_process');
const os = require('os');
const path = require('path');

test('the API documentation is complete, also when the data is in a folder of its own', () => {
    const paths = cwd =>
        JSON.parse(
            execFileSync(
                process.execPath,
                [
                    '-e',
                    `const { generate } = require(${JSON.stringify(path.join(__dirname, '../../swagger.js'))});
                     process.stdout.write(JSON.stringify(Object.keys(generate().paths)))`,
                ],
                { cwd, encoding: 'utf8' }
            )
        );
    const here = paths(path.join(__dirname, '../..'));
    expect(here.length).toBeGreaterThan(100);
    expect(paths(os.tmpdir())).toEqual(here);
});
