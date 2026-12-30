# The program for macOS and Windows

Electron with an icon in the menu bar or the tray, that runs the ordinary server of Posterrama as a process
of its own. For users there is [docs/DESKTOP-APP.md](../docs/DESKTOP-APP.md).

## How it works

- `src/main.js`: the icon, the menu, the questions, and starting and ending everything.
- `src/server-keeper.js`: starts the server, brings it back, and gives up after five failures in a row.
- `src/admin-window.js`: the window with the admin; what it decides without a screen is in `src/window-rules.js`.
- `src/posters.js`: the windows with posters.
- `src/take-over.js`: takes over settings with `utils/configBackup.js` of the server, in a process of its own.
- `src/updates.js`: newer versions of the program, with electron-updater.
- The other files in `src` are small and need no window. Their tests are in `__tests__/desktop`.

The server runs in the Node.js of Electron (`ELECTRON_RUN_AS_NODE`), with `POSTERRAMA_DATA_DIR` for the
folder of the user and `POSTERRAMA_IN_PROGRAM=true`. That second one turns off the updater of the server,
because the files of a signed program may not change. The server stops when it gets the message `stop`, and
also when the program itself is suddenly gone.

`POSTERRAMA_PROGRAM_DIR` moves all files of the program to another folder, to try something without touching
your own Posterrama. With `POSTERRAMA_PROGRAM_QUIET=true` no window, question or browser page appears: they are
written in `Data/logs/program.log`, and a question gets the answer that changes nothing. Use both in tests.

## Try it and build it

```bash
cd desktop
npm ci
npm start           # from the source, with files in "Posterrama development"
npm run build:mac   # on a Mac
npm run build:win   # on Windows
```

Both builds look whether every package of the server is in the program. On the system that it is for, they then
open it once and set it up: a program that does not start fails the build.

The files end up in `dist/out`. The program has the version of the `package.json` in the main folder. A folder
in iCloud marks files in a way that macOS refuses to sign; then build elsewhere with
`POSTERRAMA_BUILD_DIR=/some/folder`.

`desktop/` is not in the Docker image, nor in the archives that installations are updated from.

## The workflow

`.github/workflows/desktop.yml` builds both, and keeps the files with the run for two weeks. A new release on
GitHub gets them by itself, a few minutes after it is published: the programs, and the `latest*.yml` and
`.blockmap` files with which a program finds a newer version. The tag has to be the version in `package.json`.
Did it go wrong? Choose **Re-run jobs** in that run; files that are there already are replaced.

**Never attach a `.zip` to a release.** Servers up to version 5.0.0 take the first zip of a release for their own
update, and would get the program for the Mac. Without a signature the build makes no zip. Before the first signed
release, ask whether servers of 5.0.0 and older are still around.

## When the project gets another name or owner

Servers and the installer follow GitHub to the new address since version 5.1.0; servers only when the number of the
repository is the same (`repositoryId` in `utils/github.js`). Give people time to install that version first. Then:

- never make a new project under the old name: GitHub stops forwarding at once;
- Docker images are not known to forward: say in the release that `docker-compose.yml` needs the new name;
- change the names in `install.sh`, `scripts/manual-update.sh`, `utils/updater.js`, `desktop/`, the workflows, the
  README and the website, and the `CNAME` rules of the domain when the owner changes.

## Signing

Without secrets everything is built unsigned. Then macOS and Windows warn people who download it, and on a Mac
the program cannot install a newer version by itself: it opens the download page.

Make an environment `desktop-signing` in the settings of the repository, only for the branch `main` and with
yourself as reviewer. Put this in it, and start the workflow by hand with **Sign the files**:

| Secret                     | What                                                        |
| -------------------------- | ----------------------------------------------------------- |
| `MAC_CERTIFICATE`          | Developer ID Application certificate (`.p12`), in base64    |
| `MAC_CERTIFICATE_PASSWORD` | The password of that file                                   |
| `APPLE_API_KEY`            | The contents of the `.p8` key of App Store Connect          |
| `APPLE_API_KEY_ID`         | The ID of that key                                          |
| `APPLE_API_ISSUER`         | The issuer ID of App Store Connect                          |
| `AZURE_TENANT_ID`          | Of the app registration that may sign with Artifact Signing |
| `AZURE_CLIENT_ID`          | Idem                                                        |
| `AZURE_CLIENT_SECRET`      | Idem                                                        |

| Variable                  | What                                          |
| ------------------------- | --------------------------------------------- |
| `AZURE_SIGNING_ENDPOINT`  | Such as `https://weu.codesigning.azure.net/`  |
| `AZURE_SIGNING_ACCOUNT`   | Name of the signing account                   |
| `AZURE_SIGNING_PROFILE`   | Name of the certificate profile               |
| `AZURE_SIGNING_PUBLISHER` | The name in the certificate, exactly the same |

The first signed version cannot be reached from an unsigned one on a Mac: people download that one once.
