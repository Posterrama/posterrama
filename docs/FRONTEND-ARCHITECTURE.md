# Frontend architecture

Everything a browser gets is in `public/`. There is no framework and no build step: what is in the folder is what is sent.
Pages get a version behind their own files (`?v=`), so a browser never mixes an old page with new code.

## The parts

| Part               | Files                                                                                            | What it is                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Shared look        | `app.css`, `theme.js`, `fonts/`                                                                  | Colours, letters, buttons and fields; light and dark                        |
| Admin              | `admin.html`, `admin-ui/`                                                                        | Screens, Look, Library and System                                           |
| Before the admin   | `login.html`, `2fa-verify.html`, `setup.html`, `index.html`, `error.html`, `no-media.html`       | Small pages with `entry.css` and `entry.js`                                 |
| Screensaver        | `screensaver.html`, `screensaver-bootstrap.js`, `screensaver/`                                   | One title at a time over its artwork                                        |
| Wallart            | `wallart.html`, `wallart/`                                                                       | A wall of posters, music or games                                           |
| Cinema             | `cinema.html`, `cinema/`                                                                         | One poster, with what surrounds it                                          |
| Shared by displays | `turn.js`, `core.js`, `device-mgmt.js`, `mode-redirect.js`, `burn-in-prevention.js`, `style.css` | Turning the picture, settings, being operated from the admin, changing mode |
| On and off times   | `display-schedule.js`                                                                            | When a display is dark, by the clock or by hand                             |
| Presentation card  | `promo/`                                                                                         | The card over the posters on the public page (`siteServer`)                 |
| Service worker     | `sw.js`                                                                                          | Lets a screen keep its last pages when the server is away                   |

`style.css` is for the screensaver and wallart; cinema only uses `cinema/cinema-display.css`. Neither is used by the admin.

### On and off times

`display-schedule.js` is the first script of every display page, before any style, so a screen that reloads at night never shows a poster. It keeps `displaySchedule` in the browser and goes by its own clock, also when the server is away. A new part of a display follows it with two rules:

- Wait for `PosterramaPower.whenOn()` before the first poster is fetched.
- Do nothing in a timer while `window.__posterramaPoweredOff` is true. The event `posterrama:power` tells when that changes.

`displaySchedule` can be in `config.json`, in a profile and in the settings of one screen. The most specific one counts per value, but `days` is always replaced as a whole.

```json
"displaySchedule": {
    "enabled": true,
    "on": "08:00",
    "off": "23:00",
    "days": { "fri": { "off": "01:00" }, "sun": { "allDayOff": true } }
}
```

An evening that ends after midnight belongs to the day on which it starts. The same time for on and off means day and night on. The times are in `clockTimezone`; with `auto` that is the time zone of the screen.

### The same or different posters

`syncEnabled` is `false` (each screen on its own), `true` (screensavers change to the same poster at the same moment, on a sign of the server) or `"different"` (no two screens with the same poster). It can be in `config.json` and in a profile.

With `"different"` every screen still chooses for itself, with `PosterramaCore.apart`. The titles are divided over the screens by the clock, so a screen without a connection goes on with its own. With the heartbeat a screen tells what it shows, and `lib/other-screens.js` tells the others at once. With too few titles the same poster is allowed: a screen never waits. A page that shows one title at a time takes part like this:

- `await apart.ready()` before the first poster. It takes at most 1.5 seconds.
- `apart.join({ stays, every, next })` once, so that the page can be asked for another title.
- `apart.pick(items, start, step)` for the place of the next title, and `apart.claim(item)` as soon as it is chosen.

A screen that is not in the list of screens goes its own way.

### Guess the film

`guessTheFilm` is `"off"`, `"sometimes"` (one in four titles) or `"always"`. When it is on, `screensaver.js` loads `screensaver/guess.js` and `guess.css`; without them, or when something goes wrong, titles come in as usual.

- **Which titles.** Films and series with a scene of their own and at least two hints: tagline, year and genre, director, actors. Not games, own posters and titles that are still to come. Back to an earlier title shows it with its name.
- **No early answer.** A hint with a word of the title in it, a part of one or another form of it, is left out. The title, logo and poster are only put in the page at the answer.
- **Time.** The hints and the answer follow from how long the title is on the screen. The answer has at least 40% of it. With little time there are fewer hints. A pause stops the clock of the game, and after it the same title goes on.
- **The scene.** The blurred pictures are made once, before the title comes in, from a small version of about 300 pixels wide. They lie in the layer that has the sharp picture and only fade, so there is no filter that a TV has to calculate for every frame.
- **Together.** Screens that change at the same moment play the same title: with `"sometimes"` every fourth step of the clock.

## The admin

`admin-ui/` holds native ES modules, loaded by `app.js`.

| Module                                 | What it does                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| `app.js`                               | Navigation (`#screens`, `#look/...`), the account menu, live updates           |
| `ui.js`                                | Making elements, buttons, dialogs, menus and messages                          |
| `api.js`                               | Every request to the server, and plain words when one fails                    |
| `controls.js`                          | Lists, sliders, numbers, times and colours: no control is drawn by the browser |
| `fields.js`, `form.js`                 | Drawing settings from a list, and saving or undoing them                       |
| `look-settings.js`                     | Every setting for how screens look, with the ready-made looks                  |
| `system-settings.js`                   | Every setting of the installation itself                                       |
| `look.js`                              | The Look page with the live preview and profiles                               |
| `screens.js`, `screen-tools.js`        | The wall of screens, and everything you can do with one                        |
| `times.js`                             | On and off times: for all screens, a profile or one screen                     |
| `together.js`                          | The same or different posters: for all screens or a profile                    |
| `library.js`, `sources.js`, `local.js` | All titles, the media servers and your own files                               |
| `own-posters.js`, `uploads.js`         | Announcements between the titles; dropping and sending files                   |
| `system.js`, `reports.js`              | The System page; log, performance and stored pictures                          |
| `search.js`, `notices.js`              | Search through settings and titles; what needs attention                       |
| `account.js`                           | Password, two-step login, photo, light or dark                                 |

Rules that keep it working:

- **No module imports `app.js`.** It is loaded with a version behind it, so an import would load it a second time. Pages get `app` as an argument.
- **Text goes through `h()`**, which makes text nodes. Nothing from outside is ever used as HTML.
- **A page with a live connection closes it** when you leave the page. A browser allows six connections to one address.

### Adding a setting

1. Add it to `config.schema.json`, with its default.
2. Add one line to `look-settings.js` or `system-settings.js`:

    ```js
    {
        key: 'wallartMode.refreshRate',   // where it is in config.json
        label: 'How often a poster changes',
        type: 'range',                    // switch, choice, select, multi, range, number, text, color
        min: 1,
        max: 10,
        def: 4,                           // the same as in the schema
        when: v => v('wallartMode.layoutVariant') !== 'filmCards',
    }
    ```

The page, the search, undo, saving and profiles follow from that line. `__tests__/public/admin-ui.test.js` fails when a setting
has no place in the admin, does not exist in the schema, or allows a value that the server refuses.

### The live preview

The Look page shows the real display page in a frame (`/wallart?preview=1`). Every change is sent to it as a message; the
display applies it as if it came from the server. Nothing is saved until Save is pressed, and other screens do not notice.
A setting that the preview does not follow is a fault in the display page, not in the admin.

## The displays

Each display reads `/get-config` with its own identity, so settings for one screen or its profile are already in the answer,
and `/get-media` for the titles. `device-mgmt.js` registers the screen, reports what it shows and receives commands over a
WebSocket. When the mode changes, `core.js` and `mode-redirect.js` bring the screen to the other page.

`displayRotation` turns the picture for a screen that hangs on its side. `turn.js` is the first script of every display page:
on a turned screen it puts the page in one frame of the other shape and turns that frame, and nothing else runs around it. So
the page measures an upright window by itself, and needs no code for it. The angle is kept in the browser, because the page has
to turn before it can ask the server. Previews in the admin are not turned; they get the shape of the screen as it hangs.

Own posters (`ownPosters`, Announcements in the admin) are pictures in the folder `own` of the media folder. They are not in
`/get-media`, so they are never counted or filtered as titles. `/get-config` names them, and each page asks `core.js` when it is
about to show another title: `nextOwnPoster()`, or `ownPosterForWall()` for a tile. Film and artist cards do not show them.

Film night (`filmNight`, under Screens in the admin) is an evening on the chosen screens. `lib/film-night.js` calculates which
step it is and what a screen shows in it, and `lib/film-night-runner.js` keeps the time. `/get-config` puts that over the
settings of those screens in its answer; nothing of it is stored with them. After a restart the evening goes on in the same step. Scenes and scripts of Home Assistant can go along with the film
(`filmNight.lights`); the evening keeps which one is on, so a restart does not turn it on again. The screens hear `config-updated` when a step
begins, and load their page again when an evening begins or ends (`followFilmNight()` in `core.js`).

A screen that nobody connected yet shows a window with a code. Someone who is logged in scans it and the screen is added.

## Look and words

- Colours, letters and spacing come from the variables at the top of `app.css`. Do not write a colour anywhere else in the admin.
- League Gothic for headings, Archivo for everything else. Both are in `fonts/`; the admin works without internet.
- Say what a setting does for the person who looks at the wall, not how it is called in the code.

## Trying it

```bash
npm start            # http://localhost:4000 and /admin
npx jest __tests__/public
npm run lint
```
