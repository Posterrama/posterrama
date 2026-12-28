#!/bin/bash
# Runs as root in a container of a distribution (see .github/workflows/ci.yml). Never on your own
# machine: it installs Posterrama for real, twice, and checks that this gives the latest release.
#   install-release.sh root|sudo [version that is there first]
set -euo pipefail

if [[ ! -f /.dockerenv && ! -f /run/.containerenv ]]; then
    echo "Only for a container" >&2
    exit 1
fi

apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates hostname procps >/dev/null

# A container has no systemd. PM2 itself is real, and starts Posterrama without it.
mkdir -p /etc/systemd/system
printf '#!/bin/bash\n[[ "$1" == list-units ]] && echo pm2-posterrama.service\nexit 0\n' >/usr/local/bin/systemctl
chmod 755 /usr/local/bin/systemctl

if [[ "$1" == sudo ]]; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sudo >/dev/null
    useradd -m tester
    echo 'tester ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/tester
    chmod 440 /etc/sudoers.d/tester
fi
install() {
    if [[ "$1" == sudo ]]; then
        su - tester -c "POSTERRAMA_REF='$2' bash /src/install.sh"
    else
        POSTERRAMA_REF="$2" bash /src/install.sh
    fi
}

app=/opt/posterrama
latest=$(curl -fsSI https://github.com/Posterrama/posterrama/releases/latest |
    tr -d '\r' | sed -nE 's#^location: .*/tag/v([0-9.]+)$#\1#Ip')
[[ -n "$latest" ]]

# Wait until the server says that it runs this version
answers_with() {
    local answer=""
    for _ in $(seq 1 60); do
        answer=$(curl -fsS http://localhost:4000/health 2>/dev/null) || true
        if [[ "$answer" == *"\"version\":\"$1\""* ]]; then
            echo "Version $1 runs"
            return 0
        fi
        sleep 2
    done
    echo "Version $1 does not run: $answer" >&2
    su - posterrama -c 'pm2 logs --nostream --lines 50' >&2 || true
    return 1
}

first=${2:-}
install "$1" "${first:+v$first}"
answers_with "${first:-$latest}"

mkdir -p "$app/media"
echo mine >"$app/media/mine.txt"
secret=$(grep '^SESSION_SECRET=.' "$app/.env")

install "$1" ""
answers_with "$latest"

[[ "$(git -c safe.directory="$app" -C "$app" rev-parse HEAD)" == \
    "$(git -c safe.directory="$app" -C "$app" rev-parse "v$latest^{commit}")" ]]
[[ "$(cat "$app/media/mine.txt")" == mine ]]
[[ "$(grep '^SESSION_SECRET=.' "$app/.env")" == "$secret" ]]
echo "Installed $latest${first:+, after $first}, and kept what was there"
