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
                fill(
                    box,
                    url
                        ? h('img', { class: 'photo', src: url, alt: 'Your photo' })
                        : h(
                              'p',
                              { class: 'soft' },
                              'There is no photo yet. A PNG, JPEG or WebP of at most 2 MB works.'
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
            };
            const send = async photoFile => {
                if (photoFile.size > 2 * 1024 * 1024)
                    throw new Error('This photo is larger than 2 MB');
                const form = new FormData();
                form.append('avatar', photoFile);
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
            if (config.tmdbSource?.enabled) sources.push('tmdb');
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
    const show = async () => (preview.textContent = await text());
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
            h('span', {}, label, h('span', { class: 'help soft small' }, ` ${help}`))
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
    if (await confirm({ title: 'Log out?', text: 'Your screens keep running.', yes: 'Log out' }))
        location.assign('/admin/logout');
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
