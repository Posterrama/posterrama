# Documentation Index

This folder contains Posterrama’s developer documentation.

## Start here

- **Testing & quality:** `TESTING.md`
- **Scripts overview:** `SCRIPTS-OVERVIEW.md`
- **Deployment:** `DEPLOYMENT-GUIDE.md`
- **The program for Mac and Windows, for users:** `DESKTOP-APP.md`; for developers: `../desktop/README.md`
- **OpenAPI workflow:** `OPENAPI-WORKFLOW.md`
- **Running it in production:** `PRODUCTION-BUILD.md`
- **The app for TVs:** `ANDROID-TV.md`, with the code in `apps/android-tv/`
- **The help for users:** `../public/help/help.html`, one text for the admin and for posterrama.app/help (`node scripts/build-help.js`)
- **Adding a new media source:** `ADDING-A-SOURCE.md`

## Where is what

- `server.js` starts, connects and stops the parts
- `routes/`: the pages and the API. Most files export a function that gets what it needs, such as the settings and the logger
- `sources/`: one adapter for each place titles come from. `services/` asks Plex, Jellyfin / Emby, Kodi, Home Assistant and the players of a home cinema what is playing
- `lib/`: the work itself, such as collecting titles, devices, film night and MQTT
- `utils/`: shared tools, such as the log, the cache, stored files and the WebSocket connection with the screens
- `middleware/`: what happens around a request, such as logging in, limits and errors
- `config/`: reading, checking and repairing the settings
- `public/`: everything a browser gets
- `desktop/`: the program for macOS and Windows, with packages of its own

Posterrama keeps what it knows in the memory of one process and in files next to it. Run one process
for each installation.

## Frontend

- **Frontend architecture:** `FRONTEND-ARCHITECTURE.md`

## Reference

- **Performance baseline:** `PERFORMANCE-BASELINE.md`
- **OpenAPI snapshot:** `openapi-latest.json`
- **Vendor API specs:** `api-specs/`

## Experiments

- `POC/`
