// The account of the person who operates Posterrama.
import {
    h,
    fill,
    button,
    toast,
    dialog,
    formDialog,
    confirm,
    field,
    seg,
    copy,
    loading,
    busy,
} from './ui.js';
import { get, post, del, loadSettings, restart } from './api.js';
import { range } from './controls.js';

const PHOTO = '/api/admin/profile/photo';

/** An address for the photo, or nothing when there is none */
export async function photo() {
    try {
        const response = await fetch(PHOTO, { cache: 'no-store' });
        if (response.status !== 200) return null;
        return URL.createObjectURL(await response.blob());
    } catch (_) {
        return null;
    }
}

const password = (name, label, help) =>
    field(
        label,
        h('input', {
            class: 'input',
            type: 'password',
            name,
            required: true,
            minlength: name === 'current' ? undefined : 8,
            autocomplete: name === 'current' ? 'current-password' : 'new-password',
        }),
        help
    );

export async function changePassword() {
    const done = await formDialog({
        title: 'Change password',
        yes: 'Change password',
        content: () => [
            password('current', 'Password you use now'),
            password('next', 'New password', 'At least 8 characters.'),
            password('again', 'New password again'),
            h('p', { class: 'soft' }, 'You log in again with the new password afterwards.'),
        ],
        submit: async form => {
            const { current, next, again } = form.elements;
            if (next.value !== again.value)
                throw new Error('The two new passwords are not the same');
            await post(
                '/api/admin/change-password',
                {
                    currentPassword: current.value,
                    newPassword: next.value,
                    confirmPassword: again.value,
                },
                { keepLogin: true }
            );
        },
    });
    if (done) location.assign('/admin/login');
}

export async function twoStep() {
    const { security } = await loadSettings(true);
    if (security?.is2FAEnabled) {
        const off = await formDialog({
            title: 'Two-step login is on',
            yes: 'Turn it off',
            danger: true,
            content: () => [
                h(
                    'p',
                    {},
                    'You type a code from your phone when you log in. Without it, your password alone is enough to get in.'
                ),
                password('current', 'Your password, to turn it off'),
            ],
            submit: form =>
                post(
                    '/api/admin/2fa/disable',
                    { password: form.elements.current.value },
                    { keepLogin: true }
                ),
        });
        if (off) toast('Two-step login is off');
        await loadSettings(true);
        return;
    }
    const answer = await post('/api/admin/2fa/generate');
    const on = await formDialog({
        title: 'Two-step login',
        yes: 'Turn it on',
        content: () => [
            h(
                'p',
                {},
                'Scan this code with an app such as Google Authenticator, 1Password or Bitwarden. Then type the six digits it shows.'
            ),
            h('img', {
                src: answer.qrCodeDataUrl,
                alt: 'QR code for your authenticator app',
                width: 200,
                height: 200,
                class: 'qr',
            }),
            button('Copy the key instead', { onClick: () => copy(answer.secret, 'Key copied') }),
            field(
                'Code',
                h('input', {
                    class: 'input mono',
                    name: 'token',
                    required: true,
                    autofocus: true,
                    inputmode: 'numeric',
                    autocomplete: 'one-time-code',
                    pattern: '[0-9 ]{6,7}',
                    title: 'Six digits',
                    maxlength: 7,
                })
            ),
        ],
        submit: form =>
            post(
                '/api/admin/2fa/verify',
                { token: form.elements.token.value.replace(/\s/g, '') },
                { keepLogin: true }
            ),
    });
    if (on) toast('Two-step login is on. The next time you log in you also need the code.');
    await loadSettings(true);
}

/** Drag and zoom until the round part is right. Gives a small square picture, or nothing. */
async function cutOut(file) {
    const url = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = url;
        await image.decode().catch(() => {
            throw new Error('This picture cannot be opened');
        });
        const SIZE = 480;
        const canvas = h('canvas', {
            class: 'photo cut',
            width: SIZE,
            height: SIZE,
            tabIndex: 0,
            role: 'img',
            'aria-label': 'The part that is used. Move it with the arrow keys.',
        });
        const pen = canvas.getContext('2d');
        const { naturalWidth: wide, naturalHeight: high } = image;
        const fit = SIZE / Math.min(wide, high);
        let zoom = 1;
        // The middle of the round, in parts of the picture
        let x = 0.5;
        let y = 0.5;
        const paint = () => {
            const w = wide * fit * zoom;
            const t = high * fit * zoom;
            const inside = (at, size) =>
                Math.min(1 - SIZE / 2 / size, Math.max(SIZE / 2 / size, at));
            x = inside(x, w);
            y = inside(y, t);
            // A see-through picture gets a white ground instead of a black one
            pen.fillStyle = '#fff';
            pen.fillRect(0, 0, SIZE, SIZE);
            pen.drawImage(image, SIZE / 2 - x * w, SIZE / 2 - y * t, w, t);
        };
        const move = (dx, dy) => {
            x -= dx / (wide * fit * zoom);
            y -= dy / (high * fit * zoom);
            paint();
        };
        canvas.addEventListener('pointerdown', event => canvas.setPointerCapture(event.pointerId));
        canvas.addEventListener('pointermove', event => {
            if (!canvas.hasPointerCapture(event.pointerId)) return;
            const scale = SIZE / canvas.clientWidth;
            move(event.movementX * scale, event.movementY * scale);
        });
        canvas.addEventListener('keydown', event => {
            const step = {
                ArrowLeft: [-1, 0],
                ArrowRight: [1, 0],
                ArrowUp: [0, -1],
                ArrowDown: [0, 1],
            }[event.key];
            if (!step) return;
            event.preventDefault();
            move(step[0] * 16, step[1] * 16);
        });
        paint();
        const use = await dialog({
            title: 'Which part?',
            body: () => [
                h('p', { class: 'soft' }, 'Drag the picture to move it.'),
                canvas,
                h(
                    'label',
                    { class: 'zoom' },
                    h('span', {}, 'Zoom'),
                    range({
                        min: 1,
                        max: 4,
                        step: 0.05,
                        value: 1,
                        onInput: event => {
                            zoom = Number(event.target.value);
                            paint();
                        },
                    })
                ),
            ],
            foot: close => [
                button('Cancel', { onClick: () => close() }),
                button('Use this', { go: true, onClick: () => close(true) }),
            ],
        });
        if (!use) return null;
        return await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.9));
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function changePhoto() {
    let changed = false;
    await dialog({
        title: 'Photo',
        body: () => {
            const box = h('div', { class: 'form' }, loading());
            const draw = async () => {
                const url = await photo();
                const file = h('input', {
                    type: 'file',
                    accept: 'image/png,image/jpeg,image/webp',
                    hidden: true,
                    onChange: () => file.files[0] && busy(pick, () => send(file.files[0])),
                });
                const pick = button(url ? 'Choose another photo' : 'Choose a photo', {
                    go: true,
                    icon: 'upload',
                    onClick: () => file.click(),
                });
                const here = box.contains(document.activeElement);
                fill(
                    box,
                    url
                        ? h('img', { class: 'photo', src: url, alt: 'Your photo' })
                        : h(
                              'p',
                              { class: 'soft' },
                              'There is no photo yet. You choose which part of it to use.'
                          ),
                    h(
                        'div',
                        { class: 'group' },
                        pick,
                        url &&
                            button('Remove photo', {
                                icon: 'trash',
                                onClick: async () => {
                                    await del(PHOTO);
                                    changed = true;
                                    await draw();
                                },
                            })
                    ),
                    file
                );
                // The dialog was open before there was anything in it to start at
                if (here || !document.activeElement?.matches('.sheet-head *')) pick.focus();
            };
            const send = async chosen => {
                const part = await cutOut(chosen);
                if (!part) return;
                const form = new FormData();
                form.append('avatar', part, 'photo.jpg');
                await post(PHOTO, form);
                changed = true;
                await draw();
            };
            draw();
            return box;
        },
        foot: close => button('Done', { onClick: () => close() }),
    });
    if (changed) location.reload();
}

export const theme = () =>
    dialog({
        title: 'Light or dark',
        body: () => [
            h(
                'p',
                { class: 'soft' },
                'For the pages you operate Posterrama with, in this browser.'
            ),
            seg(
                [
                    ['auto', 'Like this device'],
                    ['dark', 'Dark'],
                    ['light', 'Light'],
                ],
                window.posterramaTheme.get(),
                value => window.posterramaTheme.set(value),
                { 'aria-label': 'Light or dark' }
            ),
        ],
        foot: close => button('Done', { go: true, onClick: () => close() }),
    });

/** A problem report for GitHub: the person sees exactly what goes in, and sends it there */
export async function report(app) {
    const include = { system: true, warnings: false };
    const title = h('input', {
        class: 'input',
        maxlength: 120,
        placeholder: 'The clock is missing on my TV',
    });
    const story = h('textarea', {
        class: 'input',
        rows: 5,
        placeholder: 'What did you do, what happened, and what did you expect?',
    });
    const text = async () => {
        const parts = [`## What happened\n\n${story.value.trim() || '(please describe)'}`];
        if (include.system) {
            const { config } = await loadSettings();
            const sources = (config.mediaServers || [])
                .filter(one => one.enabled)
                .map(one => one.type);
            parts.push(
                `## System\n\n- Posterrama ${app.version}\n- Browser: ${navigator.userAgent}\n- Sources: ${sources.join(', ') || 'none'}`
            );
        }
        if (include.warnings) {
            const { logs = [] } = await get('/api/admin/logs?level=warn&limit=15').catch(
                () => ({})
            );
            const lines = logs.map(line => `${line.timestamp} ${line.level} ${line.message}`);
            parts.push(`## Last warnings\n\n\`\`\`\n${lines.join('\n') || 'none'}\n\`\`\``);
        }
        return parts.join('\n\n');
    };
    const preview = h('pre', { class: 'mono pre' });
    let turn = 0;
    const show = async () => {
        const mine = ++turn;
        const now = await text();
        // Reading the warnings takes longer: they may be unticked again by now
        if (mine === turn) preview.textContent = now;
    };
    const check = (key, label, help) => {
        const box = h('input', {
            type: 'checkbox',
            checked: include[key],
            onChange: () => {
                include[key] = box.checked;
                show();
            },
        });
        return h(
            'label',
            { class: 'check' },
            box,
            h('span', {}, label, h('span', { class: 'help soft small' }, help))
        );
    };
    story.addEventListener('input', () => show());
    await dialog({
        title: 'Report a problem',
        wide: true,
        body: () => {
            show();
            return h(
                'div',
                { class: 'form' },
                field('In a few words', title),
                field('What happened', story),
                check('system', 'Version, browser and kinds of sources', 'No names or addresses.'),
                check(
                    'warnings',
                    'The last warnings from the log',
                    'Read them first: they can hold addresses in your network.'
                ),
                h('div', { class: 'field' }, h('b', {}, 'This is what goes in the report'), preview)
            );
        },
        foot: close => [
            button('Copy', {
                icon: 'copy',
                onClick: async () => copy(await text(), 'Report copied'),
            }),
            button('Continue on GitHub', {
                go: true,
                icon: 'open',
                onClick: async () => {
                    const url = new URL('https://github.com/Posterrama/posterrama/issues/new');
                    url.searchParams.set('title', title.value.trim());
                    url.searchParams.set('body', (await text()).slice(0, 6000));
                    window.open(url, '_blank', 'noopener');
                    close();
                },
            }),
        ],
    });
}

export async function logout() {
    if (!(await confirm({ title: 'Log out?', text: 'Your screens keep running.', yes: 'Log out' })))
        return;
    try {
        await post('/admin/logout');
        location.assign('/admin/login');
    } catch (error) {
        if (!error.silent) toast(error.message, 'bad');
    }
}

export async function askRestart() {
    if (
        await confirm({
            title: 'Restart Posterrama?',
            text: 'Your screens keep showing their picture and connect again after a few seconds.',
            yes: 'Restart',
        })
    )
        await restart();
}
