#!/usr/bin/env bash
# 🚀 Posterrama LXC Installer for Proxmox
# License: GPL-3.0-or-later
# Author: Mark Frelink

set -e

APP="Posterrama"

# ===== Functies =====
msg() { echo -e "\e[1;34m$1\e[0m"; }
error() { echo -e "\e[1;31m$1\e[0m"; exit 1; }
# Stops the script when there is nobody to answer, instead of asking for ever
prompt() { read -rp "$1" input || return 1; echo "${input}"; }

# ===== Detect next available CTID =====
# Asks the whole cluster: IDs are shared with virtual machines and other nodes
next_ctid=$(pvesh get /cluster/nextid | tr -d '"[:space:]')
[[ "$next_ctid" =~ ^[0-9]+$ ]] || error "Could not determine the next free container ID."

msg "=== 🚀 $APP LXC Installer ==="
msg "Using next available CTID: $next_ctid"

# ===== User input =====
# Wachtwoord check
while true; do
    read -rsp "Root Password (min 5 characters): " rootpw1; echo
    read -rsp "Repeat Root Password: " rootpw2; echo
    if [[ ${#rootpw1} -lt 5 ]]; then
        echo "⚠️ Password must be at least 5 characters."
        continue
    fi
    [[ "$rootpw1" == "$rootpw2" ]] && break || echo "⚠️ Passwords do not match, try again."
done

hostname=$(prompt "Hostname [posterrama]: ")
hostname=${hostname:-posterrama}

# Disk size check
while true; do
    disk_size=$(prompt "Disk Size (GB, 4-50) [10]: ")
    disk_size=${disk_size:-10}
    if ! [[ "$disk_size" =~ ^[0-9]+$ ]]; then
        echo "⚠️ Please enter a numeric value."
        continue
    fi
    if (( disk_size < 4 || disk_size > 50 )); then
        echo "⚠️ Disk size must be between 4 and 50 GB."
        continue
    fi
    break
done

# CPU cores check
while true; do
    cpu_cores=$(prompt "CPU Cores (1-4) [2]: ")
    cpu_cores=${cpu_cores:-2}
    if ! [[ "$cpu_cores" =~ ^[0-9]+$ ]] || (( cpu_cores < 1 || cpu_cores > 4 )); then
        echo "⚠️ CPU cores must be a number between 1 and 4."
        continue
    fi
    break
done

# RAM size check
while true; do
    ram_size=$(prompt "RAM Size (MB, 1024-8192) [2048]: ")
    ram_size=${ram_size:-2048}
    if ! [[ "$ram_size" =~ ^[0-9]+$ ]] || (( ram_size < 1024 || ram_size > 8192 )); then
        echo "⚠️ RAM must be a number between 1024 and 8192 MB."
        continue
    fi
    break
done

bridge=$(prompt "Bridge [vmbr0]: ")
bridge=${bridge:-vmbr0}

# A fixed address needs its network size (/24) and a gateway, or the container has no internet
is_ipv4() {
    local part parts
    [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
    IFS=. read -ra parts <<< "$1"
    for part in "${parts[@]}"; do (( 10#$part <= 255 )) || return 1; done
}
while true; do
    ipv4=$(prompt "IPv4, dhcp or an address like 192.168.1.50/24 [dhcp]: ")
    ipv4=${ipv4:-dhcp}
    [[ "$ipv4" == "dhcp" ]] && break
    prefix=${ipv4##*/}
    if [[ "$ipv4" == */* ]] && is_ipv4 "${ipv4%/*}" && [[ "$prefix" =~ ^[0-9]{1,2}$ ]] \
        && (( 10#$prefix >= 1 && 10#$prefix <= 32 )); then
        break
    fi
    echo "⚠️ Please enter dhcp, or an address with its network size, like 192.168.1.50/24."
done
net0="name=eth0,bridge=$bridge,ip=$ipv4"
if [[ "$ipv4" != "dhcp" ]]; then
    while true; do
        gateway=$(prompt "Gateway, usually the address of your router: ")
        is_ipv4 "$gateway" && break
        echo "⚠️ Please enter an address like 192.168.1.1."
    done
    net0+=",gw=$gateway"
fi

ssh_keys=()
for key in "$HOME/.ssh/id_ed25519.pub" "$HOME/.ssh/id_rsa.pub"; do
    [[ ! -f "$key" ]] || ssh_keys+=("$key")
done
if [[ ${#ssh_keys[@]} -gt 0 ]]; then
    msg "🔑 This host gets root access to the container over SSH, with: ${ssh_keys[*]}"
else
    msg "🔑 This host has no SSH key, so use the root password on the console of the container."
fi

# ===== Choose storages =====
# Only list storages that can hold this kind of content. Leaves the choice in $storage
choose_storage() {
    local content="$1" purpose="$2" label="$3" name type status free number
    local names=()
    msg "\n📦 Storages for the $purpose:"
    while read -r name type status _ _ free _; do
        [[ "$status" == "active" ]] || continue
        names+=("$name")
        # pvesm counts in KiB
        printf "%d.) %s (%s) Free: %s GB\n" "${#names[@]}" "$name" "$type" "$(( free / 1048576 ))"
    done < <(pvesm status --content "$content" | tail -n +2)
    if [[ ${#names[@]} -eq 0 ]]; then
        error "No active storage can hold the $purpose. In Proxmox, open Datacenter > Storage and add '$label' to the content of a storage."
    fi
    while true; do
        read -rp "Select storage for the $purpose (number): " number
        if [[ "$number" =~ ^[0-9]+$ ]] && (( 10#$number >= 1 && 10#$number <= ${#names[@]} )); then
            storage="${names[$((10#$number-1))]}"
            return
        fi
        echo "⚠️ Invalid selection. Try again."
    done
}
choose_storage vztmpl "container template" "Container template"
tmpl_storage="$storage"
choose_storage rootdir "disk of the container" "Container"
rootfs_storage="$storage"

# ===== Select latest Debian 13 template =====
msg "\n🔍 Selecting latest Debian 13 template from $tmpl_storage..."
find_template() {
    pveam list "$tmpl_storage" | awk 'NR>1 && /debian-13-standard/ {print $1}' | sort -V | tail -n1
}
tmpl=$(find_template)

# Download template if not present
if [[ -z "$tmpl" ]]; then
    msg "⬇️ Template not found locally. Updating template list and downloading..."
    pveam update
    tmpl_name=$(pveam available --section system | awk '/debian-13-standard/ {print $2}' | sort -V | tail -n1)
    if [[ -z "$tmpl_name" ]]; then
        error "No Debian 13 template available for download."
    fi
    pveam download "$tmpl_storage" "$tmpl_name"
    tmpl=$(find_template)
    if [[ -z "$tmpl" ]]; then
        error "Template $tmpl_name was downloaded but is not listed in storage $tmpl_storage."
    fi
fi
msg "Using template: $tmpl"

# ===== Create container =====
msg "\n🧱 Creating container $next_ctid ..."
pct create "$next_ctid" "$tmpl" \
    --hostname "$hostname" \
    --cores "$cpu_cores" \
    --memory "$ram_size" \
    --net0 "$net0" \
    --rootfs "$rootfs_storage":"$disk_size" \
    --features nesting=1 \
    --unprivileged 1 \
    --onboot 1

# ===== Start container =====
pct start "$next_ctid"

# ===== Wait until container is ready =====
msg "🔍 Waiting for container $next_ctid to become ready..."
spinner="/-\|"
max_attempts=30
attempt=0
while ! pct exec "$next_ctid" -- true >/dev/null 2>&1; do
    printf "\r⏳ Booting container... %s" "${spinner:attempt%4:1}"
    sleep 2
    attempt=$((attempt + 1))
    if [ $attempt -gt $max_attempts ]; then
        echo
        error "Container $next_ctid did not become ready in time."
    fi
done
echo
msg "✅ Container $next_ctid is up and running."

# Through standard input: a password on the command line shows up in the process list
printf 'root:%s\n' "$rootpw1" | pct exec "$next_ctid" -- chpasswd

# ===== Give this host access over SSH =====
if [[ ${#ssh_keys[@]} -gt 0 ]]; then
    # awk also ends the last line of a file that forgot to
    awk 1 "${ssh_keys[@]}" | pct exec "$next_ctid" -- bash -c \
        "mkdir -p /root/.ssh && chmod 700 /root/.ssh && cat > /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys"
    msg "🔑 SSH key added to container root"
fi

# ===== Basic system prep (update, upgrade, install curl) =====
msg "📦 Updating and installing curl inside container..."
pct exec "$next_ctid" -- bash -c "apt update && apt upgrade -y && apt install -y curl"

# ===== Install Posterrama (install.sh also installs a supported Node.js, 22.13 or newer) =====
msg "📦 Installing $APP inside container..."
pct exec "$next_ctid" -- bash -c "curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | bash"

# ===== Show Posterrama access =====
msg() { echo -e "\e[1;34m$1\e[0m"; }
ct_ip=$(pct exec "$next_ctid" -- hostname -I | awk '{print $1}')
msg "🌐 You can access Posterrama at: http://$ct_ip:4000"