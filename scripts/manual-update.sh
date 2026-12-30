#!/bin/bash
#
# Manual Update Script for Posterrama
# Use this script when automatic updates fail or for troubleshooting
#
# Usage: sudo bash scripts/manual-update.sh [version]
#   If no version is specified, uses latest release
#   POSTERRAMA_DIR=/path  updates an installation in another folder
#

set -eo pipefail  # Exit on error, also halfway a pipeline

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

REPOSITORY="https://github.com/Posterrama/posterrama"

fail() {
    echo -e "${RED}Error: $1${NC}" >&2
    exit 1
}

# Run a command as another user, with the same PATH the installer relies on
run_as() {
    local user="$1" command="export PATH=\$PATH:/usr/local/bin:/usr/bin:/bin; $2"
    if [ "$user" = "$(id -un)" ]; then
        bash -c "$command"
    else
        su -s /bin/bash - "$user" -c "$command"
    fi
}

# Whether the PM2 of this user is running and has Posterrama. Never ask a PM2 that is not running:
# that starts a second one.
pm2_has_posterrama() {
    local user="$1" home pid
    home=$(run_as "$user" 'echo "$HOME"' 2>/dev/null | tail -1) || return 1
    pid=$(cat "$home/.pm2/pm2.pid" 2>/dev/null) || return 1
    kill -0 "$pid" 2>/dev/null || return 1
    run_as "$user" "pm2 describe posterrama" >/dev/null 2>&1
}

# The installer runs PM2 as the user posterrama, or as root when that did not work
find_pm2_user() {
    local user
    for user in "$INSTALL_USER" root "$SUDO_USER"; do
        if [ -n "$user" ] && pm2_has_posterrama "$user"; then
            echo "$user"
            return
        fi
    done
    echo "$INSTALL_USER"
}

latest_version() {
    # Try GitHub API first
    local version
    version=$(curl -sL -f https://api.github.com/repos/Posterrama/posterrama/releases/latest 2>/dev/null |
        sed -nE 's/.*"tag_name": *"([^"]+)".*/\1/p' | head -1) || true
    # The API allows few requests per hour: the releases page forwards to the latest version
    if [ -z "$version" ]; then
        version=$(curl -s -f -o /dev/null -w '%{redirect_url}' "$REPOSITORY/releases/latest" 2>/dev/null |
            sed -nE 's#.*/releases/tag/([^/?]+).*#\1#p') || true
    fi
    echo "$version"
}

# Detect installation directory
if [ -n "$POSTERRAMA_DIR" ]; then
    INSTALL_DIR="$POSTERRAMA_DIR"
elif [ -d "/var/www/posterrama" ]; then
    INSTALL_DIR="/var/www/posterrama"
elif [ -d "/opt/posterrama" ]; then
    INSTALL_DIR="/opt/posterrama"
else
    fail "Could not find Posterrama in /var/www/posterrama or /opt/posterrama. Give its folder: POSTERRAMA_DIR=/path"
fi
[ -f "$INSTALL_DIR/server.js" ] || fail "$INSTALL_DIR does not contain Posterrama"

echo -e "${BLUE}=== Posterrama Manual Update ===${NC}"
echo "Installation directory: $INSTALL_DIR"

# The user that owns the settings (GNU and BSD spell this differently)
OWNED_FILE="$INSTALL_DIR/config.json"
[ -f "$OWNED_FILE" ] || OWNED_FILE="$INSTALL_DIR/server.js"
INSTALL_USER=$(stat -c '%U' "$OWNED_FILE" 2>/dev/null || stat -f '%Su' "$OWNED_FILE")
if [ "$INSTALL_USER" = "root" ] && id -u posterrama >/dev/null 2>&1; then
    INSTALL_USER="posterrama"
fi
echo "Installation user: $INSTALL_USER"

if [ "$(id -u)" -ne 0 ] && [ "$INSTALL_USER" != "$(id -un)" ]; then
    fail "Run this as root or as $INSTALL_USER: sudo bash scripts/manual-update.sh"
fi

# Get version to install
if [ -n "$1" ]; then
    VERSION="v${1#v}"
    echo -e "${YELLOW}Installing specific version: $VERSION${NC}"
else
    echo -e "${YELLOW}Fetching latest release version...${NC}"
    VERSION=$(latest_version)
    [ -n "$VERSION" ] || fail "Could not ask GitHub for the latest version. Nothing was changed.
Try again later, or give the version yourself (see $REPOSITORY/releases):
  sudo bash scripts/manual-update.sh 5.1.0"
    echo -e "${GREEN}Latest version: $VERSION${NC}"
fi

# Download and extract into a folder of our own, before anything changes. On the same disk, where there
# is room for the packages and programs may run.
WORK_DIR=$(mktemp -d "$INSTALL_DIR/.update.XXXXXX")
trap 'rm -rf "$WORK_DIR"' EXIT
echo -e "${YELLOW}Downloading Posterrama $VERSION...${NC}"
curl -fL --progress-bar "$REPOSITORY/archive/refs/tags/${VERSION}.tar.gz" -o "$WORK_DIR/release.tar.gz" ||
    fail "Could not download version $VERSION. Nothing was changed."
mkdir "$WORK_DIR/release"
tar xzf "$WORK_DIR/release.tar.gz" -C "$WORK_DIR/release" --strip-components=1 ||
    fail "The download is damaged. Nothing was changed."
[ -f "$WORK_DIR/release/server.js" ] || fail "The download does not contain Posterrama. Nothing was changed."

# A server with a Node.js that is too old refuses to start
REQUIRED_NODE=$(sed -nE 's/.*"node": *">=([0-9.]+)".*/\1/p' "$WORK_DIR/release/package.json" 2>/dev/null | head -1) || true
if [ -n "$REQUIRED_NODE" ]; then
    NODE_VERSION=$(run_as "$INSTALL_USER" "node --version" 2>/dev/null | tail -1) || true
    if [ "$(printf '%s\n' "$REQUIRED_NODE" "${NODE_VERSION#v}" | sort -V | head -1)" != "$REQUIRED_NODE" ]; then
        fail "Posterrama $VERSION needs Node.js $REQUIRED_NODE or newer, and this machine has ${NODE_VERSION:-none}. Nothing was changed.
Run the installer again, which upgrades Node.js too:
  curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | sudo bash"
    fi
fi

# The packages too, while Posterrama still runs: without them there is nothing to go back to
echo -e "${YELLOW}Installing dependencies...${NC}"
if [ "$(id -u)" -eq 0 ]; then
    chown -R "$INSTALL_USER:" "$WORK_DIR"
fi
run_as "$INSTALL_USER" "cd '$WORK_DIR/release' && npm install --omit=dev" ||
    fail "Could not install the packages of version $VERSION. Nothing was changed."

# Backup current config
cd "$INSTALL_DIR"
echo -e "${YELLOW}Backing up configuration...${NC}"
BACKUP_TIMESTAMP=$(date +%Y%m%d_%H%M%S)
for file in config.json devices.json profiles.json front-row.json .env; do
    if [ -f "$file" ]; then
        cp -p "$file" "$file.backup.${BACKUP_TIMESTAMP}"
    fi
done

# Remove old code (keep data directories)
echo -e "${YELLOW}Removing old code...${NC}"
rm -rf node_modules lib routes sources utils middleware services config/__tests__

# Copy new code and its packages. A release holds no settings or media, so those stay as they are.
echo -e "${YELLOW}Installing new version...${NC}"
mv "$WORK_DIR/release/node_modules" .
cp -R "$WORK_DIR/release"/* .

# Fix file ownership - ensure all files are owned by the installation user
if [ "$(id -u)" -eq 0 ]; then
    echo -e "${YELLOW}Setting file ownership to $INSTALL_USER...${NC}"
    chown -R "$INSTALL_USER:" "$INSTALL_DIR"
fi

# Restart in the PM2 that already runs Posterrama: another one would start a second copy
if run_as "$INSTALL_USER" "command -v pm2" >/dev/null 2>&1; then
    PM2_USER=$(find_pm2_user)
    echo -e "${YELLOW}Restarting Posterrama (PM2 of $PM2_USER)...${NC}"
    run_as "$PM2_USER" "cd '$INSTALL_DIR' && { pm2 restart posterrama || pm2 start ecosystem.config.js; }"

    echo -e "${BLUE}Checking logs...${NC}"
    sleep 2
    run_as "$PM2_USER" "pm2 logs posterrama --lines 30 --nostream" || true
else
    echo -e "${YELLOW}PM2 not found - please restart manually${NC}"
fi

echo -e "${GREEN}✅ Update to $VERSION complete!${NC}"
echo -e "${BLUE}Config backups saved with timestamp in $INSTALL_DIR${NC}"
