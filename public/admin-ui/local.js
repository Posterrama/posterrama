// Your own files: upload, look through the folders, and make posterpacks from the other sources.
import {
    h,
    fill,
    icon,
    button,
    seg,
    toast,
    warn,
    note,
    plural,
    bytes,
    debounce,
    confirm,
    dialog,
    menu,
    formDialog,
    loading,
} from './ui.js';
import { get, post, plain, loadSettings, saveSettings } from './api.js';
import { settingsForm } from './form.js';
import { multi, select } from './fields.js';
import { yearProblem, tidyYears, genresOf } from './sources.js';
import { finish } from './reading.js';

const NAMES = {
    posters: 'Posters',
    backgrounds: 'Backgrounds',
    motion: 'Moving posters',
    complete: 'Posterpacks',
    manual: 'Uploaded',
    'plex-export': 'Made from Plex',
    'jellyfin-export': 'Made from Jellyfin',
    'tmdb-export': 'Made from TMDB',
    'romm-export': 'Made from RomM',
};
const INSIDE = {
    poster: 'poster',
    background: 'background',
    thumbnail: 'small picture',
    clearlogo: 'logo',
    logo: 'logo',
    metadata: 'details',
    trailer: 'trailer',
    theme: 'music',
    motion: 'moving poster',
    banner: 'banner',
    disc: 'disc',
    fanart: 'more pictures',
};
const IMAGE = /\.(jpe?g|png|webp|gif|bmp)$/i;
const VIDEO = /\.(mp4|webm|avi|mov|mkv)$/i;
const ZIP = /\.zip$/i;
const TABS = [
    ['files', 'Files'],
    ['make', 'Make posterpacks'],
    ['settings', 'Settings'],
];
const url = path => path.split('/').map(encodeURIComponent).join('/');
const nameOf = folder => NAMES[folder] || folder;

export async function local(box, { app, sub, changed, counted }) {
    const { config } = await loadSettings();
    const active = !!config.localDirectory?.enabled;
    const area = h('div', { class: 'side-content wide' });
    let form;
    let end;
    let at;
    const tabs = seg(TABS, 'files', id => app.go(`library/local${id === 'files' ? '' : `/${id}`}`));

    async function open(next) {
        const id = TABS.some(([one]) => one === next) ? next : 'files';
        if (id === at) return;
        if (form && !(await form.mayLeave())) return tabs.set(at);
        at = id;
        tabs.set(id);
        end?.();
        end = form = undefined;
        fill(area, loading());
        const inner = h('div', { class: 'side-content wide' });
        const made = await { files, make, settings }[id](inner);
        if (at !== id) return made?.();
        end = made;
        fill(area, inner);
    }

    async function settings(inner) {
        const stored = config.localDirectory || {};
        const speed = stored.posterpackGeneration || {};
        form = settingsForm({
            sections: [
                {
                    title: 'Folder',
                    list: [
                        {
                            key: 'enabled',
                            label: 'Show your own files',
                            help: 'Off: they stay where they are, but do not come by',
                            type: 'switch',
                            def: true,
                        },
                        {
                            key: 'rootPath',
                            label: 'Folder',
                            type: 'text',
                            trim: true,
                            def: 'media',
                            help: 'Inside the folder of Posterrama, or a full path. It needs room for posters and videos.',
                        },
                        {
                            key: 'watchDirectories',
                            label: 'Other folders to look in',
                            type: 'addresses',
                            placeholder: '/mnt/films/posters',
                            def: [],
                            help: 'Full paths, with the same subfolders: posters, backgrounds, motion and complete.',
                        },
                    ],
                },
                {
                    title: 'Making posterpacks',
                    help: 'Lower numbers are kinder to a slow server or a slow connection.',
                    list: [
                        ['itemConcurrency', 'Titles at the same time', 1, 10, 3],
                        ['assetConcurrency', 'Pictures per title at the same time', 1, 20, 5],
                        ['maxInflightDownloads', 'Downloads at the same time', 1, 50, 10],
                        ['retryMaxRetries', 'Try a failed download again', 0, 10, 4, 'times'],
                        [
                            'retryBaseDelay',
                            'Wait before trying again',
                            100,
                            5000,
                            250,
                            'thousandths of a second',
                        ],
                    ].map(([key, label, min, max, def, unit]) => ({
                        key: `speed.${key}`,
                        label,
                        type: 'number',
                        min,
                        max,
                        def,
                        unit,
                    })),
                },
            ],
            stored: { ...stored, speed },
            restarts: [
                'enabled',
                'rootPath',
                'watchDirectories',
                ...Object.keys(speed).map(key => `speed.${key}`),
            ],
            save: async draft => {
                if (!draft.rootPath) throw new Error('Type a folder first');
                const answer = await saveSettings({
                    localDirectory: {
                        enabled: draft.enabled,
                        rootPath: draft.rootPath,
                        watchDirectories: draft.watchDirectories,
                        posterpackGeneration: draft.speed,
                    },
                });
                await finish(answer, undefined, counted);
                changed();
            },
        });
        fill(inner, form.node, form.bar);
    }

    /* ---- Files ---- */

    async function files(inner) {
        let folder = '';
        let query = '';
        const chosen = new Map();
        const crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Folder' });
        const list = h('ul', { class: 'files' });
        const picker = h('input', {
            type: 'file',
            multiple: true,
            hidden: true,
            accept: 'image/*,video/*,.mkv,.zip',
            onChange: () => {
                const picked = [...picker.files];
                picker.value = '';
                upload(picked);
            },
        });
        const drop = h(
            'div',
            { class: 'drop' },
            icon('upload'),
            h(
                'div',
                {},
                h('b', {}, 'Drop your files here'),
                h('p', { class: 'soft small' }, 'Pictures, videos and posterpacks (zip)')
            ),
            button('Choose files', { go: true, onClick: () => picker.click() }),
            picker
        );
        const over = on => event => {
            if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
            event.preventDefault();
            drop.classList.toggle('over', on);
        };
        inner.addEventListener('dragover', over(true));
        inner.addEventListener('dragleave', over(false));
        inner.addEventListener('drop', event => {
            over(false)(event);
            upload([...(event.dataTransfer?.files || [])]);
        });
        const bar = h('div', { class: 'savebar', hidden: true });

        /** Files with these names are there already: 'replace', 'keep' (both) or nothing */
        const whenThere = files =>
            dialog({
                title:
                    files.length === 1
                        ? `“${files[0].name}” is already there`
                        : `${plural(files.length, 'file')} are already there`,
                question: true,
                body: () => [
                    files.length > 1 &&
                        h(
                            'p',
                            { class: 'soft' },
                            files
                                .slice(0, 5)
                                .map(one => one.name)
                                .join(', '),
                            files.length > 5 && ` and ${files.length - 5} more`
                        ),
                    h(
                        'p',
                        {},
                        'Replace what is there, or keep both? With both, the new one gets a number behind its name.'
                    ),
                ],
                foot: close => [
                    button('Do not upload', { onClick: () => close() }),
                    button('Replace', { onClick: () => close('replace') }),
                    button('Keep both', { go: true, onClick: () => close('keep') }),
                ],
            });

        async function upload(all) {
            const good = all.filter(({ name }) =>
                [IMAGE, VIDEO, ZIP].some(kind => kind.test(name))
            );
            if (good.length < all.length)
                warn(
                    `${plural(all.length - good.length, 'file')} skipped: not a picture, video or zip`
                );
            if (!good.length) return;
            const images = good.some(({ name }) => IMAGE.test(name));
            const zips = good.some(({ name }) => ZIP.test(name));
            let where = {
                image: folder.startsWith('backgrounds') ? 'backgrounds' : 'posters',
                zip: folder.startsWith('motion') ? 'motion' : 'complete',
            };
            if (images || zips) {
                // Only ask what the files themselves do not tell
                const ask = (key, label, options) =>
                    h(
                        'div',
                        { class: 'field' },
                        h('b', {}, label),
                        seg(options, where[key], value => (where = { ...where, [key]: value }), {
                            'aria-label': label,
                        })
                    );
                const go = await formDialog({
                    title: `Upload ${plural(good.length, 'file')}`,
                    yes: 'Upload',
                    content: () => [
                        images &&
                            ask('image', 'The pictures are', [
                                ['posters', 'Posters'],
                                ['backgrounds', 'Backgrounds'],
                            ]),
                        zips &&
                            ask('zip', 'The zip files are', [
                                ['complete', 'Posterpacks'],
                                ['motion', 'Moving posters'],
                            ]),
                        h(
                            'p',
                            { class: 'soft small' },
                            'Name them like “Title (2024).jpg”, then the title and the year are shown too.'
                        ),
                    ],
                    submit: () => true,
                });
                if (!go) return;
            }
            const failed = [];
            const there = [];
            const meter = h('i', { style: { width: '0' } });
            const said = h('span', {});
            const progress = h(
                'div',
                { class: 'job', role: 'status' },
                said,
                h('div', { class: 'bar' }, meter)
            );
            drop.after(progress);
            const send = async (files, ifExists) => {
                for (const [i, file] of files.entries()) {
                    said.textContent = `Uploading ${i + 1} of ${files.length}: ${file.name}`;
                    meter.style.width = `${(i / files.length) * 100}%`;
                    const data = new FormData();
                    // The server picks the folder while it reads the form, so this goes first
                    data.append(
                        'targetDirectory',
                        ZIP.test(file.name)
                            ? where.zip
                            : VIDEO.test(file.name)
                              ? 'motion'
                              : where.image
                    );
                    data.append('ifExists', ifExists);
                    data.append('files', file);
                    try {
                        await post('/api/local/upload', data);
                    } catch (error) {
                        if (error.body?.code === 'exists') there.push(file);
                        else
                            failed.push(
                                `${file.name}: ${plain(error.body?.errors?.[0]?.error || '') || error.message}`
                            );
                    }
                }
            };
            await send(good, 'ask');
            let skipped = 0;
            if (there.length) {
                const twice = there.splice(0);
                const what = await whenThere(twice);
                if (what) await send(twice, what);
                else skipped = twice.length;
            }
            progress.remove();
            const done = good.length - failed.length - skipped;
            if (done) toast(`${plural(done, 'file')} uploaded`);
            if (failed.length) {
                const problem = note(
                    h(
                        'span',
                        {},
                        `${plural(failed.length, 'file')} not uploaded. `,
                        failed.slice(0, 5).join('. ')
                    ),
                    { kind: 'bad', action: button('Close', { onClick: () => problem.remove() }) }
                );
                drop.after(problem);
            }
            await show(folder);
            changed();
        }

        const save = (blob, name) => {
            const link = h('a', { href: URL.createObjectURL(blob), download: name });
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        };
        async function download(paths) {
            const response = await fetch('/api/local/bulk-download', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ paths }),
            });
            if (!response.ok) {
                const answer = await response.json().catch(() => ({}));
                throw new Error(answer.message || answer.error || 'These files could not be read');
            }
            save(await response.blob(), 'posterrama-files.zip');
        }
        async function remove(paths, name) {
            const sure = await confirm({
                title: paths.length > 1 ? `Delete ${paths.length} files?` : `Delete “${name}”?`,
                text: 'They are gone from the disk after this. There is no copy.',
                yes: 'Delete',
                danger: true,
            });
            if (!sure) return;
            const answer = await post('/api/local/bulk-delete', { paths });
            if (answer?.success === false) throw new Error(answer.error);
            toast('Deleted');
            chosen.clear();
            await show(folder);
            changed();
        }
        async function empty(path, name) {
            const sure = await confirm({
                title: `Empty “${name}”?`,
                text: 'Everything in this folder is deleted from the disk. There is no copy.',
                yes: 'Delete everything in it',
                danger: true,
            });
            if (!sure) return;
            const answer = await post('/api/local/cleanup', {
                operations: [{ type: 'delete-contents', path }],
                dryRun: false,
            });
            if (answer?.success === false || answer?.errors?.length)
                throw new Error(answer.errors?.[0]?.error || 'This folder could not be emptied');
            toast('Emptied');
            await show(folder);
            changed();
        }

        const told = () => {
            const paths = [...chosen.keys()];
            bar.hidden = !paths.length;
            fill(
                bar,
                h('span', { class: 'what' }, `${plural(paths.length, 'file')} chosen`),
                button('None', { plain: true, onClick: () => (chosen.clear(), show(folder)) }),
                button('Download', { icon: 'download', onClick: () => download(paths) }),
                button('Delete', {
                    icon: 'trash',
                    danger: true,
                    onClick: () => remove(paths, chosen.get(paths[0])),
                })
            );
        };

        const small = path => {
            const source = ZIP.test(path)
                ? `/local-posterpack?zip=${encodeURIComponent(path)}&entry=poster`
                : IMAGE.test(path) && `/local-media/${url(path)}`;
            if (!source) return h('span', { class: 'thumb' }, icon('film'));
            const image = h('img', { class: 'thumb', src: source, alt: '', loading: 'lazy' });
            image.addEventListener('error', () =>
                image.replaceWith(h('span', { class: 'thumb' }, icon('film')))
            );
            return image;
        };
        const fileLine = (path, name, size, pills) => {
            const check = h('input', {
                type: 'checkbox',
                checked: chosen.has(path),
                'aria-label': `Choose ${name}`,
                onChange: () => {
                    if (check.checked) chosen.set(path, name);
                    else chosen.delete(path);
                    told();
                },
            });
            const parts = [
                ...new Set((pills || []).map(one => INSIDE[String(one).toLowerCase()] || one)),
            ];
            return h(
                'li',
                {},
                h(
                    'label',
                    { class: 'file' },
                    check,
                    small(path),
                    h(
                        'span',
                        {},
                        h('b', {}, name),
                        h(
                            'span',
                            { class: 'soft small' },
                            [
                                size && bytes(size),
                                parts.length && `With ${parts.join(', ')}`,
                                query &&
                                    path.includes('/') &&
                                    path.split('/').slice(0, -1).map(nameOf).join(' › '),
                            ]
                                .filter(Boolean)
                                .join('. ')
                        )
                    )
                ),
                button(`More for ${name}`, {
                    square: true,
                    plain: true,
                    icon: 'more',
                    onClick: event =>
                        menu(event.currentTarget, [
                            {
                                label: 'Download',
                                icon: 'download',
                                href: `/api/local/download?path=${encodeURIComponent(path)}`,
                            },
                            {
                                label: 'Delete',
                                icon: 'trash',
                                danger: true,
                                run: () => remove([path], name),
                            },
                        ]),
                })
            );
        };
        const folderLine = (path, name, count, size) =>
            h(
                'li',
                {},
                h(
                    'button',
                    { type: 'button', class: 'file', onClick: () => show(path) },
                    h('span', { class: 'thumb' }, icon('folder')),
                    h(
                        'span',
                        {},
                        h('b', {}, nameOf(name)),
                        h(
                            'span',
                            { class: 'soft small' },
                            count ? `${plural(count, 'file')}. ${bytes(size)}` : 'Empty'
                        )
                    ),
                    icon('next')
                ),
                button(`More for ${nameOf(name)}`, {
                    square: true,
                    plain: true,
                    icon: 'more',
                    disabled: !count,
                    onClick: event =>
                        menu(event.currentTarget, [
                            {
                                label: 'Download everything in it',
                                icon: 'download',
                                href: `/api/local/download-all?path=${encodeURIComponent(path)}`,
                            },
                            {
                                label: 'Empty this folder',
                                icon: 'trash',
                                danger: true,
                                run: () => empty(path, nameOf(name)),
                            },
                        ]),
                })
            );

        const LIMIT = 200;
        async function show(path, all) {
            if (path !== folder) chosen.clear();
            folder = path;
            const parts = path.split('/').filter(Boolean);
            fill(
                crumbs,
                [
                    ['', 'All folders'],
                    ...parts.map((one, i) => [parts.slice(0, i + 1).join('/'), nameOf(one)]),
                ].map(([to, name], i, every) => [
                    i > 0 && h('span', { class: 'soft', 'aria-hidden': 'true' }, '›'),
                    i === every.length - 1
                        ? h('b', { 'aria-current': 'page' }, name)
                        : h(
                              'button',
                              { type: 'button', class: 'link', onClick: () => show(to) },
                              name
                          ),
                ])
            );
            crumbs.hidden = !!query;
            const asked = query;
            let lines;
            if (query) {
                const found = await get(`/api/local/search?query=${encodeURIComponent(query)}`);
                if (query !== asked) return;
                lines = found.map(one =>
                    one.type === 'directory'
                        ? folderLine(one.path, one.name, 1, 0)
                        : fileLine(one.path, one.name, one.sizeBytes)
                );
                if (!lines.length) lines = h('li', { class: 'soft' }, 'Nothing found');
            } else {
                const data = await get(`/api/local/browse?path=${encodeURIComponent(path)}`);
                if (folder !== path || query) return;
                const at = name => (path ? `${path}/${name}` : name);
                lines = [
                    ...data.directories.map(one =>
                        folderLine(at(one.name), one.name, one.itemCount, one.sizeBytes)
                    ),
                    ...(all ? data.files : data.files.slice(0, LIMIT)).map(one =>
                        fileLine(at(one.name), one.name, one.sizeBytes, one.zipPills)
                    ),
                ];
                if (data.files.length > LIMIT && !all)
                    lines.push(
                        h(
                            'li',
                            {},
                            button(`Show ${data.files.length - LIMIT} more`, {
                                onClick: () => show(path, true),
                            })
                        )
                    );
                if (!lines.length) lines = h('li', { class: 'soft' }, 'This folder is empty');
            }
            fill(list, lines);
            told();
        }

        fill(
            inner,
            !active &&
                note('Your own files are off, so they do not come by on your screens.', {
                    kind: 'warn',
                }),
            drop,
            h('input', {
                type: 'search',
                class: 'input',
                placeholder: 'Search in all folders',
                'aria-label': 'Search files',
                onInput: debounce(event => {
                    query = event.target.value.trim();
                    show(folder).catch(error => warn(error.message));
                }, 250),
            }),
            h('section', {}, crumbs, list),
            active &&
                h(
                    'div',
                    { class: 'form' },
                    button('Read the folder again', {
                        icon: 'reload',
                        onClick: async () => {
                            const answer = await post('/api/local/scan');
                            await show(folder);
                            changed();
                            toast(
                                answer.metadataCreated
                                    ? `The folder is read again, ${plural(answer.metadataCreated, 'new file')}`
                                    : 'The folder is read again'
                            );
                        },
                    }),
                    h(
                        'p',
                        { class: 'soft small' },
                        'For files you put in the folder yourself, without this page.'
                    )
                ),
            bar
        );
        await show('');
    }

    /* ---- Making posterpacks ---- */

    async function make(inner) {
        const { config: now } = await loadSettings(true);
        const server = type =>
            (now.mediaServers || []).find(one => one.type === type && one.enabled);
        const all = [
            server('plex') && ['plex', 'Plex'],
            server('jellyfin') && ['jellyfin', 'Jellyfin'],
            server('romm') && ['romm', 'RomM'],
            (now.tmdbSource?.apiKey || now.tmdbSource?.enabled) && ['tmdb', 'TMDB'],
        ].filter(Boolean);
        const intro = h(
            'p',
            {},
            'A posterpack is one zip with the poster, the background, the logo and the details of a title. With posterpacks your screens keep going while your server is off, and you can take them along to another Posterrama.'
        );
        const jobs = h('div', { class: 'jobs' });
        const stop = follow(jobs, changed);
        if (!active || !all.length) {
            fill(
                inner,
                intro,
                note(
                    active
                        ? 'Turn on Plex, Jellyfin, RomM or TMDB first: posterpacks are made from those.'
                        : 'Turn on your own files first, that is where posterpacks go.',
                    { kind: 'warn' }
                ),
                jobs
            );
            return stop.end;
        }
        let from = all[0][0];
        let how = 'all';
        const part = h('div', { class: 'side-content wide' });
        const kinds = seg(
            [
                ['all', 'Many at once'],
                ['some', 'Titles you choose'],
                ['motion', 'Moving posters'],
            ],
            how,
            id => {
                how = id;
                draw();
            },
            { 'aria-label': 'What to make' }
        );
        const sources = h('div');
        const draw = () => {
            // TMDB has no library of yours; moving posters are made one by one
            const fits = how === 'all' ? all.filter(([id]) => id !== 'tmdb') : all;
            if (how === 'all' && !fits.length) {
                fill(sources);
                return fill(part, note('This needs Plex, Jellyfin or RomM.', { kind: 'warn' }));
            }
            if (!fits.some(([id]) => id === from)) from = fits[0][0];
            fill(
                sources,
                fits.length > 1 &&
                    seg(
                        fits,
                        from,
                        id => {
                            from = id;
                            draw();
                        },
                        { 'aria-label': 'From' }
                    )
            );
            if (how === 'all') many(part, from, stop);
            else some(part, from, how === 'motion', stop);
        };
        fill(inner, intro, kinds, sources, part, jobs);
        draw();
        return stop.end;
    }

    fill(box, tabs, area);
    await open(sub);
    return {
        open,
        mayLeave: async () => !form || form.mayLeave(),
        dirty: () => !!form?.dirty(),
        end: () => end?.(),
    };
}

/** Every title of a library that fits the choices */
async function many(part, from, jobs) {
    fill(part, loading());
    const draft = {
        libraries: [],
        platform: '',
        genres: [],
        ratings: [],
        qualities: [],
        years: '',
        recent: false,
        days: 30,
    };
    const said = h('p', { class: 'soft', role: 'status' });
    let known = [];
    let turn = 0;
    const body = () => {
        const yearFilter = tidyYears(draft.years);
        const filters = {
            years: yearFilter,
            genres: draft.genres.join(','),
            ratings: draft.ratings.join(','),
            qualities: draft.qualities.join(','),
            recentOnly: draft.recent,
            recentDays: draft.days,
        };
        return {
            sourceType: from,
            ...(from === 'romm'
                ? { platformId: draft.platform }
                : {
                      libraryIds: draft.libraries.length
                          ? draft.libraries
                          : known.map(one => one[0]),
                  }),
            options: {
                compression: 'balanced',
                yearFilter,
                ...(from === 'plex' && { filtersPlex: filters }),
                ...(from === 'jellyfin' && { filtersJellyfin: filters }),
            },
        };
    };
    const send = button('Make posterpacks', {
        go: true,
        onClick: async () => {
            const answer = await post('/api/local/generate-posterpack', body());
            toast('Started. You can leave this page');
            jobs.add(answer.jobId);
        },
    });
    const count = debounce(async () => {
        const mine = ++turn;
        const problem = yearProblem(draft.years);
        send.disabled = true;
        if (problem) return (said.textContent = problem);
        if (from === 'romm' && !draft.platform)
            return (said.textContent = 'Choose a console first');
        said.textContent = 'Counting';
        try {
            const answer = await post('/api/local/preview-posterpack', body());
            if (mine !== turn) return;
            const total = answer.estimatedToGenerate ?? answer.summary?.totalItems ?? 0;
            said.textContent = total
                ? `This makes ${plural(total, 'posterpack')}.`
                : 'Nothing fits these choices';
            send.disabled = !total;
        } catch (error) {
            if (mine === turn) said.textContent = error.message;
        }
    }, 500);
    const field = (label, control, help) =>
        h(
            'div',
            { class: 'field' },
            h('b', {}, label),
            control,
            help && h('p', { class: 'help' }, help)
        );
    const pick = (label, key, options) =>
        options.length > 0 &&
        field(
            label,
            multi(
                options,
                draft[key],
                next => {
                    draft[key] = next;
                    count();
                },
                { label }
            )
        );
    const years = field(
        'Release years',
        h('input', {
            class: 'input',
            placeholder: '1995, 2010-2020',
            'aria-label': 'Release years',
            onInput: event => {
                draft.years = event.target.value;
                count();
            },
        })
    );
    try {
        if (from === 'romm') {
            const { platforms = [] } = await post('/api/admin/romm-platforms');
            fill(
                part,
                field(
                    'Console or computer',
                    select(
                        [
                            ['', 'Choose one'],
                            ...platforms.map(one => [one.value, `${one.label} (${one.count})`]),
                        ],
                        '',
                        value => {
                            draft.platform = value;
                            count();
                        },
                        { 'aria-label': 'Console or computer' }
                    )
                ),
                years
            );
        } else {
            const quiet = promise => promise.catch(() => ({}));
            const [{ libraries = [] }, genres, ratings, qualities] = await Promise.all([
                post(`/api/admin/${from}-libraries`),
                genresOf(from).catch(() => []),
                quiet(get(`/api/sources/${from}/ratings-with-counts`)),
                from === 'plex' ? quiet(get('/api/admin/plex-qualities-with-counts')) : {},
            ]);
            known = libraries
                .filter(one => ['movie', 'show'].includes(one.type))
                .map(one => [String(one.id ?? one.key), one.name, one.itemCount]);
            fill(
                part,
                pick('Libraries', 'libraries', known),
                pick(
                    'Genres',
                    'genres',
                    genres.map(one => [one.genre, one.genre, one.count])
                ),
                pick(
                    'Age ratings',
                    'ratings',
                    (ratings.data || []).map(one => [one.rating, one.rating, one.count])
                ),
                pick(
                    'Picture quality',
                    'qualities',
                    (qualities.qualities || []).map(one => [one.quality, one.quality, one.count])
                ),
                years,
                h(
                    'label',
                    { class: 'check' },
                    h('input', {
                        type: 'checkbox',
                        onChange: event => {
                            draft.recent = event.target.checked;
                            count();
                        },
                    }),
                    'Only what was added in the last 30 days'
                )
            );
        }
        part.append(said, h('div', { class: 'group' }, send));
        count();
    } catch (error) {
        fill(part, note(error.message, { kind: 'bad' }));
    }
}

/** Titles that are looked up one by one, for normal or moving posterpacks */
function some(part, from, motion, jobs) {
    const MAX = motion ? 5 : 200;
    const chosen = new Map();
    const results = h('div', { class: 'posters titles pickable' });
    const said = h('p', { class: 'soft', role: 'status' });
    const send = button('Make posterpacks', {
        go: true,
        disabled: true,
        onClick: async () => {
            const items = [...chosen.values()];
            if (motion)
                for (const item of items) {
                    const answer = await post('/api/local/motion-jobs', {
                        key: item.key,
                        title: item.title,
                        year: item.year,
                        mediaType: /^(series|show|tv)$/.test(item.type)
                            ? 'series'
                            : item.type === 'game'
                              ? 'game'
                              : 'movie',
                        posterUrl: item.posterUrl,
                    });
                    jobs.add(answer.jobId);
                }
            else {
                const itemIds = items.map(item => item.key);
                const answer = await post('/api/local/generate-posterpack', {
                    sourceType: from,
                    libraryIds: [],
                    itemIds,
                    options: { compression: 'balanced', itemIds },
                });
                jobs.add(answer.jobId);
            }
            chosen.clear();
            toast('Started. You can leave this page');
            told();
            for (const one of results.children) one.setAttribute('aria-pressed', 'false');
        },
    });
    const told = () => {
        send.disabled = !chosen.size;
        send.lastChild.textContent = chosen.size
            ? `Make ${plural(chosen.size, motion ? 'moving poster' : 'posterpack')}`
            : motion
              ? 'Make moving posters'
              : 'Make posterpacks';
    };
    let turn = 0;
    const search = debounce(async text => {
        const mine = ++turn;
        if (text.length < 2) {
            fill(results);
            said.textContent = '';
            return;
        }
        said.textContent = 'Searching';
        try {
            const { results: found = [] } = await get(
                `/api/admin/media/search?q=${encodeURIComponent(text)}&type=all&source=${from}&limit=60`
            );
            if (mine !== turn) return;
            const fits = found.filter(one => one.posterUrl && one.key);
            said.textContent = fits.length ? plural(fits.length, 'title') : 'Nothing found';
            fill(
                results,
                fits.map(item => {
                    const name = `${item.title}${item.year ? ` (${item.year})` : ''}`;
                    const image = h('img', { src: item.posterUrl, alt: '', loading: 'lazy' });
                    image.addEventListener('error', () =>
                        image.replaceWith(h('span', { class: 'poster none' }, item.title))
                    );
                    const one = h(
                        'button',
                        {
                            type: 'button',
                            title: name,
                            'aria-label': name,
                            'aria-pressed': String(chosen.has(item.key)),
                            onClick: () => {
                                if (chosen.has(item.key)) chosen.delete(item.key);
                                else if (chosen.size >= MAX)
                                    return warn(`${MAX} at a time is the most`);
                                else chosen.set(item.key, item);
                                one.setAttribute('aria-pressed', String(chosen.has(item.key)));
                                told();
                            },
                        },
                        image,
                        h('span', { class: 'small' }, name)
                    );
                    return one;
                })
            );
        } catch (error) {
            if (mine === turn) said.textContent = error.message;
        }
    }, 350);
    told();
    fill(
        part,
        motion &&
            h(
                'p',
                { class: 'soft' },
                'A short loop is made from the poster, for the moving posters in Cinema. This takes a minute or so for each.'
            ),
        h('input', {
            type: 'search',
            class: 'input',
            placeholder: 'Search by title',
            'aria-label': 'Search titles',
            onInput: event => search(event.target.value.trim()),
        }),
        said,
        results,
        h('div', { class: 'group' }, send)
    );
}

/** The posterpacks that are being made, also those from before this page was opened */
function follow(box, changed) {
    const RUNNING = ['queued', 'running'];
    let timer;
    let ended = false;
    let before = 0;
    const draw = list => {
        const line = job => {
            const active = RUNNING.includes(job.status);
            const name =
                job.type === 'motion-posterpack'
                    ? `Moving poster of ${job.motion?.title || 'a title'}`
                    : `Posterpacks from ${{ plex: 'Plex', jellyfin: 'Jellyfin', romm: 'RomM', tmdb: 'TMDB' }[job.sourceType] || job.sourceType}`;
            const failed = job.results?.totalFailed;
            const text = {
                queued: 'Waiting',
                running: job.totalItems > 1 ? `${job.processedItems} of ${job.totalItems}` : 'Busy',
                completed:
                    job.results?.totalGenerated !== undefined
                        ? `${plural(job.results.totalGenerated, 'posterpack')} ready${failed ? `, ${failed} failed` : ''}`
                        : 'Ready',
                failed: job.error || 'Failed',
                cancelled: 'Stopped',
            }[job.status];
            return h(
                'div',
                { class: 'job' },
                h(
                    'div',
                    { class: 'title' },
                    h('span', {}, h('b', {}, name), h('span', { class: 'soft' }, ` ${text}`)),
                    active &&
                        button('Stop', {
                            small: true,
                            onClick: async () => {
                                await post(`/api/local/jobs/${encodeURIComponent(job.id)}/cancel`);
                                await read();
                            },
                        })
                ),
                active &&
                    h(
                        'div',
                        { class: 'bar' },
                        h('i', { style: { width: `${Math.round(job.progress || 0)}%` } })
                    ),
                failed > 0 &&
                    h(
                        'p',
                        { class: 'soft small' },
                        job.results.failed
                            .slice(0, 3)
                            .map(
                                one =>
                                    `${one.item?.title || one.title || 'A title'}: ${one.error || 'failed'}`
                            )
                            .join('. ')
                    )
            );
        };
        fill(box, list.length > 0 && h('h3', { class: 'title' }, 'Made lately'), list.map(line));
    };
    async function read() {
        clearTimeout(timer);
        const { jobs = [] } = await get('/api/local/jobs').catch(() => ({}));
        if (ended) return;
        const list = jobs
            .sort((a, b) => String(b.created).localeCompare(String(a.created)))
            .slice(0, 12);
        draw(list);
        const running = list.filter(job => RUNNING.includes(job.status)).length;
        if (running) timer = setTimeout(read, 1500);
        else if (before) changed();
        before = running;
    }
    read();
    return {
        add: () => {
            before++;
            read();
        },
        end: () => {
            ended = true;
            clearTimeout(timer);
        },
    };
}
