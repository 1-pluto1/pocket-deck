#!/usr/bin/env bash
set -euo pipefail

# One-command installer for PocketDeck Daemon on any Linux/macOS server
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BIN_DIR="${HOME}/.local/bin"

echo "=== Installing PocketDeck from $ROOT_DIR ==="
command -v node >/dev/null 2>&1 || { echo "Error: Node.js >= 20 is required."; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "Error: pnpm is required (npm i -g pnpm or corepack enable)."; exit 1; }

cd "$ROOT_DIR"
pnpm install
pnpm build

mkdir -p "$BIN_DIR"
cat <<EOF > "${BIN_DIR}/pocket-deck"
#!/usr/bin/env bash
exec "$(command -v node)" "${ROOT_DIR}/packages/daemon/dist/cli.js" "\$@"
EOF
chmod +x "${BIN_DIR}/pocket-deck"

echo ""
echo "Installed CLI wrapper: ${BIN_DIR}/pocket-deck"
"${BIN_DIR}/pocket-deck" doctor
echo ""
echo "Start daemon with:"
echo "  pocket-deck start --cwd \"\${HOME}/code\" --allowed-root \"\${HOME}/code\""
