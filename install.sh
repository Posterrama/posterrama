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
REQUIRED_NODE_MAJOR=22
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
        OS=$NAME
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

# Major version of a node binary, or 0 when it does not run
node_major() {
    local version
    version=$("$1" --version 2>/dev/null | sed 's/^v//' | cut -d. -f1)
    if [[ "$version" =~ ^[0-9]+$ ]]; then
        echo "$version"
    else
        echo 0
    fi
}

# An older node in /usr/local/bin comes first in the PATH of the posterrama user: replace it
refresh_local_node() {
    local local_node="/usr/local/bin/node"
    local system_node="/usr/bin/node"

    if [[ ! -e "$local_node" && ! -L "$local_node" ]]; then
        return 0
    fi
    if [[ $(node_major "$local_node") -ge $REQUIRED_NODE_MAJOR || ! -x "$system_node" ]]; then
        return 0
    fi

    if [[ ! -L "$local_node" ]]; then
        print_status "Keeping the old $local_node as $local_node.old"
        $SUDO mv -f "$local_node" "$local_node.old"
    fi
    print_status "Pointing $local_node to the new Node.js"
    $SUDO ln -sf "$system_node" "$local_node"
}

# Function to install Node.js, or to upgrade a version that is too old
install_nodejs() {
    print_status "Checking Node.js..."
    local PREVIOUS_NODE_VERSION=""
    
    # Check if Node.js is already installed
    if command -v node >/dev/null 2>&1; then
        NODE_VERSION=$(node --version | sed 's/v//')
        MAJOR_VERSION=$(echo "$NODE_VERSION" | cut -d. -f1)
        
        if [[ $MAJOR_VERSION -ge $REQUIRED_NODE_MAJOR ]]; then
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
            print_warning "Node.js $NODE_VERSION is too old: Posterrama needs version $REQUIRED_NODE_MAJOR or newer"
            print_status "Upgrading Node.js to the current LTS version. Other programs on this machine will use it too."
        fi
    fi
    
    # Install Node.js based on OS
    case $OS in
        "Ubuntu"|"Debian"*)
            curl -fsSL https://deb.nodesource.com/setup_lts.x | $SUDO bash -
            $SUDO apt-get install -y nodejs
            ;;
        "CentOS"*|"Red Hat"*|"Rocky"*|"AlmaLinux"*)
            curl -fsSL https://rpm.nodesource.com/setup_lts.x | $SUDO bash -
            $SUDO yum install -y nodejs
            ;;
        "Fedora"*)
            curl -fsSL https://rpm.nodesource.com/setup_lts.x | $SUDO bash -
            $SUDO dnf install -y nodejs
            ;;
        *)
            print_error "Unsupported OS for automatic Node.js installation: $OS"
            print_status "Please install Node.js $REQUIRED_NODE_MAJOR or newer manually from https://nodejs.org/"
            exit 1
            ;;
    esac
    
    # Update PATH to include Node.js binaries
    export PATH="/usr/bin:/usr/local/bin:$PATH"
    hash -r
    refresh_local_node
    
    # Verify installation
    if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
        NODE_VERSION=$(node --version)
        if [[ $(node_major node) -lt $REQUIRED_NODE_MAJOR ]]; then
            print_error "Node.js is still $NODE_VERSION at $(command -v node), but Posterrama needs version $REQUIRED_NODE_MAJOR or newer"
            print_status "Install it manually from https://nodejs.org/ and run this script again. Nothing was changed in $POSTERRAMA_DIR."
            exit 1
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
            
            # Ensure global node_modules PM2 directory is accessible
            NPM_GLOBAL_DIR=$(npm config get prefix 2>/dev/null || echo "/usr/local")
            if [[ -d "$NPM_GLOBAL_DIR/lib/node_modules/pm2" ]]; then
                $SUDO chmod -R 755 "$NPM_GLOBAL_DIR/lib/node_modules/pm2" 2>/dev/null || true
            fi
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

# Function to download and install Posterrama
install_posterrama() {
    print_status "Downloading and installing Posterrama..."
    
    # Create directory if it doesn't exist and set proper ownership
    if [[ ! -d "$POSTERRAMA_DIR" ]]; then
        $SUDO mkdir -p $POSTERRAMA_DIR
        $SUDO chown $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR
    else
        # Directory exists, ensure proper ownership
        $SUDO chown -R $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR
    fi
    
    # Clone repository
    if [[ -d "$POSTERRAMA_DIR/.git" ]]; then
        print_status "Updating existing Posterrama installation..."
        if [[ -n "$SUDO" ]]; then
            $SUDO -u $POSTERRAMA_USER git -C $POSTERRAMA_DIR pull
        else
            su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && git pull"
        fi
    else
        print_status "Cloning Posterrama repository..."
        # Remove any existing files first
        if [[ "$(ls -A $POSTERRAMA_DIR 2>/dev/null)" ]]; then
            print_status "Cleaning existing directory..."
            $SUDO rm -rf $POSTERRAMA_DIR/*
            $SUDO rm -rf $POSTERRAMA_DIR/.*  2>/dev/null || true
        fi
        
        if [[ -n "$SUDO" ]]; then
            $SUDO -u $POSTERRAMA_USER git clone https://github.com/Posterrama/posterrama.git $POSTERRAMA_DIR
        else
            su - $POSTERRAMA_USER -c "git clone https://github.com/Posterrama/posterrama.git $POSTERRAMA_DIR"
        fi
    fi
    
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
        # Find npm global directory
        NPM_GLOBAL_DIR=$(npm config get prefix 2>/dev/null || echo "/usr/local")
        if [[ -d "$NPM_GLOBAL_DIR/lib/node_modules" ]]; then
            $SUDO chmod -R 755 "$NPM_GLOBAL_DIR/lib/node_modules" 2>/dev/null || true
        fi
        if [[ -d "$NPM_GLOBAL_DIR/bin" ]]; then
            $SUDO chmod -R 755 "$NPM_GLOBAL_DIR/bin" 2>/dev/null || true
        fi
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
            NPM_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/npm --version 2>/dev/null && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        elif [[ -n "$SUDO" ]]; then
            NPM_DIRECT_TEST=$($SUDO -u $POSTERRAMA_USER bash -c "/usr/local/bin/npm --version 2>/dev/null && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        else
            NPM_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/npm --version 2>/dev/null && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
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
    
    # Run npm install with proper PATH
    print_status "Running npm install..."
    
    if [[ "$USE_ROOT_FOR_NPM" == true ]]; then
        print_status "Using root for npm operations due to access limitations..."
        cd $POSTERRAMA_DIR
        $SUDO npm install
        # Fix ownership after root npm install
        $SUDO chown -R $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR
    else
        # Use posterrama user for npm install
        if [[ -n "$SUDO" ]]; then
            if $SUDO -u $POSTERRAMA_USER bash -l -c "which npm >/dev/null 2>&1"; then
                $SUDO -u $POSTERRAMA_USER bash -l -c "cd $POSTERRAMA_DIR && npm install"
            else
                # Fallback to direct path
                $SUDO -u $POSTERRAMA_USER bash -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install"
            fi
        else
            if su - $POSTERRAMA_USER -c "which npm >/dev/null 2>&1"; then
                su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && npm install"
            else
                # Fallback to direct path
                su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install"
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
        $SUDO ufw allow $DEFAULT_PORT/tcp
        print_success "UFW configured to allow port $DEFAULT_PORT"
    # Check if firewalld is available
    elif command -v firewall-cmd >/dev/null 2>&1; then
        print_status "Configuring firewalld..."
        $SUDO firewall-cmd --permanent --add-port=$DEFAULT_PORT/tcp
        $SUDO firewall-cmd --reload
        print_success "Firewalld configured to allow port $DEFAULT_PORT"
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
            PM2_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/pm2 --version 2>/dev/null && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        elif [[ -n "$SUDO" ]]; then
            PM2_DIRECT_TEST=$($SUDO -u $POSTERRAMA_USER bash -c "/usr/local/bin/pm2 --version 2>/dev/null && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
        else
            PM2_DIRECT_TEST=$(su - $POSTERRAMA_USER -c "/usr/local/bin/pm2 --version 2>/dev/null && echo 'DIRECT_ACCESS_OK' || echo 'DIRECT_ACCESS_FAILED'")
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
    echo "3. Connect your Plex server"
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
    
    if [[ -n "$SUDO" ]]; then
        echo "• View status:    ${SUDO} systemctl status $SERVICE_NAME"
        echo "• Stop service:   ${SUDO} systemctl stop $SERVICE_NAME"
        echo "• Start service:  ${SUDO} systemctl start $SERVICE_NAME"
        if [[ "$PM2_USER" == "root" ]]; then
            echo "• View logs:      pm2 logs"
            echo "• Update:         cd $POSTERRAMA_DIR && git pull && npm install && pm2 restart all && chown -R $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR"
        else
            echo "• View logs:      ${SUDO} -u $PM2_USER pm2 logs"
            echo "• Update:         cd $POSTERRAMA_DIR && ${SUDO} -u $POSTERRAMA_USER git pull && ${SUDO} -u $POSTERRAMA_USER npm install && ${SUDO} -u $PM2_USER pm2 restart all"
        fi
    else
        echo "• View status:    systemctl status $SERVICE_NAME"
        echo "• Stop service:   systemctl stop $SERVICE_NAME"
        echo "• Start service:  systemctl start $SERVICE_NAME"
        if [[ "$PM2_USER" == "root" ]]; then
            echo "• View logs:      pm2 logs"
            echo "• Update:         cd $POSTERRAMA_DIR && git pull && npm install && pm2 restart all && chown -R $POSTERRAMA_USER:$POSTERRAMA_USER $POSTERRAMA_DIR"
        else
            echo "• View logs:      su - $PM2_USER -c 'pm2 logs'"
            echo "• Update:         cd $POSTERRAMA_DIR && su - $POSTERRAMA_USER -c 'git pull && npm install' && su - $PM2_USER -c 'pm2 restart all'"
        fi
    fi
    echo ""
    echo -e "${GREEN}Enjoy your new digital movie poster display! 🎬${NC}"
    echo "=================================================================="
}

# Function to configure system limits and disable core dumps
configure_system_limits() {
    print_status "Configuring system limits and security settings..."
    
    # Disable core dumps to prevent large dump files (5GB+)
    print_status "Disabling core dumps..."
    
    # Add to limits.conf if not already present
    if ! grep -q "\\* soft core 0" /etc/security/limits.conf 2>/dev/null; then
        echo "* soft core 0" | $SUDO tee -a /etc/security/limits.conf > /dev/null
        echo "* hard core 0" | $SUDO tee -a /etc/security/limits.conf > /dev/null
        print_success "Core dumps disabled in /etc/security/limits.conf"
    else
        print_success "Core dumps already disabled"
    fi
    
    # Also disable for current session
    ulimit -c 0 2>/dev/null || true
    
    # Add to sysctl for permanent effect
    if [[ -w /etc/sysctl.conf ]] || [[ -n "$SUDO" ]]; then
        if ! grep -q "kernel.core_pattern" /etc/sysctl.conf 2>/dev/null; then
            echo "kernel.core_pattern=|/bin/false" | $SUDO tee -a /etc/sysctl.conf > /dev/null
            $SUDO sysctl -p > /dev/null 2>&1 || true
            print_success "Core dumps disabled via sysctl"
        fi
    fi
    
    print_success "✅ System limits configured successfully"
}

# Function to detect existing installation
detect_existing_installation() {
    if [[ -d "$POSTERRAMA_DIR/.git" ]] && [[ -f "$POSTERRAMA_DIR/package.json" ]]; then
        # Check if it's actually a Posterrama installation (name can be posterrama or posterrama-app)
        if grep -qE '"name": "posterrama(-app)?"' "$POSTERRAMA_DIR/package.json" 2>/dev/null; then
            return 0  # Existing installation found
        fi
    fi
    return 1  # No existing installation
}

# Function to update existing installation
update_posterrama() {
    print_status "Existing Posterrama installation detected"
    print_status "Performing update..."
    
    cd $POSTERRAMA_DIR
    
    # Get current version/commit before update
    CURRENT_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
    print_status "Current version: $CURRENT_COMMIT"
    
    # Backup config before update
    if [[ -f "$POSTERRAMA_DIR/config.json" ]]; then
        print_status "Backing up configuration..."
        $SUDO cp config.json "config.json.backup.$(date +%Y%m%d_%H%M%S)"
    fi
    
    # Pull latest changes
    print_status "Pulling latest changes from repository..."
    if [[ -n "$SUDO" ]]; then
        $SUDO -u $POSTERRAMA_USER git -C $POSTERRAMA_DIR fetch --all
        $SUDO -u $POSTERRAMA_USER git -C $POSTERRAMA_DIR reset --hard origin/main
    else
        su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && git fetch --all && git reset --hard origin/main"
    fi
    
    NEW_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
    
    if [[ "$CURRENT_COMMIT" == "$NEW_COMMIT" ]]; then
        print_success "Already at latest version ($NEW_COMMIT)"
    else
        print_success "Updated from $CURRENT_COMMIT to $NEW_COMMIT"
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
            $SUDO -u $POSTERRAMA_USER bash -l -c "cd $POSTERRAMA_DIR && npm install"
        else
            $SUDO -u $POSTERRAMA_USER bash -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install"
        fi
    else
        if su - $POSTERRAMA_USER -c "which npm >/dev/null 2>&1"; then
            su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && npm install"
        else
            su - $POSTERRAMA_USER -c "cd $POSTERRAMA_DIR && /usr/local/bin/npm install"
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
    
    # Detect PM2 user (check which systemd service exists)
    if systemctl list-units --full --all | grep -q "pm2-root.service"; then
        PM2_USER="root"
        # shellcheck disable=SC2034
        PM2_SERVICE="pm2-root"
    elif systemctl list-units --full --all | grep -q "pm2-$POSTERRAMA_USER.service"; then
        PM2_USER="$POSTERRAMA_USER"
        # shellcheck disable=SC2034
        PM2_SERVICE="pm2-$POSTERRAMA_USER"
    else
        print_warning "Could not detect PM2 service, attempting restart as $POSTERRAMA_USER"
        PM2_USER="$POSTERRAMA_USER"
        # shellcheck disable=SC2034
        PM2_SERVICE="pm2-$POSTERRAMA_USER"
    fi
    
    # The PM2 daemon keeps running on the old Node.js until it is replaced with "pm2 update"
    if [[ "$NODE_UPGRADED" == true ]]; then
        print_status "Restarting PM2 on the new Node.js..."
        if [[ "$PM2_USER" == "root" ]]; then
            $SUDO pm2 update
        elif [[ -n "$SUDO" ]]; then
            $SUDO -u $PM2_USER bash -l -c "PATH=/usr/local/bin:/usr/bin:/bin pm2 update"
        else
            su - $PM2_USER -c "PATH=/usr/local/bin:/usr/bin:/bin pm2 update"
        fi
    fi

    if [[ "$PM2_USER" == "root" ]]; then
        $SUDO pm2 restart all
    else
        if [[ -n "$SUDO" ]]; then
            if $SUDO -u $PM2_USER bash -l -c "which pm2 >/dev/null 2>&1"; then
                $SUDO -u $PM2_USER bash -l -c "pm2 restart all"
            else
                $SUDO -u $PM2_USER bash -c "/usr/local/bin/pm2 restart all"
            fi
        else
            if su - $PM2_USER -c "which pm2 >/dev/null 2>&1"; then
                su - $PM2_USER -c "pm2 restart all"
            else
                su - $PM2_USER -c "/usr/local/bin/pm2 restart all"
            fi
        fi
    fi
    
    print_success "Application restarted successfully"
    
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
    echo -e "${BLUE}📦 Updated to:${NC} $(git -C $POSTERRAMA_DIR rev-parse --short HEAD 2>/dev/null || echo 'latest')"
    echo -e "${BLUE}📍 Installation Directory:${NC} $POSTERRAMA_DIR"
    echo -e "${BLUE}🌐 Web Interface:${NC} http://$SERVER_IP:$DEFAULT_PORT"
    echo -e "${BLUE}⚙️  Admin Panel:${NC} http://$SERVER_IP:$DEFAULT_PORT/admin"
    echo ""
    echo -e "${YELLOW}📋 What's New:${NC}"
    echo "• Check the GitHub releases page for changelog"
    echo "• Review your configuration in the admin panel"
    echo "• Configuration backup saved with timestamp"
    echo ""
    
    # Determine the correct service name and user
    if systemctl list-units --full --all | grep -q "pm2-root.service"; then
        SERVICE_NAME="pm2-root"
        PM2_USER="root"
    else
        SERVICE_NAME="pm2-$POSTERRAMA_USER"
        PM2_USER="$POSTERRAMA_USER"
    fi
    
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
    
    # Check for existing installation first
    if detect_existing_installation; then
        print_success "Existing installation detected at $POSTERRAMA_DIR"
        print_status "Running update mode..."
        echo ""
        
        # Perform minimal checks needed for update
        check_root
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

        # ------------------------------------------------------------------
        # NOTE (2025-09-17): See install.txt for advanced guidance.
        # Potential future enhancements (not implemented here to avoid
        # behavioral changes in an automated update):
        #   * Add flag parsing (e.g. --no-firewall, --user <name>, --no-pm2)
        #   * Prefer `npm ci` when package-lock.json present for reproducible builds
        #   * Emit POSTERRAMA_AUTO_CHOWN / POSTERRAMA_DROP_PRIVS usage tips in
        #     completion banner if root created files on first run
        #   * Optional integrity verification when switching from git clone to
        #     release tarball installs
        # These are documented in install.txt so operators can plan.
        # ------------------------------------------------------------------
        
        # Perform full installation steps
        check_root
        detect_os
        configure_system_limits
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

# Run main function
main "$@"
