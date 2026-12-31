/**
 * Install Script Integration Tests
 * Tests the install.sh script functionality in isolated environments
 */

const { execSync, spawnSync } = require('child_process');
const fs = require('fs').promises;
const path = require('path');
const os = require('os');

describe('Install Script Integration Tests', () => {
    let testDir;
    const installScriptPath = path.join(__dirname, '../../install.sh');

    beforeAll(async () => {
        // Verify install.sh exists
        try {
            await fs.access(installScriptPath);
        } catch (err) {
            throw new Error(`install.sh not found at ${installScriptPath}`, { cause: err });
        }
    });

    beforeEach(async () => {
        // Create temporary test directory
        testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-install-test-'));
    });

    afterEach(async () => {
        // Cleanup test directory
        try {
            await fs.rm(testDir, { recursive: true, force: true });
        } catch (err) {
            console.warn(`Failed to cleanup test directory: ${err.message}`);
        }
    });

    describe('Script Validation', () => {
        test('install.sh has correct shebang', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content.startsWith('#!/bin/bash')).toBe(true);
        });

        test('install.sh is executable', async () => {
            const stats = await fs.stat(installScriptPath);
            // Check if owner has execute permission (mode & 0o100)
            expect(stats.mode & 0o100).not.toBe(0);
        });

        test('install.sh passes shellcheck validation', () => {
            const result = spawnSync('shellcheck', [installScriptPath], { encoding: 'utf8' });
            // GitHub has it; on another machine it may be missing
            if (result.error?.code === 'ENOENT' && !process.env.CI) return;
            expect(result.stdout).toBe('');
            expect(result.status).toBe(0);
        });

        test('install.sh has proper error handling (set -e)', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/set -e/);
        });
    });

    describe('Function Extraction Tests', () => {
        test('detect_os function exists and is callable', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/detect_os\(\)/);
            expect(content).toMatch(/print_status.*Detected OS/);
        });

        test('check_root function handles sudo correctly', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/check_root\(\)/);
            expect(content).toMatch(/EUID.*eq 0/);
            expect(content).toMatch(/sudo/i);
        });

        test('install_nodejs function checks version compatibility', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/install_nodejs\(\)/);
            expect(content).toMatch(/if node_is_supported node/);
        });

        test('install_pm2 function exists', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/install_pm2\(\)/);
        });

        test('detect_existing_installation function checks for existing install', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/detect_existing_installation\(\)/);
        });
    });

    describe('Node.js version', () => {
        /** Run install_nodejs with stubs: no network, no package manager, no root */
        const runInstall = async ({
            installed,
            afterInstall = installed,
            failing = false,
            system = 'Debian GNU/Linux',
            next = '',
        }) => {
            let content = await fs.readFile(installScriptPath, 'utf8');
            if (next)
                content = content.replace(/^NEXT_NODE_MAJOR=\d+$/m, `NEXT_NODE_MAJOR=${next}`);
            const functions = content.slice(0, content.indexOf('# Function to install Git'));
            const bin = path.join(testDir, 'bin');
            await fs.mkdir(bin, { recursive: true });
            const stub = (name, body) =>
                fs.writeFile(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
            await stub(
                'apt-get',
                `echo "apt-get $*" >> "${testDir}/calls"; ${failing ? 'exit 100' : `echo ${afterInstall} > "${testDir}/node"`}`
            );
            await stub('curl', `echo "curl $*" >> "${testDir}/calls"; echo true`);
            await stub('npm', 'echo 11.0.0');
            if (installed) await fs.writeFile(path.join(testDir, 'node'), installed);
            await stub('node', `[ -f "${testDir}/node" ] && echo "v$(cat "${testDir}/node")"`);
            const script = path.join(testDir, 'run.sh');
            await fs.writeFile(
                script,
                `${functions}
                set -e
                refresh_local_node() { :; }
                export() { :; }
                PATH="${bin}:/usr/bin:/bin"
                OS="${system}"; SUDO=""
                install_nodejs
                echo "UPGRADED=$NODE_UPGRADED"`
            );
            let output;
            let failed = false;
            try {
                output = execSync(`bash "${script}" 2>&1`, { encoding: 'utf8' });
            } catch (error) {
                failed = true;
                output = error.stdout;
            }
            const calls = await fs.readFile(path.join(testDir, 'calls'), 'utf8').catch(() => '');
            return { output, failed, calls };
        };

        test('scripts have valid syntax', () => {
            const proxmox = path.join(__dirname, '../../proxmox-install.sh');
            expect(() => execSync(`bash -n "${installScriptPath}"`)).not.toThrow();
            expect(() => execSync(`bash -n "${proxmox}"`)).not.toThrow();
        });

        test('upgrades a version that is too old, with a clear message', async () => {
            const result = await runInstall({ installed: '20.11.1', afterInstall: '24.12.0' });
            expect(result.failed).toBe(false);
            expect(result.output).toMatch(
                /20\.11\.1 is too old: Posterrama needs version 24\.11 or newer/
            );
            expect(result.calls).toMatch(/nodesource/);
            expect(result.calls).toMatch(/apt-get install -y nodejs/);
            expect(result.output).toMatch(/UPGRADED=true/);
        });

        test('upgrades a version that works now, but not for the next versions', async () => {
            const result = await runInstall({
                installed: '24.12.0',
                afterInstall: '26.3.0',
                next: '26',
            });
            expect(result.output).toMatch(
                /24\.12\.0 still works, but the next versions of Posterrama need version 26/
            );
            expect(result.output).toMatch(/UPGRADED=true/);
        });

        test.each([
            ['the packages give the same one', { afterInstall: '24.12.0' }],
            ['the packages cannot be installed', { failing: true }],
            ['there are no packages for this system', { system: 'Arch Linux' }],
        ])('goes on with a version that still works when %s', async (_name, more) => {
            const result = await runInstall({ installed: '24.12.0', next: '26', ...more });
            expect(result.failed).toBe(false);
            expect(result.output).toMatch(/still v24\.12\.0/);
            expect(result.output).toMatch(/UPGRADED=false/);
        });

        test('stops when a version that is too old cannot be upgraded', async () => {
            const result = await runInstall({ installed: '20.11.1', failing: true });
            expect(result.failed).toBe(true);
            expect(result.output).toMatch(/could not be installed\. Nothing was changed/);
        });

        test('asks for the same version as the admin', async () => {
            const { NEXT_MAJOR } = require('../../lib/check-node-version');
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toContain(`\nNEXT_NODE_MAJOR=${NEXT_MAJOR}\n`);
        });

        test.each(['24.11.0', '25.1.0'])('keeps an existing version %s', async installed => {
            const result = await runInstall({ installed, afterInstall: '24.12.0' });
            expect(result.calls).toBe('');
            expect(result.output).toMatch(/UPGRADED=false/);
        });

        // engines.node in package.json asks for more than just the major version
        test('upgrades an early version of the right major', async () => {
            const { engines } = require('../../package.json');
            expect(engines.node).toBe('>=24.11.0');
            const result = await runInstall({ installed: '24.10.0', afterInstall: '24.12.0' });
            expect(result.output).toMatch(/UPGRADED=true/);
        });

        test('stops when the installed version is still too old', async () => {
            const result = await runInstall({ installed: '18.19.0', afterInstall: '18.19.0' });
            expect(result.failed).toBe(true);
            expect(result.output).toMatch(/still v18\.19\.0/);
        });

        test('checks Node.js before an existing installation is updated', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            const main = content.slice(content.indexOf('main() {'));
            expect(main.indexOf('install_nodejs')).toBeLessThan(main.indexOf('update_posterrama'));
        });
    });

    describe('PM2 that the PATH of the user does not have', () => {
        /** Run setup_service with stubs, and a temporary folder in place of /usr/local/bin */
        const runService = async ({ root, works }) => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            const service = content
                .slice(
                    content.indexOf('# Function to setup PM2 service'),
                    content.indexOf('# Function to display final information')
                )
                .replaceAll('/usr/local/bin', `${testDir}/local`);
            const stub = async (folder, name, body) => {
                await fs.mkdir(path.join(testDir, folder), { recursive: true });
                await fs.writeFile(path.join(testDir, folder, name), `#!/bin/bash\n${body}\n`, {
                    mode: 0o755,
                });
            };
            await stub(
                'local',
                'pm2',
                `if [ "$1" = --version ]; then
                    [ "\${WHO:-root}" = root ] || ${works} || exit 1
                    echo 6.0.13
                    exit
                fi
                echo "\${WHO:-root}: pm2 $*" >> "${testDir}/calls"`
            );
            // The user gets a PATH without PM2
            await stub('user', 'which', 'exit 1');
            await stub('bin', 'which', `echo "${testDir}/local/$1"`);
            await stub(
                'bin',
                'su',
                `export WHO="$2" PATH="${testDir}/user:/usr/bin:/bin"; /bin/bash -c "$4"`
            );
            await stub('bin', 'systemctl', `echo "systemctl $*" >> "${testDir}/calls"`);
            const script = path.join(testDir, 'service.sh');
            await fs.writeFile(
                script,
                `set -e
                for name in status success warning error; do eval "print_$name() { echo \\"\\$1\\"; }"; done
                PATH="${testDir}/bin:${testDir}/local:/usr/bin:/bin"
                POSTERRAMA_USER=posterrama POSTERRAMA_DIR="${testDir}" SUDO="" ROOT_INSTALL=${root}
                ${service}
                setup_service\n`
            );
            const result = spawnSync('bash', [script], { encoding: 'utf8' });
            const calls = await fs.readFile(path.join(testDir, 'calls'), 'utf8').catch(() => '');
            return { status: result.status, output: result.stdout + result.stderr, calls };
        };

        test.each([true, false])('runs as the user by its full path (root: %s)', async root => {
            const { status, output, calls } = await runService({ root, works: true });
            expect(output).toMatch(/PM2 accessible via direct path/);
            expect(calls).toMatch(/^posterrama: pm2 start ecosystem\.config\.js$/m);
            expect(calls).toMatch(/^posterrama: pm2 save$/m);
            expect(calls).toMatch(/^systemctl enable pm2-posterrama$/m);
            expect(calls).not.toMatch(/^root: pm2 start eco/m);
            expect(status).toBe(0);
        });

        test('runs as root when the user cannot start it at all', async () => {
            const { status, calls } = await runService({ root: true, works: false });
            expect(calls).toMatch(/^root: pm2 start ecosystem\.config\.js$/m);
            expect(calls).not.toMatch(/^posterrama:/m);
            expect(status).toBe(0);
        });

        test('no direct test compares a version number', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            const tests = content.split('\n').filter(line => line.includes("'DIRECT_ACCESS_OK'"));
            expect(tests).toHaveLength(6);
            for (const line of tests) expect(line).toContain('--version >/dev/null 2>&1 &&');
        });
    });

    describe('Configuration Management', () => {
        test('script handles config backup properly', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // Should backup config.json before update
            expect(content).toMatch(/config\.json/);
            expect(content).toMatch(/backup/i);
        });

        test('script handles configuration files', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // Creates config.json from config.example.json
            expect(content).toMatch(/config\.example\.json/);
            expect(content).toMatch(/config\.json/);
        });

        test('every template copied by install.sh exists in the repository', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            const templates = [...content.matchAll(/\bcp\s+(\S*\.example\.\S+)/g)].map(m => m[1]);
            expect(templates).toContain('config.example.json');

            // A missing template aborts the whole installation because of `set -e`
            const repoRoot = path.dirname(installScriptPath);
            for (const template of new Set(templates)) {
                await expect(fs.access(path.join(repoRoot, template))).resolves.toBeUndefined();
            }
        });

        test('script creates necessary directories', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/mkdir/);
            expect(content).toMatch(/RUNTIME_DIRS|cache.*image_cache.*logs/);
        });
    });

    describe('OS Detection Simulation', () => {
        test('handles Ubuntu/Debian detection', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/Ubuntu.*Debian/);
            expect(content).toMatch(/apt-get/);
        });

        test('handles CentOS/RHEL detection', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/CentOS|Red Hat|Rocky|AlmaLinux/);
            expect(content).toMatch(/yum|dnf/);
        });

        test('handles Fedora detection', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/Fedora/);
            expect(content).toMatch(/dnf/);
        });
    });

    describe('Dependency Installation', () => {
        test('installs build tools for native modules', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/build-essential|Development Tools/);
            expect(content).toMatch(/gcc|make/);
        });

        test('installs Node.js from NodeSource', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/nodesource\.com/);
        });

        test('installs PM2 globally', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/npm install.*pm2/);
        });

        test('verifies installations with version checks', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/--version/);
        });
    });

    describe('PM2 Service Management', () => {
        test('configures PM2 ecosystem file', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/ecosystem.*config\.js/);
        });

        test('sets up PM2 startup on boot', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/startup systemd -u \$POSTERRAMA_USER/);
            expect(content).toMatch(/pm2 save/);
        });

        test('handles PM2 service user correctly', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // Should detect root vs posterrama user
            expect(content).toMatch(/POSTERRAMA_USER|root/);
        });
    });

    describe('Firewall Configuration', () => {
        test('configures UFW if available', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/ufw/i);
        });

        test('configures firewalld if available', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/firewalld|firewall-cmd/i);
        });

        test('opens port 4000 by default', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/4000/);
        });
    });

    describe('Error Handling', () => {
        test('provides colored output functions', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/print_status/);
            expect(content).toMatch(/print_success/);
            expect(content).toMatch(/print_warning/);
            expect(content).toMatch(/print_error/);
        });

        test('exits on critical errors with set -e', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/set -e/);
        });

        test('provides helpful error messages', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // Should have informative error messages
            const errorCount = (content.match(/print_error/g) || []).length;
            expect(errorCount).toBeGreaterThan(5); // Multiple error scenarios covered
        });
    });

    describe('Update vs Fresh Install Detection', () => {
        test('detects existing installation', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/detect_existing_installation/);
            expect(content).toMatch(/posterrama-app/);
        });

        test('creates config backup during updates', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/backup.*config/i);
            expect(content).toMatch(/timestamp|date/i);
        });
    });

    describe('Security Checks', () => {
        test('does not hardcode credentials', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // Should not contain hardcoded passwords
            expect(content).not.toMatch(/password.*=.*["'][^"']+["']/i);
        });

        test('handles sudo properly without storing passwords', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // Should use sudo -n for passwordless check
            expect(content).toMatch(/sudo -n/);
        });

        test('sets proper file permissions', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/chmod/);
        });

        test('uses secure download methods (https)', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // All curl commands for downloads should use https
            expect(content).toMatch(/curl -fsSL https:\/\//);
            // No insecure http downloads for nodesource
            expect(content).not.toMatch(/nodesource\.com.*http:\/\//);
        });
    });

    describe('Script Output and Logging', () => {
        test('provides clear installation progress', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            const statusCount = (content.match(/print_status/g) || []).length;
            expect(statusCount).toBeGreaterThan(10); // Multiple progress indicators
        });

        test('displays success confirmation at end', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            expect(content).toMatch(/print_success.*installed/i);
        });

        test('shows final instructions to user', async () => {
            const content = await fs.readFile(installScriptPath, 'utf8');
            // Should tell user how to access the app
            expect(content).toMatch(/Web Interface|Admin Panel/);
            expect(content).toMatch(/4000|DEFAULT_PORT/);
        });
    });
});
