#!/bin/bash
# Checks a container image on this machine: it starts, does not run as root, and keeps its data when
# the container is replaced. Used for every change (ci.yml) and before an image is published (image.yml).
#   check-image.sh <image> [version that it has to be]
# With WITH_BROWSER=true it has to have a browser that works, and otherwise none at all.
set -euo pipefail

image="$1"
version="${2:-}"
name=posterrama-check
port=${CHECK_PORT:-4000}

clean_up() {
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker volume rm "$name" >/dev/null 2>&1 || true
}
trap clean_up EXIT
clean_up

fail() {
    echo "$1" >&2
    docker logs "$name" >&2 || true
    exit 1
}

start() {
    docker run -d --name "$name" -p "$port:4000" -v "$name:/data" "$image" >/dev/null
    for _ in $(seq 1 60); do
        if health=$(curl -fsS "http://localhost:$port/health" 2>/dev/null); then
            echo "$health"
            return 0
        fi
        sleep 2
    done
    fail "The image does not start"
}
secret() { docker exec "$name" grep '^SESSION_SECRET=.' /data/.env; }

echo "Native packages load"
docker run --rm "$image" node -e "require('sharp'); require('bcrypt')"

echo "Starts"
start
if [[ -n "$version" && "$health" != *"\"version\":\"$version\""* ]]; then
    fail "This is not version $version"
fi

if [[ "${WITH_BROWSER:-}" == true ]]; then
    echo "Its browser draws"
    docker exec -i "$name" node - < "$(dirname "$0")/check-browser.js" || fail "Its browser does not draw"
else
    echo "Stays small, without a browser"
    ! docker exec "$name" which chromium || fail "There is a browser in it"
fi

echo "Does not run as root"
[[ "$(docker exec "$name" id -u)" != 0 ]] || fail "It runs as root"

echo "Keeps its data in a new container"
before=$(secret) || fail "There is no session secret in /data"
docker exec "$name" sh -c 'mkdir -p /data/media && echo mine > /data/media/mine.txt'
docker rm -f "$name" >/dev/null
start
[[ "$(secret)" == "$before" ]] || fail "The session secret is another one"
[[ "$(docker exec "$name" cat /data/media/mine.txt)" == mine ]] || fail "A file in /data is gone"

echo "The image is good"
