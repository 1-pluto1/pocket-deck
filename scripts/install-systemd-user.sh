#!/usr/bin/env bash
set -euo pipefail

# Installs systemd --user units for PocketDeck daemon (and cloudflared tunnel if configured)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_BIN="$(command -v node)"
UNIT_DIR="${HOME}/.config/systemd/user"
WORKSPACE_ROOT="${1:-${HOME}/code}"
HOST_BIND="${2:-127.0.0.1}"
PORT_BIND="${3:-8787}"

mkdir -p "$UNIT_DIR" "${HOME}/.local/share/pocket-deck"

cat <<EOF > "${UNIT_DIR}/pocket-deck.service"
[Unit]
Description=PocketDeck Remote Control Daemon
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${ROOT_DIR}
ExecStart=${NODE_BIN} ${ROOT_DIR}/packages/daemon/dist/cli.js start --host ${HOST_BIND} --port ${PORT_BIND} --cwd ${WORKSPACE_ROOT} --allowed-root ${WORKSPACE_ROOT}
Restart=always
RestartSec=3
Environment=PATH=${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF

if [ -x "${HOME}/.local/bin/cloudflared" ] && [ -f "${HOME}/.cloudflared/config.yml" ]; then
  cat <<EOF > "${UNIT_DIR}/pocket-deck-tunnel.service"
[Unit]
Description=PocketDeck Cloudflare Tunnel
After=network-online.target pocket-deck.service
Wants=pocket-deck.service

[Service]
Type=simple
ExecStart=${HOME}/.local/bin/cloudflared tunnel --config ${HOME}/.cloudflared/config.yml run pocket-deck
Restart=always
RestartSec=5
Environment=PATH=${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF
fi

systemctl --user daemon-reload
systemctl --user enable --now pocket-deck.service
if [ -f "${UNIT_DIR}/pocket-deck-tunnel.service" ]; then
  systemctl --user enable --now pocket-deck-tunnel.service
fi
loginctl enable-linger "$USER" 2>/dev/null || true

echo "=== systemd --user status ==="
systemctl --user is-active pocket-deck.service
if [ -f "${UNIT_DIR}/pocket-deck-tunnel.service" ]; then
  systemctl --user is-active pocket-deck-tunnel.service
fi
