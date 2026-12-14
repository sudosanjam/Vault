#!/usr/bin/env bash
# ==============================================================================
# Vault - Termux (Android) Server Launcher
# Launches the Vault backend and opens your Android web browser.
# ==============================================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PROJECT_ROOT="$REPO_ROOT/vault-app"
BACKEND_DIR="$PROJECT_ROOT/backend"
VENV_PYTHON="$BACKEND_DIR/venv/bin/python"

HOST_IP="127.0.0.1"
PORT=8000
NO_BROWSER=false

# ANSI colors
CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
GRAY='\033[0;90m'
NC='\033[0m'

# Check if setup is needed
if [ ! -f "$VENV_PYTHON" ] || [ ! -f "$PROJECT_ROOT/frontend/dist/index.html" ] || ! "$VENV_PYTHON" -c "import fastapi, uvicorn" >/dev/null 2>&1; then
    echo -e "${YELLOW}[!] Setup incomplete or environment not detected. Running install_termux.sh...${NC}"
    exec "$SCRIPT_DIR/install_termux.sh"
fi

# Parse options
while [[ $# -gt 0 ]]; do
    case "$1" in
        --host)
            HOST_IP="$2"
            shift 2
            ;;
        --port)
            PORT="$2"
            shift 2
            ;;
        --no-browser)
            NO_BROWSER=true
            shift
            ;;
        *)
            shift
            ;;
    esac
done

# Ensure Termux has Android shared/internal storage access when available
if command -v termux-setup-storage >/dev/null 2>&1 && [ ! -d "$HOME/storage/shared" ]; then
    echo -e "${YELLOW}[INFO] Granting Termux access to Android internal storage (tap Allow if prompted)...${NC}"
    termux-setup-storage || true
    sleep 1
fi

# Resolve active vault directory
# Check if persistent session file specifies custom vault first
if [ -z "$VAULT_DIRECTORY" ] && [ -f "$REPO_ROOT/vault_session.json" ]; then
    SAVED_PATH=$(grep '"active_vault_path"' "$REPO_ROOT/vault_session.json" 2>/dev/null | sed -E 's/.*"active_vault_path": *"([^"]+)".*/\1/' || true)
    if [ -n "$SAVED_PATH" ] && [ -d "$SAVED_PATH" ]; then
        VAULT_DIRECTORY="$SAVED_PATH"
    fi
fi

# If Android shared storage is set up, prefer storing in shared Documents or local
if [ -z "$VAULT_DIRECTORY" ]; then
    if [ -d "$HOME/storage/shared/Documents/Vault" ]; then
        VAULT_DIRECTORY="$HOME/storage/shared/Documents/Vault"
    elif [ -d "$REPO_ROOT/VaultSample" ]; then
        VAULT_DIRECTORY="$REPO_ROOT/VaultSample"
    else
        VAULT_DIRECTORY="$REPO_ROOT/VaultData"
    fi
fi

if [ ! -d "$VAULT_DIRECTORY" ]; then
    if ! mkdir -p "$VAULT_DIRECTORY" 2>/dev/null; then
        echo -e "${YELLOW}[WARN] Cannot access or create vault directory: $VAULT_DIRECTORY (Permission denied)${NC}"
        echo -e "${YELLOW}[TIP]  To use Android internal storage (/storage/emulated/0):${NC}"
        echo -e "       1. Run ${CYAN}termux-setup-storage${NC} and tap Allow"
        echo -e "       2. In Android Settings -> Apps -> Termux -> Permissions -> Files -> Allow all files"
        echo -e "${YELLOW}[INFO] Falling back to local Termux vault: $REPO_ROOT/VaultData${NC}"
        VAULT_DIRECTORY="$REPO_ROOT/VaultData"
        mkdir -p "$VAULT_DIRECTORY"
    fi
fi
export VAULT_DIRECTORY
export VAULT_PATH="$VAULT_DIRECTORY"
export VAULT_HOST="$HOST_IP"
export VAULT_PORT="$PORT"
if [ "$HOST_IP" != "127.0.0.1" ] && [ "$HOST_IP" != "localhost" ]; then
    export VAULT_ALLOW_LAN="true"
else
    export VAULT_ALLOW_LAN="false"
fi

# Check if Vault (or another process) is already listening on $PORT
# (Do not rely on `ss`, which is often missing or blocked by SELinux on Android)
HEALTH_RESP=""
if command -v curl >/dev/null 2>&1; then
    HEALTH_RESP=$(curl -s -m 2 "http://127.0.0.1:$PORT/health" 2>/dev/null || true)
elif [ -x "$VENV_PYTHON" ]; then
    HEALTH_RESP=$("$VENV_PYTHON" -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:$PORT/health', timeout=2).read().decode())" 2>/dev/null || true)
fi

open_android_browser() {
    local browser_host="$HOST_IP"
    if [ "$browser_host" = "0.0.0.0" ]; then
        browser_host="127.0.0.1"
    fi
    local url="http://${browser_host}:${PORT}"
    if [ "$NO_BROWSER" = true ]; then
        return
    fi

    # Wait for server to become responsive
    (
        for i in $(seq 1 30); do
            sleep 0.4
            if curl -s -m 1 "$url/health" >/dev/null 2>&1; then
                # Attempt Termux URL opener
                if command -v termux-open-url >/dev/null 2>&1; then
                    termux-open-url "$url" >/dev/null 2>&1 &
                elif command -v am >/dev/null 2>&1; then
                    am start -a android.intent.action.VIEW -d "$url" >/dev/null 2>&1 &
                elif command -v xdg-open >/dev/null 2>&1; then
                    xdg-open "$url" >/dev/null 2>&1 &
                fi
                break
            fi
        done
    ) &
}

if echo "$HEALTH_RESP" | grep -q '"app":"Vault"'; then
    echo -e "${CYAN}========================================================${NC}"
    echo -e "${CYAN}[INFO] Vault is already running on http://127.0.0.1:$PORT!${NC}"
    echo -e "${CYAN}========================================================${NC}"
    open_android_browser
    echo -e "Opening Android browser..."
    echo -e "To stop Vault, run: ${YELLOW}./install/termux/stop_termux.sh${NC}"
    exit 0
fi

# Check if another process is holding the port
PORT_BUSY=false
if [ -x "$VENV_PYTHON" ]; then
    if "$VENV_PYTHON" -c "import socket, sys; s=socket.socket(); s.settimeout(0.5); sys.exit(0 if s.connect_ex(('127.0.0.1', int('$PORT'))) == 0 else 1)" 2>/dev/null; then
        PORT_BUSY=true
    fi
fi

if [ "$PORT_BUSY" = true ]; then
    echo -e "${YELLOW}[WARN] Port $PORT is already in use. Attempting to stop previous Vault instance...${NC}"
    "$SCRIPT_DIR/stop_termux.sh" "$PORT" >/dev/null 2>&1 || true
    sleep 1
    if "$VENV_PYTHON" -c "import socket, sys; s=socket.socket(); s.settimeout(0.5); sys.exit(0 if s.connect_ex(('127.0.0.1', int('$PORT'))) == 0 else 1)" 2>/dev/null; then
        echo -e "${YELLOW}[ERROR] Port $PORT is still occupied by another process.${NC}"
        echo -e "Run ${CYAN}./install/termux/start_termux.sh --port 8001${NC} to use a different port."
        exit 1
    fi
fi

echo -e "\n${CYAN}========================================================${NC}"
echo -e "${CYAN}              VAULT - Running on Android                ${NC}"
echo -e "${CYAN}   Local-First Personal Knowledge Graph (Termux)        ${NC}"
echo -e "${CYAN}========================================================${NC}"
echo -e "Active Vault Root : ${GREEN}$VAULT_DIRECTORY${NC}"
echo -e "Listening Address : ${GREEN}http://${HOST_IP}:${PORT}${NC}"
echo -e "Single-Origin SPA : ${GRAY}Enabled (frontend/dist)${NC}"
echo -e "${CYAN}========================================================${NC}\n"

open_android_browser

cd "$BACKEND_DIR"
exec "$VENV_PYTHON" -m uvicorn app.main:app --host "$HOST_IP" --port "$PORT" --log-level info
