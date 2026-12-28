#!/bin/bash
# Runs as root in a container of a distribution (see .github/workflows/ci.yml). Never on your own
# machine: it breaks the permissions of /usr/bin on purpose, as install.sh did up to version 4.5.
set -euo pipefail

if [[ ! -f /.dockerenv && ! -f /run/.containerenv ]]; then
    echo "Only for a container" >&2
    exit 1
fi

if command -v apt-get >/dev/null; then
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sudo passwd cron openssh-client >/dev/null
else
    dnf install -y -q sudo passwd cronie util-linux findutils diffutils >/dev/null
fi
useradd -m tester
echo 'tester ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/tester
chmod 440 /etc/sudoers.d/tester

special() { find /usr/bin -perm /6000 -type f -printf '%m %u:%g %p\n' | sort -k3; }
as_tester() { setpriv --reuid=tester --regid=tester --init-groups sudo -n true; }

as_tester
before=$(special)
echo "$before"

chmod -R 755 /usr/bin
if as_tester 2>/dev/null; then
    echo "sudo should be broken by now" >&2
    exit 1
fi

# shellcheck source=/dev/null
POSTERRAMA_INSTALL_FUNCTIONS_ONLY=true source /src/install.sh
SUDO=""
repair_lost_permissions /usr/bin

diff <(echo "$before") <(special)
as_tester
echo "Repaired"
