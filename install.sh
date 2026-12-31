#!/bin/bash

# Posterrama Automated Installation Script
# Compatible with Ubuntu, Debian, CentOS, RHEL, and other Linux distributions

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
POSTERRAMA_USER="posterrama"
POSTERRAMA_DIR="/opt/posterrama"
SERVICE_NAME="posterrama"
DEFAULT_PORT="4000"
# Oldest Node.js version Posterrama runs on (engines.node in package.json)
REQUIRED_NODE_MAJOR=24
REQUIRED_NODE_MINOR=11
REQUIRED_NODE="$REQUIRED_NODE_MAJOR.$REQUIRED_NODE_MINOR"
# What the next versions need (NEXT_MAJOR in lib/check-node-version.js): an older one is upgraded too,
# but if that does not work out, Posterrama still installs
NEXT_NODE_MAJOR=24
INSTALL_URL="https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh"
REPOSITORY="https://github.com/Posterrama/posterrama"
RELEASE_API="https://api.github.com/repos/Posterrama/posterrama/releases/latest"
# What gets installed: the tag of the latest release, see choose_version
TARGET=""
TARGET_COMMIT=""
# Set when this script replaced an older Node.js: native modules and PM2 then need a refresh
NODE_UPGRADED=false

# Function to print colored output
print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Function to detect OS
detect_os() {
    if [[ -f /etc/os-release ]]; then
        # shellcheck source=/dev/null
        . /etc/os-release
        OS=${NAME:-Linux}
        VER=$VERSION_ID
    elif type lsb_release >/dev/null 2>&1; then
        OS=$(lsb_release -si)
        VER=$(lsb_release -sr)
    elif [[ -f /etc/redhat-release ]]; then
        OS="CentOS"
        VER=$(rpm -q --qf "%{VERSION}" "$(rpm -q --whatprovides redhat-release)")
    else
        print_error "Cannot detect operating system"
        exit 1
    fi
    
    print_status "Detected OS: $OS $VER"
}

# Function to check if running as root and handle sudo
check_root() {
    if [[ $EUID -eq 0 ]]; then
        print_status "Running as root - OK"
        SUDO=""
        ROOT_INSTALL=true
        
        # Check if this is a root-only system (no regular users)
        if ! command -v sudo >/dev/null 2>&1; then
            print_status "Detected root-only system (no sudo available)"
            # shellcheck disable=SC2034
            ROOT_ONLY_SYSTEM=true
        else
            # shellcheck disable=SC2034
            ROOT_ONLY_SYSTEM=false
        fi
    else
        ROOT_INSTALL=false
        # shellcheck disable=SC2034
        ROOT_ONLY_SYSTEM=false
        print_status "Not running as root, checking for sudo..."
        if command -v sudo >/dev/null 2>&1; then
            print_status "sudo found, will use sudo for privileged operations"
            SUDO="sudo"
            # Test if sudo works without password or with cached credentials
            if sudo -n true 2>/dev/null; then
                print_status "sudo available without password prompt"
            else
                print_warning "sudo requires password authentication"
                print_status "You may be prompted for your password during installation"
            fi
        else
            print_error "This script requires root privileges, but sudo is not available"
            print_error "Please run this script as root or install sudo first"
            print_status "To run as root: su - root, then run this script"
            exit 1
        fi
    fi
}

# Function to install build tools
install_build_tools() {
    print_status "Installing build tools (required for native Node.js modules)..."
    
    # Check if compiler is already installed
    if command -v gcc >/dev/null 2>&1 && command -v g++ >/dev/null 2>&1 && command -v make >/dev/null 2>&1; then
        print_success "Build tools are already installed"
        return 0
    fi
    
    case $OS in
        "Ubuntu"|"Debian"*)
            $SUDO apt-get update
            $SUDO apt-get install -y build-essential python3 python3-dev
            ;;
        "CentOS"*|"Red Hat"*|"Rocky"*|"AlmaLinux"*)
            $SUDO yum groupinstall -y "Development Tools"
            $SUDO yum install -y python3 python3-devel
            ;;
        "Fedora"*)
            $SUDO dnf groupinstall -y "Development Tools"
            $SUDO dnf install -y python3 python3-devel
            ;;
        *)
            print_warning "Unsupported OS for automatic build tools installation: $OS"
            print_warning "Please install gcc, g++, make, and python3 manually"
            print_warning "npm install may fail without these tools"
            return 0
            ;;
    esac
    
    # Verify installation
    if command -v gcc >/dev/null 2>&1 && command -v make >/dev/null 2>&1; then
        GCC_VERSION=$(gcc --version | head -n1)
        print_success "Build tools installed successfully: $GCC_VERSION"
    else
        print_warning "Build tools installation completed, but gcc/make not found in PATH"
        print_warning "Native module compilation may fail"
    fi
}

# Whether a node binary runs and is new enough
node_is_supported() {
    local version major minor
    version=$("$1" --version 2>/dev/null | sed 's/^v//')
    major=$(echo "$version" | cut -d. -f1)
    minor=$(echo "$version" | cut -d. -f2)
    [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || return 1
    [[ $major -gt $REQUIRED_NODE_MAJOR ]] ||
        [[ $major -eq $REQUIRED_NODE_MAJOR && $minor -ge $REQUIRED_NODE_MINOR ]]
}

# Whether it is also new enough for the next versions
node_is_ready() {
    node_is_supported "$1" && [[ $("$1" --version | sed 's/^v//' | cut -d. -f1) -ge $NEXT_NODE_MAJOR ]]
}

# An older node in /usr/local/bin comes first in the PATH of the posterrama user: replace it
refresh_local_node() {
    local local_node="/usr/local/bin/node"
    local system_node="/usr/bin/node"

    if [[ ! -e "$local_node" && ! -L "$local_node" ]]; then
        return 0
    fi
    if node_is_ready "$local_node" || [[ ! -x "$system_node" ]]; then
        return 0
    fi
    # It still works, and there is nothing better to put in its place
    if node_is_supported "$local_node" && ! node_is_ready "$system_node"; then
        return 0
    fi

    if [[ ! -L "$local_node" ]]; then
        print_status "Keeping the old $local_node as $local_node.old"
        $SUDO mv -f "$local_node" "$local_node.old"
    fi
    print_status "Pointing $local_node to the new Node.js"
    $SUDO ln -sf "$system_node" "$local_node"
}

# The current LTS version of Node.js, from the packages of NodeSource
install_node_package() {
    case $OS in
        "Ubuntu"|"Debian"*)
            curl -fsSL https://deb.nodesource.com/setup_lts.x | $SUDO bash - &&
                $SUDO apt-get install -y nodejs
            ;;
        "CentOS"*|"Red Hat"*|"Rocky"*|"AlmaLinux"*)
            curl -fsSL https://rpm.nodesource.com/setup_lts.x | $SUDO bash - &&
                $SUDO yum install -y nodejs
            ;;
        "Fedora"*)
            curl -fsSL https://rpm.nodesource.com/setup_lts.x | $SUDO bash - &&
                $SUDO dnf install -y nodejs
            ;;
        *)
            print_warning "Unsupported OS for automatic Node.js installation: $OS"
            print_status "Please install Node.js $NEXT_NODE_MAJOR or newer manually from https://nodejs.org/"
            return 1
            ;;
    esac
}

# Function to install Node.js, or to upgrade a version that is too old
install_nodejs() {
    print_status "Checking Node.js..."
    local PREVIOUS_NODE_VERSION=""
    local still_works=false
    
    # Check if Node.js is already installed
    if command -v node >/dev/null 2>&1; then
        NODE_VERSION=$(node --version | sed 's/v//')
        
        if node_is_supported node && ! node_is_ready node; then
            PREVIOUS_NODE_VERSION="$NODE_VERSION"
            still_works=true
            print_warning "Node.js $NODE_VERSION still works, but the next versions of Posterrama need version $NEXT_NODE_MAJOR"
            print_status "Upgrading Node.js to the current LTS version. Other programs on this machine will use it too."
        elif node_is_supported node; then
            print_success "Node.js $NODE_VERSION is already installed and compatible"
            # Ensure npm is also available
            if ! command -v npm >/dev/null 2>&1; then
                print_warning "npm not found in PATH, attempting to fix..."
                # Try to add common Node.js paths to PATH
                export PATH="/usr/bin:/usr/local/bin:$PATH"
                # Try alternative npm locations
                if [[ -x "/usr/bin/npm" ]]; then
                    export PATH="/usr/bin:$PATH"
                elif [[ -x "/usr/local/bin/npm" ]]; then
                    export PATH="/usr/local/bin:$PATH"
                fi
            fi
            
            if command -v npm >/dev/null 2>&1; then
                print_success "npm is available"
                return 0
            else
                print_warning "npm still not found, will attempt reinstall"
            fi
        else
            PREVIOUS_NODE_VERSION="$NODE_VERSION"
            print_warning "Node.js $NODE_VERSION is too old: Posterrama needs version $REQUIRED_NODE or newer"
            print_status "Upgrading Node.js to the current LTS version. Other programs on this machine will use it too."
        fi
    fi
    
    if ! install_node_package; then
        if [[ "$still_works" != true ]]; then
            print_error "Node.js could not be installed. Nothing was changed in $POSTERRAMA_DIR."
            exit 1
        fi
        print_warning "Node.js could not be upgraded. Posterrama goes on with version $PREVIOUS_NODE_VERSION."
    fi
    
    # Update PATH to include Node.js binaries
    export PATH="/usr/bin:/usr/local/bin:$PATH"
    hash -r
    refresh_local_node
    
    # Verify installation
    if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
        NODE_VERSION=$(node --version)
        if ! node_is_supported node; then
            print_error "Node.js is still $NODE_VERSION at $(command -v node), but Posterrama needs version $REQUIRED_NODE or newer"
            print_status "Install it manually from https://nodejs.org/ and run this script again. Nothing was changed in $POSTERRAMA_DIR."
            exit 1
        fi
        if [[ "$still_works" == true ]] && ! node_is_ready node; then
            print_warning "Node.js is still $NODE_VERSION at $(command -v node). It works for now; the next versions of Posterrama need version $NEXT_NODE_MAJOR."
            return 0
        fi
        if [[ -n "$PREVIOUS_NODE_VERSION" ]]; then
            NODE_UPGRADED=true
            print_success "Node.js upgraded from $PREVIOUS_NODE_VERSION to $NODE_VERSION"
        fi
        NPM_VERSION=$(npm --version)
        print_success "Node.js $NODE_VERSION and npm $NPM_VERSION installed successfully"
        
        # Update npm to latest version to avoid version warnings
        print_status "Updating npm to latest version..."
        $SUDO npm install -g npm@latest 2>&1 | grep -E "(updated|changed|added)" || true
        
        # Verify npm update
        UPDATED_NPM_VERSION=$(npm --version)
        if [[ "$UPDATED_NPM_VERSION" != "$NPM_VERSION" ]]; then
            print_success "npm updated from $NPM_VERSION to $UPDATED_NPM_VERSION"
        else
            print_status "npm already at latest version $NPM_VERSION"
        fi
    else
        print_error "Failed to install Node.js or npm"
        exit 1
    fi
}

# Function to install Git
install_git() {
    print_status "Installing Git..."
    
    if command -v git >/dev/null 2>&1; then
        print_success "Git is already installed"
        return 0
    fi
    
    case $OS in
        "Ubuntu"|"Debian"*)
            $SUDO apt-get update
            $SUDO apt-get install -y git
            ;;
        "CentOS"*|"Red Hat"*|"Rocky"*|"AlmaLinux"*)
            $SUDO yum install -y git
            ;;
        "Fedora"*)
            $SUDO dnf install -y git
            ;;
        *)
            print_error "Unsupported OS for automatic Git installation: $OS"
            exit 1
            ;;
    esac
    
    print_success "Git installed successfully"
}

# Function to install jq (used for JSON parsing in troubleshooting/ops)
install_jq() {
    print_status "Installing jq..."

    if command -v jq >/dev/null 2>&1; then
        print_success "jq is already installed"
        return 0
    fi

    case $OS in
        "Ubuntu"|"Debian"*)
            $SUDO apt-get update
            $SUDO apt-get install -y jq
            ;;
        "CentOS"*|"Red Hat"*|"Rocky"*|"AlmaLinux"*)
            $SUDO yum install -y jq || $SUDO yum install -y epel-release jq || true
            ;;
        "Fedora"*)
            $SUDO dnf install -y jq
            ;;
        *)
            print_warning "Unsupported OS for automatic jq installation: $OS"
            return 0
            ;;
    esac

    if command -v jq >/dev/null 2>&1; then
        print_success "jq installed successfully"
    else
        print_warning "Failed to install jq automatically. You can install it manually later."
    fi
}

# Let every user run node, npm, npx and pm2, also when root installed them with a strict umask. Only
# these: with NodeSource the folder is /usr/bin, where sudo, su and passwd have a special permission
# that a chmod of the whole folder takes away.
allow_everyone_to_run_node() {
    local prefix="$1" name
    for name in node npm npx pm2; do
        if [[ -f "$prefix/bin/$name" ]]; then
            $SUDO chmod a+rx "$prefix/bin/$name" 2>/dev/null || true
        fi
        # Adds permissions, never takes any away
        if [[ -d "$prefix/lib/node_modules/$name" ]]; then
            $SUDO chmod -R a+rX "$prefix/lib/node_modules/$name" 2>/dev/null || true
        fi
    done
}

# Programs in /usr/bin that run with more rights than the user who starts them
SPECIAL_PROGRAMS="sudo su passwd chsh chfn gpasswd newgrp chage expiry mount umount crontab
    ssh-agent pkexec fusermount fusermount3 newuidmap newgidmap at write wall dotlockfile locate
    plocate mlocate screen unix_chkpwd pam_timestamp_check"

# Which of sudo, su and passwd miss the special permission they need
programs_without_permission() {
    local folder="$1" name
    for name in sudo su passwd; do
        if [[ -f "$folder/$name" && ! -u "$folder/$name" ]]; then
            echo "$name"
        fi
    done
}

# Put the permissions back as the distribution made them, for the packages of these programs only
restore_permissions() {
    local folder="$1" name
    local packages=()
    if command -v rpm >/dev/null 2>&1 && rpm -qf "$folder/passwd" >/dev/null 2>&1; then
        read -r -d '' -a packages < <(for name in $SPECIAL_PROGRAMS; do
            if [[ -e "$folder/$name" ]]; then
                rpm -qf --qf '%{NAME}\n' "$folder/$name" 2>/dev/null | grep -v ' ' || true
            fi
        done | sort -u) || true
        [[ ${#packages[@]} -gt 0 ]] || return 1
        # Complains about manuals that were left out, as in containers; the caller looks at the result
        $SUDO rpm --setperms "${packages[@]}" >/dev/null 2>&1 || true
    elif command -v dpkg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
        read -r -d '' -a packages < <(for name in $SPECIAL_PROGRAMS; do
            dpkg -S "$folder/$name" "/bin/$name" 2>/dev/null || true
        done | grep -v '^diversion' | cut -d: -f1 | sort -u) || true
        [[ ${#packages[@]} -gt 0 ]] || return 1
        # Only dpkg knows the permissions, so install the same packages again and keep all settings
        $SUDO apt-get update </dev/null || return 1
        $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall --no-remove \
            -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold \
            "${packages[@]}" </dev/null
    else
        return 1
    fi
}

# Up to version 4.5 this script could take that permission away from every program in the folder.
# Then all of them miss it. One on its own can be a choice of the owner, so that is only told.
repair_lost_permissions() {
    local folder="$1" name lost present=0
    lost=$(programs_without_permission "$folder")
    [[ -n "$lost" ]] || return 0
    print_warning "These commands lost a permission they need, so they do not work for normal users: ${lost//$'\n'/ }"
    for name in sudo su passwd; do
        if [[ -f "$folder/$name" ]]; then
            present=$((present + 1))
        fi
    done
    if [[ $present -gt 1 && $(wc -l <<< "$lost") -eq $present ]]; then
        print_status "An older version of this script did that. Putting the permissions back..."
        if restore_permissions "$folder" && [[ -z "$(programs_without_permission "$folder")" ]]; then
            print_success "The commands work again"
            return 0
        fi
        print_warning "That did not work."
    fi
    print_warning "How to repair it by hand:"
    print_warning "https://github.com/Posterrama/posterrama/blob/main/docs/DEPLOYMENT-GUIDE.md#repair-sudo-su-and-passwd"
}

# Function to install PM2
install_pm2() {
    print_status "Installing PM2..."
    
    # Ensure npm is in PATH
    export PATH="/usr/bin:/usr/local/bin:$PATH"
    
    if command -v pm2 >/dev/null 2>&1; then
        print_success "PM2 is already installed"
        
        # For root installations, ensure PM2 is accessible to posterrama user
        if [[ "$ROOT_INSTALL" == true ]]; then
            PM2_PATH=$(which pm2 2>/dev/null || echo "")
            if [[ -n "$PM2_PATH" ]]; then
                print_status "Ensuring PM2 accessibility for posterrama user..."
                $SUDO chmod 755 "$PM2_PATH" 2>/dev/null || true
                if [[ ! -L "/usr/local/bin/pm2" && ! -f "/usr/local/bin/pm2" ]]; then
                    $SUDO ln -sf "$PM2_PATH" /usr/local/bin/pm2
                    $SUDO chmod 755 /usr/local/bin/pm2 2>/dev/null || true
                fi
            fi
        fi
        
        return 0
    fi
    
    # Verify npm is available before installing PM2
    if ! command -v npm >/dev/null 2>&1; then
        print_error "npm not found. Cannot install PM2."
        print_status "Please ensure Node.js and npm are properly installed."
        exit 1
    fi
    
    print_status "Installing PM2 globally..."
    $SUDO npm install -g pm2
    
    # Update PATH again after PM2 installation
    export PATH="/usr/bin:/usr/local/bin:$PATH"
    
    # For root installations, ensure proper permissions
    if [[ "$ROOT_INSTALL" == true ]]; then
        PM2_PATH=$(which pm2 2>/dev/null || echo "")
        if [[ -n "$PM2_PATH" ]]; then
            print_status "Setting up PM2 for multi-user access..."
            $SUDO chmod 755 "$PM2_PATH" 2>/dev/null || true
            if [[ ! -L "/usr/local/bin/pm2" && ! -f "/usr/local/bin/pm2" ]]; then
                $SUDO ln -sf "$PM2_PATH" /usr/local/bin/pm2
                $SUDO chmod 755 /usr/local/bin/pm2 2>/dev/null || true
            fi
            
            allow_everyone_to_run_node "$(npm config get prefix 2>/dev/null || echo "/usr/local")"
        fi
    fi
    
    if command -v pm2 >/dev/null 2>&1; then
        print_success "PM2 installed successfully"
    else
        print_error "Failed to install PM2"
        exit 1
    fi
}

# Function to create system user
create_user() {
    print_status "Creating system user '$POSTERRAMA_USER'..."
    
    if id "$POSTERRAMA_USER" &>/dev/null; then
        print_success "User '$POSTERRAMA_USER' already exists"
        return 0
    fi
    
    $SUDO useradd --system --shell /bin/bash --home-dir $POSTERRAMA_DIR --create-home $POSTERRAMA_USER
    print_success "User '$POSTERRAMA_USER' created successfully"
}

# The tag of the latest release that was published, or nothing when GitHub cannot be asked
latest_release() {
    local version="" pattern='v[0-9]+\.[0-9]+\.[0-9]+'
    # The releases page forwards to the latest one. The API can do this too, but answers only a few
    # questions per hour.
    if command -v curl >/dev/null 2>&1; then
        version=$(curl -sS --retry 2 --max-time 30 -o /dev/null -w '%{redirect_url}' "$REPOSITORY/releases/latest" |
            sed -nE "s#^.*/releases/tag/($pattern)\$#\1#p") || true
        if [[ -z "$version" ]]; then
            version=$(curl -fsSL --max-time 30 "$RELEASE_API" |
                sed -nE "s/.*\"tag_name\": *\"($pattern)\".*/\1/p" | head -n1) || true
        fi
    elif command -v wget >/dev/null 2>&1; then
        version=$(wget -S --spider --max-redirect=0 --timeout=30 "$REPOSITORY/releases/latest" 2>&1 |
            sed -nE "s#^ *[Ll]ocation: .*/releases/tag/($pattern).*#\1#p" | head -n1) || true
        if [[ -z "$version" ]]; then
            version=$(wget -qO- --timeout=30 "$RELEASE_API" |
                sed -nE "s/.*\"tag_name\": *\"($pattern)\".*/\1/p" | head -n1) || true
        fi
    fi
    echo "$version"
}

# Everybody gets the latest release, and never what is still being worked on
choose_version() {
    if [[ -n "${POSTERRAMA_REF:-}" ]]; then
        # Only for testing: a branch, tag or commit
        if [[ ! "$POSTERRAMA_REF" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ || "$POSTERRAMA_REF" == *..* ]]; then
            print_error "POSTERRAMA_REF is not the name of a branch, tag or commit. Nothing was changed."
            exit 1
        fi
        TARGET="$POSTERRAMA_REF"
        print_warning "POSTERRAMA_REF is set: using $TARGET instead of the latest release"
        return 0
    fi
    TARGET=$(latest_release)
    if [[ -z "$TARGET" ]]; then
        print_error "Could not ask GitHub for the latest version of Posterrama. Nothing was changed."
        print_status "Check the internet connection of this machine, or try again later."
        exit 1
    fi
    print_status "Latest version: ${TARGET#v}"
}

# Run one command as the user of Posterrama, from a folder that every user can open
as_posterrama() {
    if [[ -n "$SUDO" ]]; then
        (cd / && $SUDO -u "$POSTERRAMA_USER" "$@")
    else
        su - "$POSTERRAMA_USER" -c "$(printf '%q ' "$@")"
    fi
}

# Read the version from a package.json
version_in() {
    sed -nE 's/^ *"version": *"([0-9]+\.[0-9]+\.[0-9]+).*/\1/p' | head -n1
}

# The version of the files in the installation folder
installed_version() {
    $SUDO cat "$POSTERRAMA_DIR/package.json" 2>/dev/null | version_in
}

# Whether version $1 is newer than version $2
version_is_newer() {
    local -a a b
    local i
    IFS=. read -r -a a <<< "$1"
    IFS=. read -r -a b <<< "$2"
    for i in 0 1 2; do
        if [[ "${a[i]:-0}" -ne "${b[i]:-0}" ]]; then
            [[ "${a[i]:-0}" -gt "${b[i]:-0}" ]]
            return
        fi
    done
    return 1
}

# Get the chosen version from GitHub. The files in the folder stay as they are.
fetch_target() {
    local dir="$1" ref="$TARGET"
    if [[ -z "${POSTERRAMA_REF:-}" ]]; then
        ref="+refs/tags/$TARGET:refs/tags/$TARGET"
    fi
    as_posterrama git -C "$dir" fetch --quiet origin "$ref" || return 1
    TARGET_COMMIT=$(as_posterrama git -C "$dir" rev-parse --verify --quiet 'FETCH_HEAD^{commit}' | tail -n1)
    [[ -n "$TARGET_COMMIT" ]]
}

# Put the files of the chosen version in the folder. No branch: those are for development.
check_out_target() {
    as_posterrama git -C "$1" checkout --quiet --force --detach "$TARGET_COMMIT"
}

# Download into a new folder beside the installation folder and swap them when that worked. Nothing in
# an existing folder is deleted.
download_posterrama() {
    local new_dir="$POSTERRAMA_DIR.new" version
    version=$(installed_version)
    if [[ -n "$version" && -z "${POSTERRAMA_REF:-}" ]] && version_is_newer "$version" "${TARGET#v}"; then
        print_error "$POSTERRAMA_DIR has version $version, which is newer than the latest release. Nothing was changed there."
        exit 1
    fi
    print_status "Downloading Posterrama ${TARGET#v}..."
    if [[ -e "$new_dir" ]]; then
        print_error "$new_dir is left from an earlier attempt. Remove it and run this script again."
        exit 1
    fi
    $SUDO mkdir -m 755 "$new_dir"
    $SUDO chown "$POSTERRAMA_USER:$POSTERRAMA_USER" "$new_dir"
    if ! clone_repository "$new_dir"; then
        $SUDO rm -rf "$new_dir"
        print_error "Could not download Posterrama. Nothing was changed in $POSTERRAMA_DIR."
        exit 1
    fi
    put_in_place "$new_dir"
}

clone_repository() {
    as_posterrama git clone --no-checkout "$REPOSITORY.git" "$1" && fetch_target "$1" && check_out_target "$1"
}

# Swap the installation folder for the new one. The old folder stays as a dated backup, and what does
# not belong to Posterrama itself (settings, media, the home folder of the user) returns to its place.
put_in_place() {
    local new_dir="$1" backup_dir
    backup_dir="$POSTERRAMA_DIR.backup-$(date +%Y%m%d-%H%M%S)"

    if ! $SUDO mv "$POSTERRAMA_DIR" "$backup_dir"; then
        $SUDO rm -rf "$new_dir"
        print_error "$POSTERRAMA_DIR has files in it and cannot be moved. Nothing was changed."
        print_status "Move the folder yourself and run this script again."
        exit 1
    fi
    if ! $SUDO mv "$new_dir" "$POSTERRAMA_DIR"; then
        $SUDO mv "$backup_dir" "$POSTERRAMA_DIR"
        print_error "Could not create the new $POSTERRAMA_DIR. The old one is back in place."
        exit 1
    fi

    if ! bring_back_own_files "$backup_dir"; then
        print_error "Not every file could be put back. They are safe in $backup_dir."
        exit 1
    fi

    # Only works when it is empty: a new user has nothing but a few standard files
    if ! $SUDO rmdir "$backup_dir" 2>/dev/null; then
        print_success "Your settings and media are kept. The old folder is in $backup_dir"
    fi
}

bring_back_own_files() {
    local backup_dir="$1"
    $SUDO find "$backup_dir" -mindepth 1 -maxdepth 1 -print0 | while IFS= read -r -d '' entry; do
        name=$(basename "$entry")
        # What the new version has itself, and what is installed again, stays in the backup
        if [[ "$name" == "node_modules" || -e "$POSTERRAMA_DIR/$name" || -L "$POSTERRAMA_DIR/$name" ]]; then
            continue
        fi
        case "$name" in
            config.json|.env|devices.json|profiles.json|front-row.json)
                # Small and precious: also keep them in the backup
                $SUDO cp -p "$entry" "$POSTERRAMA_DIR/$name" || exit 1
                ;;
            *)
                $SUDO mv "$entry" "$POSTERRAMA_DIR/$name" || exit 1
                ;;
        esac
    done
}

# Function to download and install Posterrama
install_posterrama() {
    print_status "Downloading and installing Posterrama..."
    
    # It is the home folder of the user that downloads
    if [[ ! -d "$POSTERRAMA_DIR" ]]; then
        $SUDO mkdir -p "$POSTERRAMA_DIR"
        $SUDO chown "$POSTERRAMA_USER:$POSTERRAMA_USER" "$POSTERRAMA_DIR"
    fi
    
    download_posterrama
    
    cd $POSTERRAMA_DIR
    
    # Install dependencies
    print_status "Installing Node.js dependencies..."
    
    # Find the actual npm location
    NPM_PATH=$(which npm 2>/dev/null || echo "")
    NODE_PATH=$(which node 2>/dev/null || echo "")
    
    if [[ -z "$NPM_PATH" ]]; then
        print_error "npm not found in current PATH"
        exit 1
    fi
    
    print_status "Using npm at: $NPM_PATH"
    print_status "Using node at: $NODE_PATH"
    
    # Create symlinks in /usr/local/bin so they're accessible to all users
    if [[ ! -L "/usr/local/bin/node" && ! -f "/usr/local/bin/node" ]]; then
        print_status "Creating symlink for node..."
        $SUDO ln -sf "$NODE_PATH" /usr/local/bin/node
    fi
    
    if [[ ! -L "/usr/local/bin/npm" && ! -f "/usr/local/bin/npm" ]]; then
        print_status "Creating symlink for npm..."
        $SUDO ln -sf "$NPM_PATH" /usr/local/bin/npm
    fi
    
    # Ensure binaries are executable by all users
    print_status "Setting proper permissions on Node.js binaries..."
    $SUDO chmod 755 "$NODE_PATH" "$NPM_PATH" 2>/dev/null || true
    $SUDO chmod 755 /usr/local/bin/node /usr/local/bin/npm 2>/dev/null || true
    
    # For root-only systems, ensure the global node_modules directory is accessible
    if [[ "$ROOT_INSTALL" == true ]]; then
        print_status "Configuring for root installation..."
        allow_everyone_to_run_node "$(npm config get prefix 2>/dev/null || echo "/usr/local")"
    fi
    
    # Set up proper PATH in posterrama user's profile
    POSTERRAMA_BASHRC="$POSTERRAMA_DIR/.bashrc"
    if [[ ! -f "$POSTERRAMA_BASHRC" ]] || ! grep -q "/usr/local/bin" "$POSTERRAMA_BASHRC" 2>/dev/null; then
        print_status "Setting up PATH in posterrama user's .bashrc..."
        # Using single quotes intentionally to prevent expansion during echo
        # shellcheck disable=SC2016
        echo 'export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"' | $SUDO tee -a "$POSTERRAMA_BASHRC" > /dev/null
        $SUDO chown $POSTERRAMA_USER:$POSTERRAMA_USER "$POSTERRAMA_BASHRC"
    fi
    
    # Verify the posterrama user can access node and npm
    if [[ "$ROOT_INSTALL" == true ]]; then
        # For root installations, test both as root and as posterrama user
        print_status "Testing Node.js access (root installation mode)..."
        
        if [[ -n "$SUDO" ]]; then
            NODE_TEST=$($SUDO -u $POSTERRAMA_USER bash -l -c "which node 2>/dev/null || echo 'NOT_FOUND'")
            NPM_TEST=$($SUDO -u $POSTERRAMA_USER bash -l -c "which npm 2>/dev/null || echo 'NOT_FOUND'")
        else
            # Running as root, test both direct and user access
            NODE_TEST_ROOT=$(which node 2>/dev/null || echo 'NOT_FOUND')
            NPM_TEST_ROOT=$(which npm 2>/dev/null || echo 'NOT_FOUND')
            NODE_TEST=$(su - $POSTERRAMA_USER -c "which node 2>/dev/null || echo 'NOT_FOUND'")
            NPM_TEST=$(su - $POSTERRAMA_USER -c "which npm 2>/dev/null || echo 'NOT_FOUND'")
            
            print_status "Node accessible to root: $NODE_TEST_ROOT"
            print_status "npm accessible to root: $NPM_TEST_ROOT"
        fi
    else
        # Standard non-root installation
        if [[ -n "$SUDO" ]]; then
            NODE_TEST=$($SUDO -u $POSTERRAMA_USER bash -l -c "which node 2>/dev/null || echo 'NOT_FOUND'")
            NPM_TEST=$($SUDO -u $POSTERRAMA_USER bash -l -c "which npm 2>/dev/null || echo 'NOT_FOUND'")
        else
            NODE_TEST=$(su - $POSTERRAMA_USER -c "which node 2>/dev/null || echo 'NOT_FOUND'")
            NPM_TEST=$(su - $POSTERRAMA_USER -c "which npm 2>/dev/null || echo 'NOT_FOUND'")
        fi
    fi
    
    print_status "Node accessible to posterrama user: $NODE_TEST"
    print_status "npm accessible to posterrama user: $NPM_TEST"
    
    # If still not found, try direct path access
    if [[ "$NPM_TEST" == "NOT_FOUND" ]]; then
        print_warning "npm not found via which, testing direct path access..."
        
        if [[ "$ROOT_INSTALL" == true && -z "$SUDO" ]]; then
            # Running as root, test direct path access
            NPM_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/npm --version >/dev/null 2>&1 && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        elif [[ -n "$SUDO" ]]; then
            NPM_DIRECT_TEST=$($SUDO -u $POSTERRAMA_USER bash -c "/usr/local/bin/npm --version >/dev/null 2>&1 && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        else
            NPM_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/npm --version >/dev/null 2>&1 && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        fi
        
        if [[ "$NPM_DIRECT_TEST" == "DIRECT_ACCESS_OK" ]]; then
            print_status "npm accessible via direct path - continuing..."
        else
            print_warning "npm not accessible via direct path, attempting additional fixes..."
            
            # Additional permissions fix for root installations
            if [[ "$ROOT_INSTALL" == true ]]; then
                print_status "Applying root installation fixes..."
                $SUDO chmod +x /usr/local/bin/node /usr/local/bin/npm 2>/dev/null || true
                
                # Ensure the actual binaries are also executable
                if [[ -f "$NODE_PATH" ]]; then
                    $SUDO chmod 755 "$NODE_PATH" 2>/dev/null || true
                fi
                if [[ -f "$NPM_PATH" ]]; then
                    $SUDO chmod 755 "$NPM_PATH" 2>/dev/null || true
                fi
                
                # Test again
                if [[ -z "$SUDO" ]]; then
                    NPM_FINAL_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/npm --version 2>/dev/null && echo 'OK' || echo 'FAILED'")
                else
                    NPM_FINAL_TEST=$($SUDO -u $POSTERRAMA_USER bash -c "/usr/local/bin/npm --version 2>/dev/null && echo 'OK' || echo 'FAILED'")
                fi
                
                if [[ "$NPM_FINAL_TEST" == "FAILED" ]]; then
                    print_warning "npm still not accessible to posterrama user, will use root for npm operations"
                    USE_ROOT_FOR_NPM=true
                else
                    print_success "npm access fixed for posterrama user"
                    USE_ROOT_FOR_NPM=false
                fi
            else
                print_error "Unable to fix npm access for posterrama user"
                exit 1
            fi
        fi
    else
        USE_ROOT_FOR_NPM=false
    fi
    
    # Run npm install with proper PATH. Not the packages for development: those bring browsers along
    print_status "Running npm install..."
    
    if [[ "$USE_ROOT_FOR_NPM" == true ]]; then
        print_status "Using root for npm operations due to access limitations..."
        cd $POSTERRAMA_DIR
        $SUDO npm install --omit=dev
        # Fix ownership after root npm install
        $SUDO chown -R $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR
    else
        # Use posterrama user for npm install
        if [[ -n "$SUDO" ]]; then
            if $SUDO -u $POSTERRAMA_USER bash -l -c "which npm >/dev/null 2>&1"; then
                $SUDO -u $POSTERRAMA_USER bash -l -c "cd $POSTERRAMA_DIR && npm install --omit=dev"
            else
                # Fallback to direct path
                $SUDO -u $POSTERRAMA_USER bash -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install --omit=dev"
            fi
        else
            if su - $POSTERRAMA_USER -c "which npm >/dev/null 2>&1"; then
                su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && npm install --omit=dev"
            else
                # Fallback to direct path
                su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install --omit=dev"
            fi
        fi
    fi
    
    # Copy configuration file
    if [[ ! -f "$POSTERRAMA_DIR/config.json" ]]; then
        print_status "Creating initial configuration..."
        if [[ -n "$SUDO" ]]; then
            $SUDO -u $POSTERRAMA_USER cp config.example.json config.json
        else
            su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && cp config.example.json config.json"
        fi
    fi
    
    # Set proper permissions
    $SUDO chown -R $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR
    $SUDO chmod +x $POSTERRAMA_DIR/server.js
    
    # Create runtime directories with proper ownership
    print_status "Creating runtime directories with proper ownership..."
    RUNTIME_DIRS=("cache" "image_cache" "logs" "sessions")
    
    for dir in "${RUNTIME_DIRS[@]}"; do
        FULL_DIR_PATH="$POSTERRAMA_DIR/$dir"
        if [[ ! -d "$FULL_DIR_PATH" ]]; then
            print_status "Creating directory: $dir"
            $SUDO mkdir -p "$FULL_DIR_PATH"
        fi
        # Ensure proper ownership and permissions
        $SUDO chown -R $POSTERRAMA_USER:$POSTERRAMA_USER "$FULL_DIR_PATH"
        $SUDO chmod 755 "$FULL_DIR_PATH"
    done
    
    print_success "Runtime directories configured with posterrama user ownership"
    
    # Configure Git safe directory for root access
    if [[ "$ROOT_INSTALL" == true ]]; then
        print_status "Configuring Git safe directory for root access..."
        git config --global --add safe.directory $POSTERRAMA_DIR
        print_success "Git configured to allow root access to posterrama repository"
    fi
    
    print_success "Posterrama installed successfully"
}

# Function to configure firewall
configure_firewall() {
    print_status "Configuring firewall..."
    
    # Check if UFW is available
    if command -v ufw >/dev/null 2>&1; then
        print_status "Configuring UFW firewall..."
        if $SUDO ufw allow $DEFAULT_PORT/tcp; then
            print_success "UFW configured to allow port $DEFAULT_PORT"
        else
            print_warning "UFW did not take it. Please manually allow port $DEFAULT_PORT"
        fi
    # Check if firewalld is available
    elif command -v firewall-cmd >/dev/null 2>&1; then
        print_status "Configuring firewalld..."
        # It can be there without running, and that must not stop the installation
        if $SUDO firewall-cmd --permanent --add-port=$DEFAULT_PORT/tcp && $SUDO firewall-cmd --reload; then
            print_success "Firewalld configured to allow port $DEFAULT_PORT"
        else
            print_warning "Firewalld did not take it. If you use it, please manually allow port $DEFAULT_PORT"
        fi
    else
        print_warning "No supported firewall found. Please manually allow port $DEFAULT_PORT"
    fi
}

# Function to setup PM2 service
setup_service() {
    print_status "Setting up PM2 service..."
    
    cd $POSTERRAMA_DIR
    
    # Find the actual paths for node, npm, and pm2
    NPM_PATH=$(which npm 2>/dev/null || echo "")
    NODE_PATH=$(which node 2>/dev/null || echo "")
    PM2_PATH=$(which pm2 2>/dev/null || echo "")
    
    if [[ -z "$PM2_PATH" ]]; then
        print_error "PM2 not found in current PATH"
        exit 1
    fi
    
    print_status "Using PM2 at: $PM2_PATH"
    
    # Create symlinks for PM2 if needed
    if [[ ! -L "/usr/local/bin/pm2" && ! -f "/usr/local/bin/pm2" ]]; then
        print_status "Creating symlink for pm2..."
        $SUDO ln -sf "$PM2_PATH" /usr/local/bin/pm2
    fi
    
    # Verify PM2 access for posterrama user
    if [[ "$ROOT_INSTALL" == true ]]; then
        print_status "Testing PM2 access (root installation mode)..."
        
        if [[ -z "$SUDO" ]]; then
            # Running as root, test both direct and user access
            PM2_TEST_ROOT=$(which pm2 2>/dev/null || echo 'NOT_FOUND')
            PM2_TEST=$(su - $POSTERRAMA_USER -c "which pm2 2>/dev/null || echo 'NOT_FOUND'")
            print_status "PM2 accessible to root: $PM2_TEST_ROOT"
        else
            PM2_TEST=$($SUDO -u $POSTERRAMA_USER bash -l -c "which pm2 2>/dev/null || echo 'NOT_FOUND'")
        fi
    else
        if [[ -n "$SUDO" ]]; then
            PM2_TEST=$($SUDO -u $POSTERRAMA_USER bash -l -c "which pm2 2>/dev/null || echo 'NOT_FOUND'")
        else
            PM2_TEST=$(su - $POSTERRAMA_USER -c "which pm2 2>/dev/null || echo 'NOT_FOUND'")
        fi
    fi
    
    print_status "PM2 accessible to posterrama user: $PM2_TEST"
    
    # If PM2 not found in PATH, test direct access
    if [[ "$PM2_TEST" == "NOT_FOUND" ]]; then
        print_warning "PM2 not found via which, testing direct path access..."
        
        if [[ "$ROOT_INSTALL" == true && -z "$SUDO" ]]; then
            PM2_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/pm2 --version >/dev/null 2>&1 && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        elif [[ -n "$SUDO" ]]; then
            PM2_DIRECT_TEST=$($SUDO -u $POSTERRAMA_USER bash -c "/usr/local/bin/pm2 --version >/dev/null 2>&1 && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        else
            PM2_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/pm2 --version >/dev/null 2>&1 && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        fi
        
        if [[ "$PM2_DIRECT_TEST" != "DIRECT_ACCESS_OK" ]]; then
            if [[ "$ROOT_INSTALL" == true ]]; then
                print_warning "PM2 not accessible to posterrama user, will use root for PM2 operations"
                USE_ROOT_FOR_PM2=true
            else
                print_error "PM2 not accessible to posterrama user"
                exit 1
            fi
        else
            print_status "PM2 accessible via direct path - continuing..."
            USE_ROOT_FOR_PM2=false
        fi
    else
        USE_ROOT_FOR_PM2=false
    fi
    
    # Start application with PM2
    print_status "Starting application with PM2..."
    
    if [[ "$USE_ROOT_FOR_PM2" == true ]]; then
        print_status "Using root for PM2 operations due to access limitations..."
        cd $POSTERRAMA_DIR
        $SUDO pm2 start ecosystem.config.js
        # Change ownership of PM2 files to posterrama user where possible
        PM2_HOME="/root/.pm2"
        if [[ -d "$PM2_HOME" ]]; then
            print_status "PM2 running as root, service will manage as root user"
        fi
    else
        # Use posterrama user for PM2
        if [[ -n "$SUDO" ]]; then
            if $SUDO -u $POSTERRAMA_USER bash -l -c "which pm2 >/dev/null 2>&1"; then
                $SUDO -u $POSTERRAMA_USER bash -l -c "cd $POSTERRAMA_DIR && pm2 start ecosystem.config.js"
            else
                # Fallback to direct path
                $SUDO -u $POSTERRAMA_USER bash -c "cd $POSTERRAMA_DIR && /usr/local/bin/pm2 start ecosystem.config.js"
            fi
        else
            if su - $POSTERRAMA_USER -c "which pm2 >/dev/null 2>&1"; then
                su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && pm2 start ecosystem.config.js"
            else
                # Fallback to direct path
                su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && /usr/local/bin/pm2 start ecosystem.config.js"
            fi
        fi
    fi
    
    # Save PM2 configuration
    print_status "Saving PM2 configuration..."
    
    if [[ "$USE_ROOT_FOR_PM2" == true ]]; then
        $SUDO pm2 save
    else
        if [[ -n "$SUDO" ]]; then
            if $SUDO -u $POSTERRAMA_USER bash -l -c "which pm2 >/dev/null 2>&1"; then
                $SUDO -u $POSTERRAMA_USER bash -l -c "pm2 save"
            else
                # Fallback to direct path
                $SUDO -u $POSTERRAMA_USER bash -c "/usr/local/bin/pm2 save"
            fi
        else
            if su - $POSTERRAMA_USER -c "which pm2 >/dev/null 2>&1"; then
                su - $POSTERRAMA_USER -c "pm2 save"
            else
                # Fallback to direct path
                su - $POSTERRAMA_USER -c "/usr/local/bin/pm2 save"
            fi
        fi
    fi
    
    # Generate systemd service
    print_status "Generating systemd service..."
    
    if [[ "$USE_ROOT_FOR_PM2" == true ]]; then
        # For root PM2, we need to generate service as root
        $SUDO env PATH="$PATH" "$PM2_PATH" startup systemd -u root --hp /root
        # shellcheck disable=SC2034
        SERVICE_USER="root"
    else
        # Writing the systemd unit needs root; as the posterrama user PM2 only prints a command
        $SUDO env PATH="$PATH" "$PM2_PATH" startup systemd -u $POSTERRAMA_USER --hp $POSTERRAMA_DIR
        # shellcheck disable=SC2034
        SERVICE_USER="$POSTERRAMA_USER"
    fi
    
    # Enable and start the service
    if [[ "$USE_ROOT_FOR_PM2" == true ]]; then
        $SUDO systemctl enable pm2-root
        $SUDO systemctl start pm2-root
    else
        $SUDO systemctl enable pm2-$POSTERRAMA_USER
        $SUDO systemctl start pm2-$POSTERRAMA_USER
    fi
    
    print_success "PM2 service configured and started"
}

# Function to display final information
show_completion_info() {
    local SERVER_IP
    SERVER_IP=$(hostname -I | awk '{print $1}')
    
    echo ""
    echo "=================================================================="
    echo -e "${GREEN}🎉 Posterrama Installation Complete!${NC}"
    echo "=================================================================="
    echo ""
    echo -e "${BLUE}📍 Installation Directory:${NC} $POSTERRAMA_DIR"
    echo -e "${BLUE}👤 System User:${NC} $POSTERRAMA_USER"
    echo -e "${BLUE}🌐 Web Interface:${NC} http://$SERVER_IP:$DEFAULT_PORT"
    echo -e "${BLUE}⚙️  Admin Panel:${NC} http://$SERVER_IP:$DEFAULT_PORT/admin"
    echo ""
    echo -e "${YELLOW}📋 Next Steps:${NC}"
    echo "1. Open the admin panel in your browser"
    echo "2. Complete the initial setup wizard"
    echo "3. Connect your media server"
    echo "4. Configure your display settings"
    echo ""
    echo -e "${YELLOW}🔧 Management Commands:${NC}"
    
    # Determine the correct service name and user
    if [[ -n "$USE_ROOT_FOR_PM2" && "$USE_ROOT_FOR_PM2" == true ]]; then
        SERVICE_NAME="pm2-root"
        PM2_USER="root"
    else
        SERVICE_NAME="pm2-$POSTERRAMA_USER"
        PM2_USER="$POSTERRAMA_USER"
    fi
    
    # Not "git pull": that stops on the files an update from the admin panel has replaced
    echo "• Update:         curl -fsSL $INSTALL_URL | ${SUDO:+$SUDO }bash"
    if [[ -n "$SUDO" ]]; then
        echo "• View status:    ${SUDO} systemctl status $SERVICE_NAME"
        echo "• Stop service:   ${SUDO} systemctl stop $SERVICE_NAME"
        echo "• Start service:  ${SUDO} systemctl start $SERVICE_NAME"
        if [[ "$PM2_USER" == "root" ]]; then
            echo "• View logs:      pm2 logs"
        else
            echo "• View logs:      ${SUDO} -u $PM2_USER pm2 logs"
        fi
    else
        echo "• View status:    systemctl status $SERVICE_NAME"
        echo "• Stop service:   systemctl stop $SERVICE_NAME"
        echo "• Start service:  systemctl start $SERVICE_NAME"
        if [[ "$PM2_USER" == "root" ]]; then
            echo "• View logs:      pm2 logs"
        else
            echo "• View logs:      su - $PM2_USER -c 'pm2 logs'"
        fi
    fi
    echo ""
    echo -e "${GREEN}Enjoy your new digital movie poster display! 🎬${NC}"
    echo "=================================================================="
}

# Function to detect existing installation
detect_existing_installation() {
    # With sudo: the folder can be closed to other users
    if $SUDO test -d "$POSTERRAMA_DIR/.git" && $SUDO test -f "$POSTERRAMA_DIR/package.json"; then
        # Check if it's actually a Posterrama installation (name can be posterrama or posterrama-app)
        if $SUDO grep -qE '"name": "posterrama(-app)?"' "$POSTERRAMA_DIR/package.json" 2>/dev/null; then
            return 0  # Existing installation found
        fi
    fi
    return 1  # No existing installation
}

# Git in the installation folder
app_git() {
    as_posterrama git -C "$POSTERRAMA_DIR" "$@"
}

# Whether this machine is ahead of the latest release. An update from the admin page replaces the files
# and tells git nothing, so look at the version of the files first.
is_ahead_of_target() {
    local version git_version
    if [[ -n "${POSTERRAMA_REF:-}" ]]; then
        return 1
    fi
    version=$(installed_version)
    if [[ "$version" != "${TARGET#v}" ]]; then
        version_is_newer "${version:-0}" "${TARGET#v}"
        return
    fi
    # The same number, but older versions of this script also installed what came after a release
    git_version=$(app_git show HEAD:package.json 2>/dev/null | version_in)
    if [[ "$git_version" != "$version" || "$(app_git rev-parse HEAD | tail -n1)" == "$TARGET_COMMIT" ]]; then
        return 1
    fi
    if [[ "$(app_git rev-parse --is-shallow-repository | tail -n1)" == true ]]; then
        # Without its history git cannot tell which of the two came first
        if ! app_git fetch --quiet --unshallow origin; then
            print_error "Could not download the new version. Nothing was changed in $POSTERRAMA_DIR."
            exit 1
        fi
    fi
    app_git merge-base --is-ancestor "$TARGET_COMMIT" HEAD
}

# Whether the files in the installation folder are those of a version, without changes. Leaves out what
# this script and npm change themselves.
files_are_from() {
    local index="$POSTERRAMA_DIR/.git/posterrama-check" result=1
    if as_posterrama env GIT_INDEX_FILE="$index" git -C "$POSTERRAMA_DIR" read-tree "$1" 2>/dev/null &&
        as_posterrama env GIT_INDEX_FILE="$index" git -C "$POSTERRAMA_DIR" -c core.fileMode=false \
            diff --quiet -- . ':!package-lock.json'; then
        result=0
    fi
    $SUDO rm -f "$index"
    return "$result"
}

# The program is about to be replaced: keep what somebody changed in it as a branch in git
keep_own_changes() {
    local branch saved unchanged=false
    if files_are_from HEAD || files_are_from "refs/tags/v$(installed_version)"; then
        unchanged=true
        if app_git merge-base --is-ancestor HEAD "$TARGET_COMMIT"; then
            return 0
        fi
    fi
    branch="before-${TARGET//\//-}-$(date +%Y%m%d-%H%M%S)"
    saved=$(app_git -c user.name=Posterrama -c user.email=posterrama@localhost stash create | tail -n1) || true
    # In the middle of a merge git saves nothing, and answers with a complaint
    [[ "$saved" =~ ^[0-9a-f]+$ ]] || saved=""
    if app_git branch "$branch" "${saved:-HEAD}" && [[ -n "$saved" || "$unchanged" == true ]]; then
        print_warning "The program was changed on this machine. Those changes are replaced, and kept in git as $branch"
    else
        print_warning "The program was changed on this machine. Those changes are replaced."
    fi
}

# Replace the program with the chosen version. Settings and media are not part of it, but very old
# versions had some of them in git: forget those first, or git would remove them.
replace_program() {
    keep_own_changes
    app_git rm -r --cached --quiet --ignore-unmatch -- config.json .env devices.json profiles.json \
        device-presets.json media sessions cache image_cache logs backups || return 1
    check_out_target "$POSTERRAMA_DIR"
}

# Whether systemd starts the PM2 of this user
has_pm2_service() {
    {
        systemctl list-units --full --all
        systemctl list-unit-files
    } 2>/dev/null | grep -q "pm2-$1.service"
}

# Whether the PM2 of this user is running and has Posterrama. Never ask a PM2 that is not running:
# that starts a second one.
pm2_has_posterrama() {
    local ask=() home pid
    if [[ "$1" == "$POSTERRAMA_USER" ]]; then
        ask=(as_posterrama)
    elif [[ -n "$SUDO" ]]; then
        ask=("$SUDO")
    fi
    # What is between single quotes is for the shell of that user, not for this one
    # shellcheck disable=SC2016
    home=$("${ask[@]}" bash -c 'echo "$HOME"' 2>/dev/null | tail -n1)
    pid=$($SUDO cat "$home/.pm2/pm2.pid" 2>/dev/null) || return 1
    $SUDO kill -0 "$pid" 2>/dev/null || return 1
    # shellcheck disable=SC2016
    "${ask[@]}" bash -c 'export PATH=$PATH:/usr/local/bin:/usr/bin:/bin; pm2 describe posterrama' \
        >/dev/null 2>&1
}

# The user whose PM2 runs Posterrama. A PM2 of root says nothing by itself: it can be there for
# another program, and a second Posterrama in it would fight with the first one.
find_pm2_user() {
    if pm2_has_posterrama "$POSTERRAMA_USER"; then
        echo "$POSTERRAMA_USER"
    elif pm2_has_posterrama root; then
        echo root
    # None of them runs now
    elif has_pm2_service root && ! has_pm2_service "$POSTERRAMA_USER"; then
        echo root
    else
        echo "$POSTERRAMA_USER"
    fi
}

# Function to update existing installation
update_posterrama() {
    print_status "Existing Posterrama installation detected"
    print_status "Performing update..."
    
    local before after ahead=false
    before=$(installed_version)
    print_status "Current version: ${before:-unknown}"

    print_status "Downloading Posterrama ${TARGET#v}..."
    if ! fetch_target "$POSTERRAMA_DIR"; then
        print_error "Could not download the new version. Nothing was changed in $POSTERRAMA_DIR."
        exit 1
    fi
    
    if is_ahead_of_target; then
        ahead=true
    fi
    
    # Backup config before update
    if $SUDO test -f "$POSTERRAMA_DIR/config.json"; then
        print_status "Backing up configuration..."
        $SUDO cp -p "$POSTERRAMA_DIR/config.json" "$POSTERRAMA_DIR/config.json.backup.$(date +%Y%m%d_%H%M%S)"
    fi
    
    if [[ "$ahead" == true ]]; then
        print_warning "This machine has something newer than the latest release (${TARGET#v}), so the program stays as it is."
        print_status "Run this script again after the next release to go on with that."
    elif replace_program; then
        after=$(installed_version)
        if [[ "$before" == "$after" ]]; then
            print_success "Already at version $after"
        else
            print_success "Updated from ${before:-unknown} to $after"
        fi
    else
        print_error "Could not put the new version in place. Your settings and media are safe. Run this script again."
        exit 1
    fi
    
    # Update npm to latest version first
    print_status "Updating npm to latest version..."
    CURRENT_NPM_VERSION=$(npm --version 2>/dev/null || echo "unknown")
    $SUDO npm install -g npm@latest 2>&1 | grep -E "(updated|changed|added)" || true
    UPDATED_NPM_VERSION=$(npm --version 2>/dev/null || echo "unknown")
    
    if [[ "$UPDATED_NPM_VERSION" != "$CURRENT_NPM_VERSION" ]]; then
        print_success "npm updated from $CURRENT_NPM_VERSION to $UPDATED_NPM_VERSION"
    else
        print_status "npm already at latest version $UPDATED_NPM_VERSION"
    fi
    
    # Update dependencies
    print_status "Updating Node.js dependencies..."
    
    # Find npm path
    NPM_PATH=$(which npm 2>/dev/null || echo "")
    if [[ -z "$NPM_PATH" ]]; then
        print_error "npm not found in current PATH"
        exit 1
    fi
    
    # Run npm install
    if [[ -n "$SUDO" ]]; then
        if $SUDO -u $POSTERRAMA_USER bash -l -c "which npm >/dev/null 2>&1"; then
            $SUDO -u $POSTERRAMA_USER bash -l -c "cd $POSTERRAMA_DIR && npm install --omit=dev"
        else
            $SUDO -u $POSTERRAMA_USER bash -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install --omit=dev"
        fi
    else
        if su - $POSTERRAMA_USER -c "which npm >/dev/null 2>&1"; then
            su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && npm install --omit=dev"
        else
            su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install --omit=dev"
        fi
    fi

    # Native modules are built for one Node.js version
    if [[ "$NODE_UPGRADED" == true ]]; then
        print_status "Rebuilding native modules for $(node --version)..."
        if [[ -n "$SUDO" ]]; then
            $SUDO -u $POSTERRAMA_USER bash -c "export PATH=/usr/local/bin:/usr/bin:/bin && cd $POSTERRAMA_DIR && npm rebuild"
        else
            su - $POSTERRAMA_USER -c "export PATH=/usr/local/bin:/usr/bin:/bin && cd $POSTERRAMA_DIR && npm rebuild"
        fi
    fi
    
    # Ensure proper permissions
    $SUDO chown -R $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR
    
    # Restart PM2 application
    print_status "Restarting application..."
    
    PM2_USER=$(find_pm2_user)
    # Earlier versions of this script could start a second one there
    if [[ "$PM2_USER" != "root" ]] && pm2_has_posterrama root; then
        print_warning "The PM2 of root has a second Posterrama. Remove it: ${SUDO:+$SUDO }pm2 delete posterrama && ${SUDO:+$SUDO }pm2 save"
    fi

    # The PM2 daemon keeps running on the old Node.js until it is replaced with "pm2 update"
    if [[ "$NODE_UPGRADED" == true ]]; then
        print_status "Restarting PM2 on the new Node.js..."
        if [[ "$PM2_USER" == "root" ]]; then
            $SUDO pm2 update
        elif [[ -n "$SUDO" ]]; then
            $SUDO -u "$PM2_USER" bash -l -c "PATH=/usr/local/bin:/usr/bin:/bin pm2 update"
        else
            su - "$PM2_USER" -c "PATH=/usr/local/bin:/usr/bin:/bin pm2 update"
        fi
    fi

    # A plain restart keeps the settings PM2 already knows, such as the memory limit: start again
    # from ecosystem.config.js and remember that for the next boot
    local restart="cd $POSTERRAMA_DIR && { pm2 delete posterrama || true; } && pm2 start ecosystem.config.js && pm2 save"
    if [[ "$PM2_USER" == "root" ]]; then
        $SUDO bash -c "$restart"
    elif [[ -n "$SUDO" ]]; then
        $SUDO -u "$PM2_USER" bash -l -c "export PATH=\$PATH:/usr/local/bin:/usr/bin:/bin; $restart"
    else
        su - "$PM2_USER" -c "export PATH=\$PATH:/usr/local/bin:/usr/bin:/bin; $restart"
    fi
    
    print_success "Application restarted successfully"
    
    # A first installation that stopped halfway comes here the second time: do what is left of it
    if [[ "$PM2_USER" != "root" ]] && systemctl list-units >/dev/null 2>&1 &&
        ! has_pm2_service "$POSTERRAMA_USER"; then
        print_status "Posterrama does not start with this machine yet"
        configure_firewall
        setup_service
    fi

    # Show update completion info
    show_update_completion_info
}

# Function to display update completion information
show_update_completion_info() {
    local SERVER_IP
    SERVER_IP=$(hostname -I | awk '{print $1}')
    
    echo ""
    echo "=================================================================="
    echo -e "${GREEN}✅ Posterrama Update Complete!${NC}"
    echo "=================================================================="
    echo ""
    echo -e "${BLUE}📦 Version:${NC} $(installed_version)"
    echo -e "${BLUE}📍 Installation Directory:${NC} $POSTERRAMA_DIR"
    echo -e "${BLUE}🌐 Web Interface:${NC} http://$SERVER_IP:$DEFAULT_PORT"
    echo -e "${BLUE}⚙️  Admin Panel:${NC} http://$SERVER_IP:$DEFAULT_PORT/admin"
    echo ""
    echo -e "${YELLOW}📋 What's New:${NC}"
    echo "• Check the GitHub releases page for changelog"
    echo "• Review your configuration in the admin panel"
    echo "• Configuration backup saved with timestamp"
    echo ""
    
    SERVICE_NAME="pm2-$PM2_USER"
    
    echo -e "${YELLOW}🔧 Management Commands:${NC}"
    if [[ -n "$SUDO" ]]; then
        echo "• View status:    ${SUDO} systemctl status $SERVICE_NAME"
        if [[ "$PM2_USER" == "root" ]]; then
            echo "• View logs:      pm2 logs"
        else
            echo "• View logs:      ${SUDO} -u $PM2_USER pm2 logs"
        fi
    else
        echo "• View status:    systemctl status $SERVICE_NAME"
        if [[ "$PM2_USER" == "root" ]]; then
            echo "• View logs:      pm2 logs"
        else
            echo "• View logs:      su - $PM2_USER -c 'pm2 logs'"
        fi
    fi
    echo ""
    echo -e "${GREEN}Update successful! 🎬${NC}"
    echo "=================================================================="
}

# Main installation function
main() {
    echo "=================================================================="
    echo "🎬 Posterrama Automated Installation & Update"
    echo "=================================================================="
    echo ""
    
    check_root
    repair_lost_permissions /usr/bin
    choose_version
    
    # Check for existing installation first
    if detect_existing_installation; then
        print_success "Existing installation detected at $POSTERRAMA_DIR"
        print_status "Running update mode..."
        echo ""
        
        # Perform minimal checks needed for update
        detect_os
        
        # An older Posterrama may run on a Node.js that the new version no longer supports.
        # Do this before the code changes, so a failure leaves the current install running.
        install_nodejs
        
        # Run update
        update_posterrama
    else
        print_status "No existing installation found"
        print_status "Starting fresh installation..."
        echo ""

        # Perform full installation steps
        detect_os
        install_build_tools
        install_git
        install_jq
        install_nodejs
        install_pm2
        create_user
        install_posterrama
        configure_firewall
        setup_service
        
        # Show completion information
        show_completion_info
    fi
}

# Handle script interruption
trap 'print_error "Installation interrupted"; exit 1' INT TERM

# Run main function. The tests load the functions without running them.
if [[ "${POSTERRAMA_INSTALL_FUNCTIONS_ONLY:-}" != "true" ]]; then
    main "$@"
fi
