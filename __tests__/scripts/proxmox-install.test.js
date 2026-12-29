/**
 * Runs proxmox-install.sh with stand-ins for the Proxmox commands, which write down what they were
 * asked. Nothing is created and nothing is downloaded.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const script = path.resolve(__dirname, '..', '..', 'proxmox-install.sh');
const STORAGES = {
    // The columns of `pvesm status`: name, type, status, total, used, available (in KiB), %
    vztmpl: ['local dir active 98559220 20 73400320 20.00%', 'attic nfs inactive 0 0 0 0.00%'],
    rootdir: ['local-lvm lvmthin active 209715200 0 157286400 0.00%'],
};
let dir;
let bin;
let home;

const stub = (name, body) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
const calls = () => {
    const file = path.join(dir, 'calls');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
};

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-proxmox-'));
    bin = path.join(dir, 'bin');
    home = path.join(dir, 'home');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
    stub('pvesh', 'echo 123');
    stub(
        'pveam',
        'echo NAME SIZE; echo local:vztmpl/debian-13-standard_13.1-1_amd64.tar.zst 120MB'
    );
    stub(
        'pct',
        `echo "pct $*" >> "${dir}/calls"
        case "$*" in
            *authorized_keys*) cat > "${dir}/keys" ;;
            *hostname*) echo 192.168.1.50 ;;
        esac`
    );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** What a person types after the password, the name and the sizes, which keep their defaults */
function install(answers, storages = STORAGES) {
    const all = Object.values(storages).flat();
    const list = rows => ['Name Type Status Total Used Available %', ...rows].join('\n');
    stub(
        'pvesm',
        `case "$*" in
            "status --content vztmpl") echo "${list(storages.vztmpl)}" ;;
            "status --content rootdir") echo "${list(storages.rootdir)}" ;;
            *) echo "${list(all)}" ;;
        esac`
    );
    const typed = ['secret', 'secret', '', '', '', '', '', ...answers, ''].join('\n');
    const result = spawnSync('bash', [script], {
        encoding: 'utf8',
        input: typed,
        timeout: 20000,
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home },
    });
    return { status: result.status, output: result.stdout + result.stderr };
}
const created = () => calls().match(/^pct create .*/m)?.[0];

describe('proxmox-install.sh', () => {
    test('uses dhcp by default and starts the container with the host', () => {
        const { status, output } = install(['', '1', '1']);
        expect(output).toContain('http://192.168.1.50:4000');
        expect(status).toBe(0);
        expect(created()).toContain('--net0 name=eth0,bridge=vmbr0,ip=dhcp --rootfs local-lvm:10');
        expect(created()).toContain('--onboot 1');
    });

    test('gives a fixed address its gateway', () => {
        expect(install(['192.168.1.50/24', '192.168.1.1', '1', '1']).status).toBe(0);
        expect(created()).toContain('ip=192.168.1.50/24,gw=192.168.1.1 ');
    });

    test('asks again for an address or gateway that cannot be right', () => {
        const wrong = ['192.168.1.50', '192.168.1.500/24', '192.168.1.50/40', 'home/24'];
        const { status, output } = install([
            ...wrong,
            '192.168.1.8/24',
            '',
            '192.168.1',
            '192.168.1.1',
            '1',
            '1',
        ]);
        expect(output.match(/enter dhcp, or an address/g)).toHaveLength(wrong.length);
        expect(output.match(/enter an address like/g)).toHaveLength(2);
        expect(status).toBe(0);
        expect(created()).toContain('ip=192.168.1.8/24,gw=192.168.1.1 ');
    });

    test('lists only storages that can be used, with their free space in GB', () => {
        // 2 is no choice: the only other storage for templates is not active
        const { output } = install(['', '2', '1', '1']);
        const [templates, disks] = output.split('Storages for the ').slice(1);
        expect(templates).toContain('1.) local (dir) Free: 70 GB');
        expect(templates).toContain('Invalid selection');
        expect(templates).not.toMatch(/attic|local-lvm/);
        expect(disks).toContain('1.) local-lvm (lvmthin) Free: 150 GB');
        expect(disks).not.toContain('local (dir)');
    });

    test('says what to do when no storage can hold a template', () => {
        const { status, output } = install([''], { ...STORAGES, vztmpl: [] });
        expect(output).toMatch(/No active storage can hold the container template/);
        expect(status).toBe(1);
        expect(calls()).toBe('');
    });

    test('copies the SSH keys of the host, and promises nothing without one', () => {
        expect(install(['', '1', '1']).output).toMatch(/This host has no SSH key/);
        expect(calls()).not.toContain('authorized_keys');

        // A file can lack its last line end; the next key must not end up on the same line
        fs.writeFileSync(path.join(home, '.ssh/id_ed25519.pub'), 'ssh-ed25519 AAAA made-up');
        fs.writeFileSync(path.join(home, '.ssh/id_rsa.pub'), 'ssh-rsa BBBB made-up\n');
        expect(install(['', '1', '1']).output).toMatch(/root access to the container over SSH/);
        expect(fs.readFileSync(path.join(dir, 'keys'), 'utf8')).toBe(
            'ssh-ed25519 AAAA made-up\nssh-rsa BBBB made-up\n'
        );
    });

    test('stops when there is nobody to answer', () => {
        expect(install(['192.168.1.50/24']).status).toBe(1);
        expect(calls()).toBe('');
    });
});
