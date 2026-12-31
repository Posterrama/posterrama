// System: everything that is not about how the screens look or what is in the library.
import {
    h,
    fill,
    icon,
    button,
    toast,
    warn,
    dialog,
    confirm,
    formDialog,
    field,
    loading,
    note,
    row,
    plural,
    ago,
    duration,
    bytes,
    copy,
    menu,
    busy,
} from './ui.js';
import { get, post, patch, del, loadSettings, saveSettings, restart, on } from './api.js';
import { getPath, setPath, select } from './fields.js';
import { settingsForm } from './form.js';
import { topicsOf } from './system-settings.js';
import * as account from './account.js';
import { openSearch } from './search.js';
import { sayOutcome } from './reading.js';
import { logs, performance, pictures } from './reports.js';
import { frontRow } from './front-row.js';

const block = (title, ...rest) =>
    h('section', { class: 'block' }, h('div', { class: 'title' }, h('h2', {}, title)), rest);

export async function show(root, app, path) {
    const topics = topicsOf(await loadSettings().catch(() => null));
    const list = h(
        'nav',
        { class: 'side-list', 'aria-label': 'System' },
        topics.map(topic =>
            h(
                'a',
                { href: `#system/${topic.id}`, 'data-id': topic.id },
                icon(topic.glyph),
                h(
                    'span',
                    {},
                    h('b', {}, topic.title),
                    h('span', { class: 'soft small' }, topic.help)
                )
            )
        )
    );
    const content = h('div', { class: 'side-body' });
    const title = h('h1', {}, 'System');
    const up = button('All of System', {
        square: true,
        plain: true,
        icon: 'back',
        class: 'only-phone',
        onClick: () => app.go('system'),
    });
    fill(
        root,
        h(
            'header',
            { class: 'head' },
            h('div', { class: 'group' }, up, title),
            h(
                'div',
                { class: 'actions' },
                button('Search', { icon: 'search', onClick: () => openSearch(app) })
            )
        ),
        h('div', { class: 'sided' }, list, content)
    );
    let form;
    let stop = [];
    let at;

    async function open(next) {
        const id = topics.some(topic => topic.id === next[0]) ? next[0] : '';
        // Stored pictures are a page of their own below the storage settings
        const deeper = id === 'storage' && next[1] === 'pictures' ? 'pictures' : '';
        const where = deeper ? `${id}/${deeper}` : id;
        if (form && !(await form.mayLeave()))
            return history.replaceState(null, '', `#system/${at}`);
        if (where === at && at !== undefined && !next.force) return;
        at = where;
        form = undefined;
        for (const end of stop) end();
        stop = [];
        root.classList.toggle('sub', !!id);
        const topic = topics.find(one => one.id === (id || 'overview'));
        app.title('system', deeper ? 'Stored pictures' : id && topic.title);
        for (const link of list.children)
            if (link.dataset.id === topic.id) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        up.hidden = !id;
        const box = h('div', { class: 'side-content' });
        fill(content, loading());
        try {
            await PAGES[deeper || topic.id](box, topic);
        } catch (error) {
            if (at !== where) return;
            // Choosing it again has to work
            at = form = undefined;
            for (const end of stop) end();
            stop = [];
            if (error.silent) return;
            console.error(error);
            return fill(
                content,
                h(
                    'div',
                    { class: 'empty' },
                    h('h2', {}, `${deeper ? 'Stored pictures' : topic.title} could not be opened`),
                    h('p', { class: 'soft' }, error.message),
                    button('Try again', { go: true, onClick: () => open(next) })
                )
            );
        }
        if (at !== where) return;
        fill(
            content,
            h(
                'div',
                { class: 'side-title' },
                deeper &&
                    h('a', { class: 'back', href: `#system/${id}` }, icon('back'), topic.title),
                h('h2', {}, deeper ? 'Stored pictures' : topic.title),
                h('p', { class: 'soft' }, deeper ? 'All copies of posters on the disk' : topic.help)
            ),
            box
        );
        window.scrollTo(0, 0);
    }

    /** The settings of a topic, with undo and save */
    async function settings(topic, { save, secrets, after } = {}) {
        const { config } = await loadSettings(true);
        const stored = {};
        for (const one of topic.fields) setPath(stored, one.key, getPath(config, one.key));
        form = settingsForm({
            list: topic.fields,
            stored,
            secrets,
            save: async (draft, keys) => {
                const change = {};
                for (const key of keys) setPath(change, key, getPath(draft, key));
                await (save ? save(change, keys, draft) : saveSettings(change));
                toast('Saved');
                await after?.(keys);
            },
        });
        const mine = form;
        stop.push(
            on('config-updated', async () => {
                if (form !== mine || form.dirty()) return;
                const fresh = await loadSettings(true).catch(() => null);
                if (!fresh || form !== mine) return;
                const next = {};
                for (const one of topic.fields)
                    setPath(next, one.key, getPath(fresh.config, one.key));
                form.keep(next);
            })
        );
        return form;
    }

    /** A part that only shows something; what it returns stops it */
    const report = draw => async box => {
        box.classList.add('wide');
        const end = await draw(box);
        if (end) stop.push(end);
    };

    const PAGES = {
        async overview(box) {
            const [status, perf, metrics, config] = await Promise.all([
                get('/api/admin/status'),
                get('/api/admin/performance'),
                get('/api/v1/metrics/dashboard').catch(() => ({})),
                loadSettings(),
            ]);
            // Something is there at once, so that the page does not jump when the answer comes
            const update = h('div', { class: 'news' }, note('Looking for a new version'));
            const facts = h('dl', { class: 'facts even' });
            const wall = h('div', { class: 'form' });
            const drawWall = ({ figures, watching }) => {
                const read = figures.libraryFreshness?.lastSync?.timestamp;
                const top = (figures.mostDisplayed?.items || []).slice(0, 5);
                const lost = figures.fallbackRate?.total || 0;
                fill(
                    wall,
                    h('h2', {}, 'On your screens'),
                    h(
                        'dl',
                        { class: 'facts even' },
                        fact('Library read', read ? ago(read) : 'Not since the last start'),
                        fact(
                            'Posters shown',
                            plural(figures.mostDisplayed?.totalDisplays || 0, 'time')
                        ),
                        lost > 0 && fact('Pictures that did not load', String(lost), true),
                        fact(
                            'Watching now',
                            watching.length ? plural(watching.length, 'person', 'people') : 'Nobody'
                        )
                    ),
                    watching.length > 0 &&
                        h(
                            'ul',
                            { class: 'plain' },
                            watching.map(one =>
                                h(
                                    'li',
                                    {},
                                    h('b', {}, one.grandparentTitle || one.title || 'Something'),
                                    h(
                                        'span',
                                        { class: 'soft' },
                                        [
                                            one.grandparentTitle && ` ${one.title}`,
                                            one.username && ` by ${one.username}`,
                                            one.state === 'paused' && ' (paused)',
                                        ]
                                            .filter(Boolean)
                                            .join('')
                                    )
                                )
                            )
                        ),
                    top.length > 0 &&
                        h(
                            'p',
                            { class: 'soft' },
                            `Seen most since the last start: ${top.map(one => `${one.title} (${one.count})`).join(', ')}.`
                        )
                );
            };
            const readWall = async () => {
                const quiet = promise => promise.catch(() => ({}));
                const [figures, ...playing] = await Promise.all([
                    quiet(get('/api/v1/metrics/dashboard-kpi')),
                    quiet(get('/api/plex/sessions')),
                    quiet(get('/api/jellyfin/sessions')),
                    quiet(get('/api/players/sessions')),
                ]);
                return {
                    figures: figures.kpi || {},
                    watching: playing.flatMap(one => one.sessions || []),
                };
            };
            const draw = (now, load) =>
                fill(
                    facts,
                    fact('Running for', duration(now.uptimeSeconds)),
                    fact(
                        'Processor',
                        `${Math.round(load.cpu.percent ?? load.cpu.usage)}% in use`,
                        load.cpu.percent > 90
                    ),
                    fact('Memory of this computer', `${load.memory.used} of ${load.memory.total}`),
                    fact('Disk', now.disk.available, now.disk.status !== 'success'),
                    fact(
                        'Answers in',
                        `${Math.round(metrics.summary?.averageResponseTime || 0)} ms`
                    ),
                    fact(
                        'Address',
                        inPieces(
                            config.server?.ipAddress && config.server.ipAddress !== '127.0.0.1'
                                ? `http://${config.server.ipAddress}:${config.config.serverPort || location.port}`
                                : location.origin
                        )
                    )
                );
            draw(status, perf);
            drawWall(await readWall());
            fill(
                box,
                update,
                facts,
                wall,
                h(
                    'div',
                    { class: 'group' },
                    h(
                        'a',
                        { class: 'btn', href: '#system/performance' },
                        icon('gauge'),
                        h('span', {}, 'Performance')
                    ),
                    h(
                        'a',
                        { class: 'btn', href: '#system/logs' },
                        icon('list'),
                        h('span', {}, 'Log')
                    ),
                    button('Restart', { icon: 'reload', onClick: account.askRestart })
                ),
                h('p', { class: 'soft small' }, 'Names and logos belong to their owners.')
            );
            get('/api/admin/update-check').then(
                answer =>
                    fill(
                        update,
                        answer.hasUpdate
                            ? note(
                                  `Version ${answer.latestVersion} is ready. You use ${answer.currentVersion}.`,
                                  {
                                      action: button('Have a look', {
                                          go: true,
                                          onClick: () => app.go('system/updates'),
                                      }),
                                  }
                              )
                            : note(
                                  answer.error
                                      ? `You use version ${answer.currentVersion}. GitHub could not be asked for new ones.`
                                      : `You use version ${answer.currentVersion}, the latest one.`
                              )
                    ),
                () => fill(update, note(`You use version ${app.version}.`))
            );
            const timer = setInterval(async () => {
                if (document.hidden) return;
                const next = await Promise.all([
                    get('/api/admin/status'),
                    get('/api/admin/performance'),
                ]).catch(() => null);
                if (next) draw(...next);
                drawWall(await readWall());
            }, 10000);
            stop.push(() => clearInterval(timer));
        },

        async updates(box) {
            const state = h('div', { class: 'form' });
            const old = h('div');
            fill(box, state, old);
            let timer;
            stop.push(() => clearTimeout(timer));
            const PHASES = {
                checking: 'Looking for the new version',
                backup: 'Making a copy of this version',
                download: 'Downloading',
                downloading: 'Downloading',
                validation: 'Checking the download',
                stopping: 'Preparing',
                applying: 'Installing',
                dependencies: 'Installing what it needs',
                starting: 'Restarting',
                restarting: 'Restarting',
                verification: 'Checking the new version',
                rollback: 'Going back to the version before',
            };
            const preparing = () =>
                fill(state, h('h3', {}, 'Preparing'), loading('This takes a few minutes'));
            /** old: the status from before the start, which stays until the updater writes its own */
            const follow = async old => {
                const status = await get('/api/admin/update/status').catch(() => null);
                const isOld =
                    old &&
                    (!status || (!status.isUpdating && status.startTime === old.startTime)) &&
                    Date.now() < old.until;
                if (isOld) {
                    timer = setTimeout(() => follow(old), 1500);
                    return;
                }
                // No answer: it is restarting
                if (!status || status.isUpdating) {
                    const at = status?.progress ?? 95;
                    fill(
                        state,
                        h('h3', {}, PHASES[status?.phase] || 'Restarting'),
                        h(
                            'div',
                            {
                                class: 'bar',
                                role: 'progressbar',
                                'aria-valuenow': at,
                                'aria-valuemin': 0,
                                'aria-valuemax': 100,
                            },
                            h('i', { style: { width: `${at}%` } })
                        ),
                        h(
                            'p',
                            { class: 'soft' },
                            status?.message ||
                                'Posterrama starts again. This page follows by itself.'
                        )
                    );
                    timer = setTimeout(() => follow(), 1500);
                    return;
                }
                if (status.phase === 'completed') {
                    toast(status.message || 'The update is installed');
                    return setTimeout(() => location.reload(), 1200);
                }
                await start(status);
            };
            const begin = async (url, body) => {
                const before = await get('/api/admin/update/status').catch(() => null);
                await post(url, body);
                preparing();
                const old = before && { startTime: before.startTime, until: Date.now() + 30000 };
                timer = setTimeout(() => follow(old), 1500);
            };
            const start = async (last, again) => {
                let answer;
                let problem;
                try {
                    answer = await get(
                        again ? '/api/admin/update-check?again=1' : '/api/admin/update-check'
                    );
                    problem = answer.error;
                } catch (error) {
                    problem = error.message;
                }
                fill(
                    state,
                    last?.phase === 'error' &&
                        note(`The last update did not work: ${last.message || last.error}`, {
                            kind: 'bad',
                        }),
                    // Without a process manager nobody else does it
                    last?.restartNeeded && note(last.message, { kind: 'warn' }),
                    answer?.nodeUpgrade && newNode(answer.nodeUpgrade),
                    problem &&
                        note('GitHub could not be asked for new versions. Try again later.', {
                            kind: 'warn',
                        }),
                    answer?.hasUpdate
                        ? [
                              h('h3', { class: 'big' }, `Version ${answer.latestVersion}`),
                              answer.container && newImage(answer),
                              answer.program && newProgram(answer),
                              !asWhole(answer) &&
                                  h(
                                      'p',
                                      {},
                                      `You use ${answer.currentVersion}. A copy of it is kept, so that you can go back. Screens lose their connection for a moment while Posterrama restarts.`
                                  ),
                              !asWhole(answer) &&
                                  h(
                                      'div',
                                      { class: 'group' },
                                      button(`Install ${answer.latestVersion}`, {
                                          go: true,
                                          icon: 'download',
                                          onClick: () => begin('/api/admin/update/start', {}),
                                      })
                                  ),
                          ]
                        : [
                              h(
                                  'h3',
                                  { class: 'big' },
                                  `Version ${answer?.currentVersion || app.version}`
                              ),
                              !problem && h('p', { class: 'soft' }, 'This is the latest version.'),
                              h(
                                  'div',
                                  { class: 'group' },
                                  button('Look again', {
                                      icon: 'reload',
                                      onClick: () => start(undefined, true),
                                  })
                              ),
                          ],
                    answer?.releaseNotes &&
                        h(
                            'details',
                            { class: 'notes', open: answer.hasUpdate },
                            h(
                                'summary',
                                {},
                                answer.hasUpdate ? 'What is new' : 'What was new in this version'
                            ),
                            markdown(answer.releaseNotes),
                            h(
                                'a',
                                { href: answer.releaseUrl, target: '_blank', rel: 'noopener' },
                                'Read it on GitHub'
                            )
                        )
                );
                return asWhole(answer);
            };
            const copies = async () => {
                const kept = await get('/api/admin/update/backups').catch(() => []);
                const all = Array.isArray(kept) ? kept : kept?.backups || [];
                fill(
                    old,
                    block(
                        'Earlier versions',
                        all.length
                            ? [
                                  all.map(one =>
                                      row(
                                          one.version ? `Version ${one.version}` : one.name,
                                          [
                                              one.created && ago(one.created),
                                              one.size && bytes(one.size),
                                          ]
                                              .filter(Boolean)
                                              .join(', ')
                                      )
                                  ),
                                  h(
                                      'div',
                                      { class: 'group' },
                                      button('Go back to the last one', {
                                          icon: 'undo',
                                          onClick: async () => {
                                              const sure = await confirm({
                                                  title: 'Go back to the version before?',
                                                  text: 'Your settings, screens and posters stay. Posterrama restarts.',
                                                  yes: 'Go back',
                                              });
                                              if (sure)
                                                  await begin('/api/admin/update/rollback', {});
                                          },
                                      }),
                                      button('Remove old versions', {
                                          icon: 'trash',
                                          onClick: async () => {
                                              const sure = await confirm({
                                                  title: 'Remove old versions?',
                                                  text: 'The newest one stays, so that you can always go back one version.',
                                                  yes: 'Remove',
                                                  danger: true,
                                              });
                                              if (!sure) return;
                                              const done = await post('/api/admin/update/cleanup', {
                                                  keepCount: 1,
                                              });
                                              toast(
                                                  done?.deleted
                                                      ? `${plural(done.deleted, 'old version')} removed`
                                                      : 'Nothing to remove'
                                              );
                                              await copies();
                                          },
                                      })
                                  ),
                              ]
                            : h(
                                  'p',
                                  { class: 'soft' },
                                  'There are none. The first update makes a copy of the version you use now.'
                              )
                    )
                );
            };
            const now = await get('/api/admin/update/status').catch(() => null);
            const whole = await (now?.isUpdating ? follow() : start(now));
            // No copies then: with a container you go back by naming an older image
            if (!whole) await copies();
        },

        async behaviour(box, topic) {
            const mine = await settings(topic);
            fill(box, mine.node, mine.bar);
        },

        async address(box, topic) {
            const { config, server } = await loadSettings(true);
            const before = config.serverPort || 4000;
            const site = h('div');
            const drawSite = () => {
                const host =
                    server?.ipAddress && server.ipAddress !== '127.0.0.1'
                        ? server.ipAddress
                        : location.hostname;
                const url = `http://${host}:${config.siteServer?.port || 4001}`;
                fill(
                    site,
                    config.siteServer?.enabled &&
                        note([
                            'The public page is at ',
                            h('a', { href: url, target: '_blank', rel: 'noopener' }, url),
                        ])
                );
            };
            drawSite();
            const mine = await settings(topic, {
                save: async (change, keys, draft) => {
                    const newPort = keys.includes('serverPort');
                    const again = keys.some(
                        key => topic.fields.find(one => one.key === key).restart
                    );
                    if (
                        again &&
                        !(await confirm({
                            title: 'Save and restart?',
                            text: newPort
                                ? `Posterrama continues on port ${draft.serverPort}. Screens that use the old address have to be opened again at the new one.`
                                : 'This takes effect after a restart of a few seconds.',
                            yes: 'Save and restart',
                        }))
                    ) {
                        const stopped = new Error('');
                        stopped.silent = true;
                        throw stopped;
                    }
                    await saveSettings(
                        change,
                        newPort ? { SERVER_PORT: String(draft.serverPort) } : {}
                    );
                    if (!again) return;
                    await restart({
                        text: newPort
                            ? `Posterrama continues on port ${draft.serverPort}.`
                            : undefined,
                        // Behind a proxy or a mapped port the address stays the same
                        port:
                            newPort && location.port === String(before)
                                ? draft.serverPort
                                : undefined,
                    });
                },
            });
            fill(box, site, mine.node, mine.bar);
        },

        async home(box, topic) {
            const { config } = await loadSettings(true);
            const stored = !!(
                config.mqtt?.broker?.passwordSet ??
                config.mqtt?.broker?.hasPassword ??
                config.mqtt?.broker?.password
            );
            const state = h('div');
            const drawState = async () => {
                const now = await get('/api/admin/mqtt/status').catch(error => ({
                    enabled: true,
                    message: error.message,
                }));
                if (!now.enabled) return fill(state);
                fill(
                    state,
                    note(
                        now.connected
                            ? `Connected${now.broker?.host ? ` to ${now.broker.host}` : ''}. ${plural(now.devices_published || 0, 'screen')} shared with Home Assistant.`
                            : now.message || now.lastError || 'Not connected to the broker yet.',
                        {
                            kind: now.connected ? '' : 'warn',
                            action:
                                now.connected &&
                                now.discovery?.enabled !== false &&
                                button('Send again', {
                                    small: true,
                                    title: 'Announces all screens to Home Assistant again',
                                    onClick: async () => {
                                        const answer = await post('/api/admin/mqtt/republish');
                                        if (answer?.failCount)
                                            warn(
                                                `${answer.failCount} of ${plural(answer.totalDevices, 'screen')} could not be announced`
                                            );
                                        else toast('All screens are announced again');
                                    },
                                }),
                        }
                    )
                );
            };
            const mine = await settings(topic, {
                secrets: { 'mqtt.broker.password': stored },
                save: async (change, keys, draft) => {
                    if (draft.mqtt.enabled && !draft.mqtt.broker.host)
                        throw new Error(
                            'Type the address of the broker, or turn the connection off'
                        );
                    // Without a username a stored password has no use
                    if (keys.includes('mqtt.broker.username') && !draft.mqtt.broker.username)
                        setPath(change, 'mqtt.broker.password', '');
                    await saveSettings(change);
                    await post('/api/admin/mqtt/reconnect').catch(() => {});
                },
                after: async () => {
                    tools();
                    setTimeout(drawState, 1500);
                },
            });
            const extra = h('div');
            const tools = () =>
                fill(
                    extra,
                    mine.value('mqtt.enabled') &&
                        h(
                            'div',
                            { class: 'group' },
                            button('Try the connection', {
                                icon: 'check',
                                onClick: async () => {
                                    const broker = {};
                                    for (const key of ['host', 'port', 'username', 'password'])
                                        broker[key] = mine.value(`mqtt.broker.${key}`);
                                    const answer = await post('/api/admin/mqtt/test-connection', {
                                        broker,
                                    });
                                    if (answer?.success === false) throw new Error(answer.message);
                                    toast(answer?.message || 'The broker answers');
                                },
                            }),
                            button('Make a dashboard', { icon: 'copy', onClick: makeDashboard })
                        )
                );
            mine.node.addEventListener('click', () => setTimeout(tools));
            tools();
            fill(box, state, mine.node, extra, mine.bar);
            drawState();
            const timer = setInterval(() => !document.hidden && drawState(), 10000);
            stop.push(() => clearInterval(timer));
        },

        logs: report(logs),
        performance: report(performance),
        pictures: report(pictures),

        // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
        async 'front-row'(box) {
            stop.push(await frontRow(box, app));
        },
        // <<< Front Row

        async storage(box, topic) {
            const mine = await settings(topic);
            const facts = h('dl', { class: 'facts even' });
            const draw = async () => {
                const now = await get('/api/admin/cache-stats');
                fill(
                    facts,
                    fact('Copies of posters', bytes(now.diskUsage?.imageCache)),
                    fact('Log files', bytes(now.diskUsage?.logFiles)),
                    fact('Free on the disk', bytes(now.diskFreeBytes)),
                    fact(
                        'Answered from a copy',
                        `${Math.round(now.cachePerformance?.combinedHitRatio || 0)}%`
                    )
                );
            };
            await draw();
            fill(
                box,
                mine.node,
                mine.bar,
                block(
                    'Do it now',
                    row(
                        'Read the library again',
                        'Looks for new and removed titles in all sources',
                        button('Read again', {
                            onClick: async () => {
                                sayOutcome(await post('/api/admin/refresh-media'));
                            },
                        })
                    ),
                    row(
                        'Clean up',
                        'Removes copies that are old or above the limit',
                        button('Clean up', {
                            onClick: async () => {
                                const answer = await post('/api/admin/cleanup-cache');
                                toast(answer?.message || 'Cleaned up');
                                await draw();
                            },
                        })
                    ),
                    row(
                        'Remove all copies of posters',
                        'They are fetched again when a screen needs them',
                        button('Remove all', {
                            onClick: async () => {
                                const sure = await confirm({
                                    title: 'Remove all copies of posters?',
                                    text: 'Screens can be slower for a while. Your own files stay.',
                                    yes: 'Remove all',
                                    danger: true,
                                });
                                if (!sure) return;
                                const answer = await post('/api/admin/clear-image-cache');
                                toast(answer?.message || 'All copies are removed');
                                await draw();
                            },
                        })
                    ),
                    row(
                        'See what is stored',
                        'All copies of posters on the disk',
                        h('a', { class: 'btn', href: '#system/storage/pictures' }, 'Look')
                    )
                ),
                block('In use', facts)
            );
        },

        async backups(box, topic) {
            const schedule = await get('/api/admin/config-backups/schedule');
            form = settingsForm({
                list: topic.fields,
                stored: { backups: schedule },
                save: async draft => {
                    await post('/api/admin/config-backups/schedule', {
                        enabled: draft.backups.enabled,
                        time: draft.backups.time.slice(0, 5),
                        retention: draft.backups.retention,
                        retentionDays: draft.backups.retentionDays,
                    });
                    toast('Saved');
                },
            });
            const mine = form;
            const all = h('div');
            const draw = async () => {
                const list = await get('/api/admin/config-backups');
                fill(
                    all,
                    list.length
                        ? list.map(backup => {
                              const more = button('More', {
                                  square: true,
                                  plain: true,
                                  icon: 'more',
                                  onClick: () =>
                                      menu(more, [
                                          {
                                              label: 'Name and note',
                                              icon: 'edit',
                                              run: () => describeBackup(backup, draw),
                                          },
                                          {
                                              label: 'Remove',
                                              icon: 'trash',
                                              danger: true,
                                              run: async () => {
                                                  const sure = await confirm({
                                                      title: 'Remove this backup?',
                                                      text: `${nameOf(backup)}. This cannot be undone.`,
                                                      yes: 'Remove',
                                                      danger: true,
                                                  });
                                                  if (!sure) return;
                                                  await del(
                                                      `/api/admin/config-backups/${encodeURIComponent(backup.id)}`
                                                  );
                                                  await draw();
                                              },
                                          },
                                      ]),
                              });
                              return row(
                                  nameOf(backup),
                                  [
                                      backup.label && ago(backup.createdAt),
                                      backup.note,
                                      plural((backup.files || []).length, 'file'),
                                      bytes(backup.sizeBytes),
                                  ]
                                      .filter(Boolean)
                                      .join(', '),
                                  button('Put back', { onClick: () => putBack(backup, draw) }),
                                  more
                              );
                          })
                        : h('p', { class: 'soft' }, 'There are no backups yet.')
                );
            };
            await draw();
            fill(
                box,
                mine.node,
                mine.bar,
                block(
                    'Your backups',
                    h(
                        'div',
                        { class: 'group' },
                        button('Make a backup now', {
                            go: true,
                            icon: 'plus',
                            onClick: async () => {
                                await post('/api/admin/config-backups');
                                toast('The backup is made');
                                await draw();
                            },
                        }),
                        button('Remove old ones', {
                            icon: 'trash',
                            onClick: async () => {
                                const keep = mine.value('backups.retention');
                                const days = mine.value('backups.retentionDays');
                                const sure = await confirm({
                                    title: 'Remove old backups?',
                                    text: `The newest ${plural(keep, 'backup')} stay${keep === 1 ? 's' : ''}${days ? `, unless older than ${plural(days, 'day')}` : ''}.`,
                                    yes: 'Remove',
                                    danger: true,
                                });
                                if (!sure) return;
                                const done = await post('/api/admin/config-backups/cleanup', {
                                    keep,
                                    maxAgeDays: days,
                                });
                                toast(
                                    done?.deleted
                                        ? `${plural(done.deleted, 'backup')} removed`
                                        : 'Nothing to remove'
                                );
                                await draw();
                            },
                        })
                    ),
                    all
                )
            );
        },

        async access(box) {
            const { security } = await loadSettings(true);
            const key = h('div');
            const drawKey = async () => {
                const { hasKey } = await get('/api/admin/api-key/status');
                const make = async () => {
                    if (
                        hasKey &&
                        !(await confirm({
                            title: 'Make a new key?',
                            text: 'Programs that use the current key stop working until you give them the new one.',
                            yes: 'Make a new key',
                        }))
                    )
                        return;
                    const { apiKey } = await post('/api/admin/api-key/generate');
                    await drawKey();
                    await showKey(apiKey);
                };
                fill(
                    key,
                    row(
                        'Key for other programs',
                        hasKey
                            ? 'There is a key. Whoever has it can operate Posterrama.'
                            : 'For scripts and apps that operate Posterrama. There is no key now.',
                        hasKey &&
                            button('Show', {
                                onClick: async () =>
                                    showKey((await get('/api/admin/api-key')).apiKey),
                            }),
                        button(hasKey ? 'New key' : 'Make a key', { onClick: make }),
                        hasKey &&
                            button('Remove', {
                                onClick: async () => {
                                    const sure = await confirm({
                                        title: 'Remove the key?',
                                        text: 'Programs that use it cannot get in any more.',
                                        yes: 'Remove',
                                        danger: true,
                                    });
                                    if (!sure) return;
                                    await post('/api/admin/api-key/revoke');
                                    await drawKey();
                                    toast('The key is removed');
                                },
                            })
                    )
                );
            };
            await drawKey();
            const two = security?.is2FAEnabled;
            fill(
                box,
                h(
                    'div',
                    { class: 'rows' },
                    row(
                        'Password',
                        'You log in again after a change',
                        button('Change', { onClick: account.changePassword })
                    ),
                    row(
                        'Two-step login',
                        two
                            ? 'On: you need a code from your phone as well'
                            : 'Off: your password alone is enough',
                        button(two ? 'Turn off' : 'Set up', {
                            onClick: async () => {
                                await account.twoStep();
                                await open(Object.assign(['access'], { force: true }));
                            },
                        })
                    ),
                    row(
                        'Photo',
                        'In the corner of this page',
                        button('Change', { onClick: account.changePhoto })
                    ),
                    row(
                        'Light or dark',
                        'For the pages you operate Posterrama with',
                        button('Choose', { onClick: account.theme })
                    ),
                    key,
                    row(
                        'Log out',
                        'Your screens keep running',
                        button('Log out', { icon: 'out', onClick: account.logout })
                    )
                )
            );
        },

        async help(box) {
            const link = (label, help, href, text) =>
                row(
                    label,
                    help,
                    h(
                        'a',
                        {
                            class: 'btn',
                            href,
                            ...(/^http/.test(href) ? { target: '_blank', rel: 'noopener' } : {}),
                        },
                        text
                    )
                );
            fill(
                box,
                h(
                    'div',
                    { class: 'rows' },
                    link('Help', 'How everything works, step by step', '#help', 'Open'),
                    row(
                        'Search',
                        'Finds every setting by what it is called or does',
                        button('Search', { onClick: () => openSearch(app) })
                    ),
                    link(
                        'API for developers',
                        'For people who write programs that work with Posterrama',
                        '/api-docs',
                        'Open'
                    ),
                    link(
                        'Website',
                        'What is new, and what Posterrama can do',
                        'https://posterrama.app',
                        'Open'
                    ),
                    link(
                        'GitHub',
                        'Source code, questions and ideas',
                        'https://github.com/Posterrama/posterrama',
                        'Open'
                    ),
                    row(
                        'Report a problem',
                        'You see what is in the report before you send it',
                        button('Report', { onClick: () => account.report(app) })
                    ),
                    row(
                        'Restart Posterrama',
                        'Screens connect again by themselves',
                        button('Restart', { onClick: account.askRestart })
                    )
                )
            );
        },
    };

    await open(path);
    return {
        open,
        dirty: () => !!form?.dirty(),
        mayLeave: async () => !form || form.mayLeave(),
        leave() {
            for (const end of stop) end();
        },
    };
}

const fact = (name, value, bad) =>
    h('div', {}, h('dt', {}, name), h('dd', { class: bad ? 'warn' : '' }, value));

/** An address that goes on at its port, and not in the middle of a number, when it needs two lines */
const inPieces = address => {
    const [, start, port = ''] = /^(.*?)(:\d+)?$/.exec(address);
    return [start, h('wbr'), port];
};

const showKey = apiKey =>
    dialog({
        title: 'Key for other programs',
        body: () => [
            h(
                'p',
                {},
                'Send it along as “Authorization: Bearer …”. Keep it to yourself: it can do everything you can.'
            ),
            h('input', {
                class: 'input mono',
                readonly: true,
                value: apiKey,
                'aria-label': 'Key',
                onFocus: event => event.target.select(),
            }),
        ],
        foot: close => [
            button('Copy', { go: true, icon: 'copy', onClick: () => copy(apiKey, 'Key copied') }),
            button('Done', { onClick: () => close() }),
        ],
    });

/* ---- Backups ---- */

const FILES = {
    'config.json': 'Settings',
    'devices.json': 'Screens',
    'profiles.json': 'Profiles',
    'front-row.json': 'Front Row',
    'device-presets.json': 'Starting values for new screens',
    '.env': 'Passwords and keys',
};
const nameOf = backup =>
    backup.label ||
    `${ago(backup.createdAt)}${/-pre-restore$/.test(backup.id) ? ', before something was put back' : ''}`;

const describeBackup = (backup, done) =>
    formDialog({
        title: 'Name and note',
        content: () => [
            field(
                'Name',
                h('input', {
                    class: 'input',
                    name: 'label',
                    maxlength: 50,
                    value: backup.label || '',
                })
            ),
            field(
                'Note',
                h('textarea', {
                    class: 'input',
                    name: 'note',
                    rows: 3,
                    maxlength: 200,
                    value: backup.note || '',
                })
            ),
        ],
        submit: async form => {
            await patch(`/api/admin/config-backups/${encodeURIComponent(backup.id)}`, {
                label: form.elements.label.value.trim(),
                note: form.elements.note.value.trim(),
            });
            await done();
        },
    });

async function putBack(backup, done) {
    // The settings are what people usually want back; the rest is a choice
    const chosen = new Set(
        (backup.files || []).map(file => file.name).filter(name => name === 'config.json')
    );
    const answer = await formDialog({
        title: 'What do you want to put back?',
        yes: 'Put back',
        content: () => [
            h(
                'p',
                { class: 'soft' },
                `${nameOf(backup)}. What you have now is kept as a new backup first.`
            ),
            (backup.files || []).map(file => {
                const box = h('input', {
                    type: 'checkbox',
                    checked: chosen.has(file.name),
                    onChange: () =>
                        box.checked ? chosen.add(file.name) : chosen.delete(file.name),
                });
                return h(
                    'label',
                    { class: 'check' },
                    box,
                    h(
                        'span',
                        {},
                        FILES[file.name] || file.name,
                        h('span', { class: 'soft small' }, ` ${file.name}`)
                    )
                );
            }),
        ],
        submit: async () => {
            if (!chosen.size) throw new Error('Choose at least one part');
            let again = false;
            for (const file of chosen) {
                const result = await post('/api/admin/config-backups/restore', {
                    backupId: backup.id,
                    file,
                });
                again ||= !!result?.restartRequired;
            }
            return { again };
        },
    });
    if (!answer) return;
    await done();
    if (!answer.again) {
        toast('Put back');
        return;
    }
    const now = await confirm({
        title: 'Restart to finish?',
        text: 'It is put back. Part of it only takes effect after a restart.',
        yes: 'Restart now',
        no: 'Later',
    });
    if (now) await restart();
}

/* ---- Home Assistant ---- */

const ALL = 'all';

async function makeDashboard() {
    const screens = await get('/api/devices');
    if (!screens.length) return warn('There are no screens yet to make a dashboard for');
    let yaml = '';
    const text = h('pre', { class: 'mono pre' });
    let chosen = screens.length > 1 ? ALL : screens[0].id;
    let style = 'posters';
    const make = async () => {
        const answer = await post('/api/admin/mqtt/generate-dashboard', {
            deviceIds: chosen === ALL ? screens.map(one => one.id) : [chosen],
            style,
        });
        if (answer?.success === false) throw new Error(answer.message);
        yaml = answer.yaml;
        text.textContent = yaml;
    };
    await make();
    const again = async box => {
        box.disabled = true;
        await busy(box, make);
        box.disabled = false;
    };
    const screen = select(
        [
            ...(screens.length > 1 ? [[ALL, 'All screens']] : []),
            ...screens.map(one => [one.id, one.name || 'Without a name']),
        ],
        chosen,
        id => {
            chosen = id;
            return again(screen);
        },
        { 'aria-label': 'Screen' }
    );
    const look = select(
        [
            ['posters', 'Posters with a cinema ticket'],
            ['controls', 'A plain list with every control'],
        ],
        style,
        one => {
            style = one;
            return again(look);
        },
        { 'aria-label': 'What it looks like' }
    );
    await dialog({
        title: 'Dashboard for Home Assistant',
        wide: true,
        body: () => [
            h(
                'p',
                {},
                'In Home Assistant: open your dashboard, choose Edit, add a section, choose “Edit in YAML” and paste this.'
            ),
            field('Screen', screen),
            field('What it looks like', look),
            text,
        ],
        foot: close => [
            button('Copy', { go: true, icon: 'copy', onClick: () => copy(yaml) }),
            button('Done', { onClick: () => close() }),
        ],
    });
}

/** In a container or as a program, the app does not replace its own files */
const asWhole = answer => !!(answer?.container || answer?.program);

/** Only the owner of the server can upgrade Node.js: that takes more rights than Posterrama has */
const newNode = ({ version, needed, installer }) => {
    const command =
        'curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | bash';
    return block(
        `Node.js ${needed} is needed soon`,
        h(
            'p',
            {},
            `Posterrama runs on Node.js ${version} here. That still works, but the next versions need Node.js ${needed}. `,
            installer
                ? 'Run this on the server. It also upgrades Node.js, and your settings, screens and posters stay:'
                : `Install Node.js ${needed} the way you installed this one. Then run this in the folder of Posterrama, and restart it:`
        ),
        h('pre', { class: 'mono pre' }, installer ? command : 'npm rebuild'),
        h(
            'div',
            { class: 'group' },
            installer
                ? button('Copy', { icon: 'copy', onClick: () => copy(command) })
                : h(
                      'a',
                      {
                          class: 'btn',
                          href: 'https://nodejs.org/en/download',
                          target: '_blank',
                          rel: 'noopener',
                      },
                      'Get Node.js'
                  )
        )
    );
};

const newProgram = ({ currentVersion }) => [
    h(
        'p',
        {},
        `You use ${currentVersion}. On the computer that runs Posterrama, click the Posterrama icon in the menu bar or the taskbar, and choose “Check for a newer version”.`
    ),
    h('p', { class: 'soft' }, 'Your settings, screens and posters stay.'),
];

/** How to update in a container, where a new version is a new image */
const newImage = ({ currentVersion }) => [
    h(
        'p',
        {},
        `You use ${currentVersion}. Posterrama runs in a container here, so a new version is a new image. In the folder with docker-compose.yml, run:`
    ),
    h('pre', { class: 'mono pre' }, 'docker compose pull\ndocker compose up -d'),
    h(
        'p',
        { class: 'soft' },
        'Your settings, screens and posters stay. Did you build the image yourself, or do you want to go back to an older version? ',
        h(
            'a',
            {
                href: 'https://github.com/Posterrama/posterrama#docker',
                target: '_blank',
                rel: 'noopener',
            },
            'Read how'
        )
    ),
];

/** The few marks that release notes use, as elements: nothing in them can become code */
export function markdown(text) {
    const inline = line => {
        const parts = [];
        const pattern = /\*\*(.+?)\*\*|`(.+?)`|\[(.+?)\]\((https?:[^)\s]+)\)/g;
        let from = 0;
        for (const found of line.matchAll(pattern)) {
            parts.push(line.slice(from, found.index));
            from = found.index + found[0].length;
            if (found[1]) parts.push(h('b', {}, found[1]));
            else if (found[2]) parts.push(h('code', { class: 'mono' }, found[2]));
            else
                parts.push(h('a', { href: found[4], target: '_blank', rel: 'noopener' }, found[3]));
        }
        return [...parts, line.slice(from)];
    };
    const node = h('div', { class: 'text' });
    let list;
    for (const raw of String(text || '').split(/\r?\n/)) {
        const line = raw.trim();
        const item = /^[-*]\s+(.*)/.exec(line);
        const head = /^#{1,6}\s+(.*)/.exec(line);
        if (item) {
            if (!list) node.append((list = h('ul')));
            list.append(h('li', {}, inline(item[1])));
            continue;
        }
        list = undefined;
        if (head) node.append(h('h4', {}, inline(head[1])));
        else if (line) node.append(h('p', {}, inline(line)));
    }
    return node;
}
