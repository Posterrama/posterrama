<p align="center"><a href="https://posterrama.app/"><img src="docs/images/hero.webp" width="100%" alt="Posterrama. Turn any screen into a movie poster. A parent and child stand in front of a wall of film posters. The posters fly apart and become a lit cinema display in a hallway, a wall of small posters that keep turning over, and a television showing full-screen artwork with the time."></a></p>

<p align="center"><b>Hangs the artwork from your own film, series, music and game library on any TV, tablet or wall monitor.</b><br>
Free, open source and hosted by you.</p>

<p align="center"><a href="https://posterrama.app/#wall"><b>Try it on your wall</b></a> &nbsp;·&nbsp; <a href="#install">Install</a> &nbsp;·&nbsp; <a href="#now-showing">Now showing</a> &nbsp;·&nbsp; <a href="#what-it-does">What it does</a> &nbsp;·&nbsp; <a href="#home-assistant">Home Assistant</a> &nbsp;·&nbsp; <a href="https://posterrama.app/#questions">Questions</a></p>

<p align="center"><a href="https://github.com/Posterrama/posterrama/releases"><img alt="Version" src="https://img.shields.io/github/v/release/Posterrama/posterrama?label=version&color=blue"></a> <a href="https://github.com/Posterrama/posterrama/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Posterrama/posterrama/actions/workflows/ci.yml/badge.svg?branch=main"></a></p>

## Install

On Ubuntu, Debian, Raspberry Pi OS (64-bit), Fedora, CentOS, RHEL, Rocky Linux or AlmaLinux:

```bash
curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | bash
```

Then open `http://your-posterrama-ip:4000/admin`, connect your library and pick a mode. Every screen that opens `http://your-posterrama-ip:4000` joins in; an up-to-date web browser is all it needs. Another system? See the [manual install](#manual-install) or [Docker](#docker).

The command installs the latest [release](https://github.com/Posterrama/posterrama/releases).

## Now showing

![Cinema mode: a film foyer in your hallway. Three portrait screens: a framed poster under a lamp, a lit poster case, and a poster that fills the screen. Start a film on Plex or Jellyfin and its poster appears by itself.](docs/images/cinema.webp)

![Look closer: a poster in a black frame under a small lamp, and three lines of letters: in gold leaf, in light bulbs and as a departure board.](docs/images/details.webp)

![A look for every wall, one press. Twelve portrait screens side by side, from a lit poster case to Drive-in, Noir and Art Deco.](docs/images/looks.webp)

![Wallart mode: your whole collection, never standing still. Posters in several sizes, from edge to edge.](docs/images/wallart.webp)

![Film cards: a night for one director, with their name and their films beside full-screen artwork.](docs/images/people.webp)

![Screensaver mode: something to look at when nothing is on. A full-screen scene with the title, the year, the rating and the time.](docs/images/screensaver.webp)

![Screens: every room gets its own programme. The hallway, living room, home cinema and kitchen tablet are live, each with its own mode and poster.](docs/images/rooms.webp)

![Look: press a look and watch it change. The Look page, with the ready-made looks and the exact picture of the screen beside them.](docs/images/studio.webp)

<p align="center">These are pictures. <a href="https://posterrama.app/"><b>Walk through the real room</b></a>, change the wall and turn off the lights.</p>

## What it does

<table>
<tr><td><b>Cinema</b></td><td>One poster on a portrait screen. Four complete designs, or your own mix: five ways to frame the poster, twelve effects for the text above it, from gold leaf to a departure board, and a glow in the colours of the poster. Headers can follow the moment, from "Now Playing" to "Late Night Feature".</td></tr>
<tr><td><b>Now Playing</b></td><td>Follows what is playing on Plex, Jellyfin, Kodi or a media player in Home Assistant, and goes back to your own posters when the film ends. Also made for Kaleidescape, Zidoo and Dune HD, from what their makers and others write: nobody has tried it on a real one yet, so testers are welcome. Choose which players count, for every screen or for one.</td></tr>
<tr><td><b>Trailers and QR codes</b></td><td>Play the trailer on the screen when your media server or Radarr has one, or let visitors open it on their phone.</td></tr>
<tr><td><b>Wallart</b></td><td>Three complete designs: one film spread over the whole wall, all posters in the order of the rainbow, or a round room full of them. Or an even grid, one large poster with a crowd around it, and pages for a single director. Thirteen ways to move.</td></tr>
<tr><td><b>Music</b></td><td>Album covers from Plex, edge to edge or one artist at a time. Mix recent, popular and random albums.</td></tr>
<tr><td><b>Games</b></td><td>The covers of your retro and modern games, from RomM.</td></tr>
<tr><td><b>Screensaver</b></td><td>Full-screen scenes of your films, in landscape and portrait: with the title and the time, as wide as in the cinema, or only the time, cut out of the film.</td></tr>
<tr><td><b>Guess the film</b></td><td>A game on the screensaver: a film comes in without its name, out of focus, with a hint every few seconds. Then the picture turns sharp and the answer is there. Off, now and then, or every film.</td></tr>
<tr><td><b>Sources</b></td><td>Plex, Jellyfin, Emby and RomM. Choose the libraries, or only some collections and playlists, and filter by genre, rating or quality.</td></tr>
<tr><td><b>Coming soon</b></td><td>Films, series and albums that Radarr, Sonarr and Lidarr are waiting for, between your own posters. Cinema and the screensaver say when they come.</td></tr>
<tr><td><b>Your own artwork</b></td><td>Upload posters, backgrounds and motion posters.</td></tr>
<tr><td><b>Announcements</b></td><td>House rules, a poster for your cinema night or any other picture of your own, once every so many titles.</td></tr>
<tr><td><b>Posterpacks</b></td><td>One ZIP with the artwork and details of a film, series or game. Make them from your library, keep a themed set for Halloween, or share them. They keep working when a source is offline.</td></tr>
<tr><td><b>Screens</b></td><td>Name them, give them a profile, and restart or pause them from one page. Many screens hang together by place, and you choose a whole floor at once.</td></tr>
<tr><td><b>Live preview</b></td><td>See exactly what a screen shows, and every change while you make it. Most settings reach your screens without a restart.</td></tr>
<tr><td><b>Admin page</b></td><td>Everything in four places: Screens, Look, Library and System. In light and dark, on a computer or on your phone.</td></tr>
<tr><td><b>Screens on their side</b></td><td>Does your TV hang upright, but can it not turn the picture itself? Posterrama turns it: right, left or upside down, for every screen or only for one.</td></tr>
<tr><td><b>On and off times</b></td><td>Screens go dark at night and come back in the morning, by themselves. With other times per day, profile or screen.</td></tr>
<tr><td><b>Several screens</b></td><td>The same poster on every screensaver at the same moment, or always another poster on every screen.</td></tr>
<tr><td><b>OLED care</b></td><td>Optional burn-in protection shifts the picture by a few pixels.</td></tr>
<tr><td><b>Under the hood</b></td><td>Backups of your settings, a cache in memory and on disk, logs and metrics, and a documented API. Works behind a reverse proxy.</td></tr>
</table>

## Home Assistant

Turn on MQTT in Posterrama and point it at your broker. Home Assistant then finds every screen by itself, without any YAML. Each one gets a live poster preview, buttons and switches, and its own display settings.

- **Film night.** Turn on its switch when you dim the lights, and the screens run your evening at the cinema.
- **Nobody home.** The screens go off, and come back on when you do.
- **All day long.** Wallart by day, Cinema in the evening, something dimmer at night.

The [MQTT guide](docs/MQTT-SETUP-GUIDE.md) has the setup and examples.

## Updating

Open **System → Updates** on the admin page and press **Install**. Your settings, screens and posters stay, and the version you use now is kept so that you can go back.

You can also run the install command again. It updates Posterrama and keeps your own files. More ways are in the [deployment guide](docs/DEPLOYMENT-GUIDE.md#scenario-4-updating-by-hand).

## Mac and Windows

Posterrama is also an ordinary program with a window of its own. Download it from the [latest release](https://github.com/Posterrama/posterrama/releases/latest). [How to open it the first time, and what it can do](docs/DESKTOP-APP.md).

## On your TV

There is an app for Google TV, Android TV and Fire TV. It finds Posterrama in your house by itself, works with the remote control, and comes back by itself after a power cut. With only the remote control:

1. Install the free app **Downloader** (by AFTVnews) from the shop of your TV.
2. Open it, and type `posterrama.app/tv`.
3. Press **Download**, allow Downloader to install apps when the TV asks, and choose **Install**.

[Every step, also for Fire TV](https://posterrama.app/help/tv-app/). With a computer: get `posterrama-tv.apk` from the [release 5.3.0](https://github.com/Posterrama/posterrama/releases/tag/v5.3.0) and [install it with adb](docs/ANDROID-TV.md). Any other TV, tablet or monitor with an up-to-date browser shows Posterrama too.

## Requirements

- Linux, macOS or Windows with Node.js 22.13 or newer
- 2 GB of memory; 4 GB or more for libraries above 5,000 items
- 2 GB of storage, plus room for cached images

## Manual install

On Debian, Ubuntu or Raspberry Pi OS (64-bit):

```bash
sudo apt-get update
sudo apt-get install -y git curl build-essential
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs

git clone https://github.com/Posterrama/posterrama.git
cd posterrama
git checkout $(git describe --tags --abbrev=0 --match 'v*' --exclude '*-*')   # the latest release
npm install --omit=dev
sudo npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

The last command prints one more command. Run that too, so that Posterrama starts with the machine.

## Docker

The image is `ghcr.io/posterrama/posterrama`, for 64-bit Intel, AMD and ARM machines. Make a folder with the name `posterrama`, and put a file `docker-compose.yml` in it:

```yaml
services:
    posterrama:
        image: ghcr.io/posterrama/posterrama:latest
        container_name: posterrama
        hostname: posterrama
        restart: unless-stopped
        ports:
            - '4000:4000'
        environment:
            TZ: Etc/UTC
        volumes:
            - posterrama-data:/data

volumes:
    posterrama-data:
```

Start it in that folder with `docker compose up -d`. The [example file](docker-compose.example.yml) also shows the public page and a data folder of your own.

Your settings, screens, artwork and backups are in one volume, `/data` in the container, so a new container carries on where the old one stopped. Put your own artwork in `/data/media`, or upload it on the admin page.

Update with `docker compose pull` followed by `docker compose up -d`. The admin page tells you when there is a new version, but cannot install it in a container. **Restart** does work, because Docker starts the container again.

Staying on one version, going back, and building the image yourself are in the [deployment guide](docs/DEPLOYMENT-GUIDE.md#docker).

## Help

How to do everything, in plain words: [posterrama.app/help](https://posterrama.app/help/). The same help is in Posterrama itself, under **Help**.

## Good to know

The films in these pictures do not exist; their posters were made for Posterrama. The screens themselves are real.

Posterrama is not affiliated with Plex, Jellyfin, Emby, Kodi, Kaleidescape, Zidoo, Dune HD, RomM, Radarr, Sonarr, Lidarr or Home Assistant.

[Documentation](docs/INDEX.md) · [Contributing](CONTRIBUTING.md) · [Releases](https://github.com/Posterrama/posterrama/releases)

## Licence

[GPL 3.0 or later](LICENSE).
