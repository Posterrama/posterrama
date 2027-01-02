# Deployment Guide

## Development vs Production Modes

Posterrama supports two runtime modes controlled by `NODE_ENV` in your `.env` file:

### Development Mode (Default for Local Development)

**Configuration:**

```bash
# .env
NODE_ENV=development
```

**Behavior:**

- Serves static files from `public/`
- Live file changes without rebuild
- More developer-friendly logging/error output (recommended for local work)

**Use When:**

- Local development
- Debugging frontend issues
- Quick iterations on HTML/CSS/JS
- Testing without build overhead

### Production Mode (Default for Servers)

**Configuration:**

```bash
# .env
NODE_ENV=production
```

**Behavior:**

- Serves static files from `public/`
- Reduced logging verbosity (recommended)
- Optimized for stable long-running operation (PM2)

**Use When:**

- Production deployments
- Staging environments
- Performance testing
- Public-facing servers

---

## Deployment Workflows

### Scenario 1: Local Development → Production Server

**Developer Machine (Development):**

```bash
# 1. Set development mode in .env
# (edit the file; avoid duplicate NODE_ENV lines)
nano .env

# 2. Start server (serves from public/)
pm2 delete posterrama && pm2 start ecosystem.config.js

# 3. Make changes to public/ files
# Changes are immediately visible (no build needed)

# 4. Commit and push changes
git add -A
git commit -m "feat: Add new feature"
git push origin main
```

**Production Server (Production):**

```bash
# 1. Ensure production mode in .env
grep NODE_ENV .env
# Should show: NODE_ENV=production

# 2. Get the latest release. "git pull" stops when an update from the admin panel has replaced files;
#    this does not. It undoes changes to the code, and leaves settings and media alone.
git fetch --tags origin && git checkout --force $(git describe --tags --abbrev=0 --match 'v*' --exclude '*-*' origin/main)
npm install --omit=dev

# 3. Restart server
pm2 delete posterrama && pm2 start ecosystem.config.js
```

### Scenario 2: Using Deployment Script

**Automated deployment helper:**

```bash
# Production server only
./scripts/deploy-production.sh
```

This script:

1. Stops and deletes the PM2 process (if running)
2. Starts Posterrama via `ecosystem.config.js` (which loads `.env`)
3. Saves PM2 configuration

### Scenario 3: CI/CD Pipeline

**Example GitHub Actions workflow:**

```yaml
name: Deploy to Production

on:
    push:
        branches: [main]

jobs:
    deploy:
        runs-on: ubuntu-latest
        steps:
            - name: Deploy to server
              run: |
                  ssh user@server << 'EOF'
                  cd /var/www/posterrama
                  git fetch origin && git checkout --force origin/main
                  npm install --omit=dev
                  pm2 delete posterrama
                  pm2 start ecosystem.config.js
                  pm2 save
                  EOF
```

### Scenario 4: Updating by Hand

**Run the installer again.** It goes to the latest release, keeps your settings and media, upgrades
Node.js when that is needed, and works after an update from the admin panel, also a failed one:

```bash
curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | sudo bash
```

- When GitHub cannot be reached it stops, and Posterrama keeps running as it was.
- Installers up to 4.6.1 took the newest code instead of the latest release. A machine with something newer
  than the latest release keeps it, and joins in again at the next release.
- Changes that you made in the program itself are replaced. The installer keeps them in a git branch and
  tells you its name, such as `before-v4.6.1-20270101-120000`.

**A specific version, or an installation without git:**

```bash
sudo bash scripts/manual-update.sh [version]
```

This script:

1. Downloads the given version, or the latest one. It stops when it cannot find out which that is.
2. Checks that this machine has a Node.js that the version runs on, and installs its packages in a
   folder of its own. When one of these fails, nothing has changed.
3. Backs up configuration (`config.json`, `devices.json`, `profiles.json`, `.env`)
4. Replaces the code; settings, media and caches stay where they are
5. Restarts Posterrama in the PM2 of the user that runs it

Versions of this script up to 4.5 restarted the PM2 of root, which could start a second Posterrama.
When `sudo pm2 list` shows one and `sudo -u posterrama pm2 list` does too, remove the first:
`sudo pm2 delete posterrama && sudo pm2 save`.

---

## Docker

The image is `ghcr.io/posterrama/posterrama`, for 64-bit Intel and AMD (`amd64`) and 64-bit ARM (`arm64`).
That of a new release appears some minutes after the release itself, and all of them are
[on GitHub](https://github.com/Posterrama/posterrama/pkgs/container/posterrama). The [README](../README.md#docker) has a
`docker-compose.yml` to start with. Run these commands in the folder with that file.

**Update:**

```bash
docker compose pull
docker compose up -d
```

**Choose how far updates go**, with the last part of the line `image:`

| Image                                  | Gets                       |
| -------------------------------------- | -------------------------- |
| `ghcr.io/posterrama/posterrama:latest` | Every new release          |
| `ghcr.io/posterrama/posterrama:4`      | Every release of version 4 |
| `ghcr.io/posterrama/posterrama:4.7`    | Only small fixes for 4.7   |
| `ghcr.io/posterrama/posterrama:4.7.0`  | Always this version        |

**Living Posters** of Front Row are made with a browser, which is in an image of its own. Put `-browser` behind
the name, such as `ghcr.io/posterrama/posterrama:latest-browser` or `:5.5-browser`, and run the two commands
for an update. Everything else is the same, and your data stays. It is a larger download, so without Living
Posters you do not need it. They are made with what the container may use: give it 4 GB of memory or more.

**Go back:** name the older version there, and run `docker compose up -d`. Your settings stay as they are.
An older version may not know settings that came later, so keep a copy of the data first:

```bash
docker compose cp posterrama:/data ./posterrama-copy
```

**From an image that you built yourself:** stay in the same folder, because Docker names the volume with
your data after it. In `docker-compose.yml`, replace `build: .` and `image: posterrama` by
`image: ghcr.io/posterrama/posterrama:latest`, and leave the rest as it is. Then run the two commands for an
update. Your settings, screens and media are still there.

**Build it yourself:**

```bash
git clone https://github.com/Posterrama/posterrama.git
cd posterrama
git checkout $(git describe --tags --abbrev=0 --match 'v*' --exclude '*-*')   # the latest release
cp docker-compose.example.yml docker-compose.yml
```

In `docker-compose.yml`, put a `#` before the line `image:` and remove the one before `build: .`. Then run
`docker compose up -d --build`. For one with a browser, run `docker compose build --build-arg WITH_BROWSER=true`
first, and then `docker compose up -d`. To update:

```bash
git fetch --tags origin
git checkout $(git describe --tags --abbrev=0 --match 'v*' --exclude '*-*' origin/main)
docker compose up -d --build
```

---

## Configuration Best Practices

### 1. `.env` File Management

**Development `.env`:**

```bash
NODE_ENV=development
DEBUG=true
SERVER_PORT=4000
PLEX_TOKEN=your_token_here
```

**Production `.env` (on server):**

```bash
NODE_ENV=production
DEBUG=false
SERVER_PORT=4000
PLEX_TOKEN=your_token_here
```

**Important:** `.env` is gitignored! Each environment has its own `.env`.

**Another folder for your files:** settings, screens, media, backups, caches and logs are in the folder of
the app. Start Posterrama with the environment variable `POSTERRAMA_DATA_DIR=/some/folder` to keep them
elsewhere, as the Docker image does. It has no effect in `.env`, because that file is in the folder too.

**An installation that may not replace its own files:** the program for macOS and Windows starts
Posterrama with the environment variable `POSTERRAMA_IN_PROGRAM=true`, and the Docker image with
`POSTERRAMA_IN_CONTAINER=true`. The updater then refuses to install or go back to another version, and the
admin explains how a new version gets there. With `POSTERRAMA_IN_PROGRAM` the server also stops in an
orderly way when the process that started it sends the message `stop` or is gone.

### 2. Version Control Strategy

**Commit to Git:**

- `public/` (served as-is)
- `server.js`
- `ecosystem.config.js` (PM2 config)
- `config.example.env` (template)

**Never commit:** `.env`, `config.json`, `devices.json` and `profiles.json`. They hold your secrets and
settings, and are in `.gitignore`.

### 3. Multiple Developers

**Shared Development:**

```bash
# Each developer runs their own .env with NODE_ENV=development
# No build conflicts, immediate file changes

# Developer A
cd /var/www/posterrama
echo "NODE_ENV=development" > .env
pm2 start ecosystem.config.js

# Developer B (different machine)
cd /var/www/posterrama
echo "NODE_ENV=development" > .env
pm2 start ecosystem.config.js
```

### 4. Settings That Are Only in `config.json`

Most settings are in the admin panel. A few filters for a media server are not: add them to that server
in `mediaServers` and restart Posterrama.

| Server   | Setting                            | Shows only                                      |
| -------- | ---------------------------------- | ----------------------------------------------- |
| Jellyfin | `ratingFilters.minCommunityRating` | Titles with this community rating or more, 0-10 |
| RomM     | `filters.favouritesOnly`           | Your favourite games                            |
| RomM     | `filters.playableOnly`             | Games that RomM can play in the browser         |
| RomM     | `filters.excludeUnidentified`      | Games that RomM has recognised                  |

```json
{ "name": "RomM", "type": "romm", "filters": { "favouritesOnly": true } }
```

Titles without a community rating stay.

---

### 5. With or Without a Reverse Proxy

A reverse proxy tells Posterrama which address a visitor has. By default Posterrama believes any
proxy on the same machine or on a private network, so that the usual setups work without a setting.
Say in `.env` what your own setup is, because somebody on your network can also pretend to be a proxy:

```bash
# No proxy in front of Posterrama
TRUST_PROXY=false

# A proxy on another machine: its address
TRUST_PROXY=192.168.1.5
```

This matters for the limits on wrong passwords, and for the addresses that need no pairing under
Screens. Never open port 4000 of Posterrama to the internet. Use a proxy with `https://`, or a VPN.

## Memory

`ecosystem.config.js` picks the limits from the memory of the machine:

| Memory         | Node.js heap | PM2 restarts above |
| -------------- | -----------: | -----------------: |
| 1 GB           |       512 MB |             850 MB |
| 2 GB           |      1024 MB |            1536 MB |
| 4 GB           |      2048 MB |            3072 MB |
| 8 GB and above |      4096 MB |            6144 MB |

For another heap size, set `NODE_OPTIONS=--max-old-space-size=3000` in `.env`. An installation from
4.5 or older keeps its old limits until you run the installer again, or
`pm2 delete posterrama && pm2 start ecosystem.config.js && pm2 save` as the user that runs it.

---

## Troubleshooting

### Repair sudo, su and passwd

Up to version 4.5 the installer could change the permissions of every program in `/usr/bin` when it ran
as root. Commands such as `sudo`, `su`, `passwd` and `mount` then stop working for normal users
(`sudo: /usr/bin/sudo must be owned by uid 0 and have the setuid bit set`). Posterrama itself keeps
running.

**Run the installer again as root.** It sees that these permissions are gone, and puts them back as your
distribution made them:

```bash
curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | bash
```

`sudo` does not work now, so log in as root on the machine itself or over SSH; on Proxmox,
`pct enter <container id>` on the host does it. Without a root password, use the recovery mode of your
distribution. When only one of these commands misses its permission, the installer leaves it alone: that
can be a choice of yours.

**By hand, without updating Posterrama:**

Check first. Healthy lines start with `-rws`; `-rwx` means the permission is gone:

```bash
ls -l /usr/bin/sudo /usr/bin/su /usr/bin/passwd
```

**Debian, Ubuntu and Raspberry Pi OS.** Look up which installed packages these programs belong to, and
install those again. Look at the list before you confirm:

```bash
packages=$(for name in sudo su passwd chsh chfn gpasswd newgrp chage expiry mount umount \
    crontab ssh-agent pkexec fusermount fusermount3 newuidmap newgidmap at write wall \
    dotlockfile locate plocate mlocate screen; do
    dpkg -S "/usr/bin/$name" "/bin/$name" 2>/dev/null
done | grep -v '^diversion' | cut -d: -f1 | sort -u)
echo $packages
apt-get install --reinstall $packages
```

**Fedora, CentOS, RHEL, Rocky Linux and AlmaLinux.** RPM can put the permissions back without a download:

```bash
packages=$(for name in sudo su passwd chsh chfn gpasswd newgrp chage mount umount \
    crontab pkexec fusermount fusermount3 newuidmap newgidmap at write \
    unix_chkpwd pam_timestamp_check locate screen; do
    test -e "/usr/bin/$name" && rpm -qf --qf '%{NAME}\n' "/usr/bin/$name"
done | sort -u)
echo $packages
rpm --setperms $packages
```

Messages about manuals that do not exist are harmless.

Then run the `ls` command again, and try `sudo` as a normal user. Other programs with a special
permission, which you installed yourself, need the same treatment.

### Core dumps are off for the whole machine

Up to version 4.5 the installer also switched off core dumps for every program. To undo that, remove the
lines `* soft core 0` and `* hard core 0` from `/etc/security/limits.conf` and
`kernel.core_pattern=|/bin/false` from `/etc/sysctl.conf`, and restart the machine.

### Server Serves Wrong Directory

**Check which folder is served:**

```bash
pm2 logs posterrama --lines 1000 --nostream | grep "Static files"
# Written at every start. Should show:
# [Server] Static files served from: /var/www/posterrama/public
```

**Verify NODE_ENV:**

```bash
pm2 env 0 | grep NODE_ENV
# Should show: NODE_ENV: production (or development)
```

**Fix wrong mode:**

```bash
# Edit .env
nano .env
# Set: NODE_ENV=production (or development)

# Force reload .env
pm2 delete posterrama
pm2 start ecosystem.config.js
```

### Development Mode Changes Not Visible

**Symptoms:**

- Edit a file in `public/`
- Refresh browser
- No changes visible

**Solutions:**

1. Clear browser cache (Ctrl+Shift+R)

2. Check file was saved:

```bash
ls -lh public/admin.html
# Verify timestamp is recent
```

---

## Quick Reference

| Task                  | Command                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| Check current mode    | `pm2 env 0 \| grep NODE_ENV`                                                                    |
| Switch to development | Edit `.env` → `NODE_ENV=development` → `pm2 delete posterrama && pm2 start ecosystem.config.js` |
| Switch to production  | Edit `.env` → `NODE_ENV=production` → `pm2 delete posterrama && pm2 start ecosystem.config.js`  |
| Deploy to production  | `./scripts/deploy-production.sh`                                                                |
| View server logs      | `pm2 logs posterrama`                                                                           |
| Check PM2 env vars    | `pm2 env 0`                                                                                     |

---

## Summary

**Development:**

- Set `NODE_ENV=development` in `.env`
- Serves from `public/` (no build)
- Instant file changes

    **Production:**

- Set `NODE_ENV=production` in `.env`
- Serves from `public/`

    **Workflow:**

1. Develop locally with `NODE_ENV=development`
2. Commit and push changes
3. Production server pulls and restarts
4. Assets are served directly from `public/`

No frontend build step is required.

---

**Last updated:** December 28, 2026
