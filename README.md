<div align="center">
  <img src="docs/assets/pocketdeck-logo.png" alt="PocketDeck Logo" width="112" height="112" />
  <h1>PocketDeck</h1>
  <p><strong>A simple, self-hosted pocket remote for Claude Code, Codex, and AGY.</strong></p>
  <p><strong>English</strong> | <a href="README.zh-CN.md">简体中文</a></p>

  <p>
    <a href="https://1-pluto1.github.io/pocket-deck/"><img src="https://img.shields.io/badge/Live%20Demo-Try%20in%20Browser-4d669e?style=for-the-badge" alt="Live Demo" /></a>
  </p>

  <p>
    <a href="https://github.com/1-pluto1/pocket-deck/actions/workflows/ci.yml"><img src="https://github.com/1-pluto1/pocket-deck/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/1-pluto1/pocket-deck/actions/workflows/android-apk.yml"><img src="https://github.com/1-pluto1/pocket-deck/actions/workflows/android-apk.yml/badge.svg" alt="Android APK" /></a>
    <img src="https://img.shields.io/badge/License-MIT-4d669e" alt="License: MIT" />
    <img src="https://img.shields.io/badge/Android-Zero%20GMS-3f9a6b" alt="Zero GMS" />
    <img src="https://img.shields.io/badge/CLI-Native%20Zero%20ACP-b2826c" alt="Zero ACP" />
    <img src="https://img.shields.io/badge/PTY-Zero%20node--gyp-f59e0b" alt="Zero node-gyp" />
  </p>
</div>

---

PocketDeck turns any Linux or macOS dev box into a mobile-friendly remote control deck for your AI coding agents. One lightweight Node.js daemon serves the HTTP/WebSocket API and a minimalist **sketch-paper** PWA (and optional Zero-GMS Android APK) — no cloud account, no protocol middleware, and no native C++ build chain.

> **Want to feel the mobile UX first?** Open the **[Live Interactive Demo](https://1-pluto1.github.io/pocket-deck/)** directly on your phone or desktop — zero server required. Test the interactive choice modal, `/` slash commands, 1-tap `/model` switching, fullscreen Markdown tables, 3-tab PC terminal keyboard, and Git Diff viewer.

## Why PocketDeck?

Built around the **Three-Zero Rule** to stay simple, reliable, and hackable:

1. **Zero-ACP (100% Native CLI)** — Drives native `claude`, `codex`, and `agy` directly (with first-class [`herdr`](https://github.com/herdr) live-agent integration or standalone CLI sessions). No lossy protocol wrapper, full native tools and session resume intact.
2. **Zero-GMS / Zero-Firebase** — Open the PWA in any mobile browser or install the ~4 MB Capacitor Android APK with zero Google Play Services or Firebase dependencies (enforced in CI). Push alerts work via `ntfy`, ServerChan, custom webhooks, or local notifications.
3. **Zero `node-gyp`** — Real resizeable (`TIOCSWINSZ`) PTY terminals run through a Python 3 standard-library `pty`/`termios` bridge, so `pnpm install` never fails on minimal servers without C++ compilers.

## Features

### 1. Mobile-First Agent Chat
- **Live Interactive Agents & Standalone Sessions**: Monitor and steer running `herdr` agents (`agy` / `claude` / `codex`) with incremental native transcript streaming, AGY canonical parent-session & active subagent status resolution, or launch standalone managed CLI sessions and import local history.
- **Calm 4-Group Triage & Immersive Single-Header UI**: Clean status grouping (`Needs Approval` → `Working` → unreviewed `Done` with 1-tap ack → collapsed `Idle`), auto-hidden bottom navigation inside conversations/readers, and 1-tap **Stop (`Esc`)** right on the empty composer bar while an agent is working.
- **Interactive Choice & Approval Modal**: Detects pending agent questions and terminal approval prompts and surfaces a clean 1-tap choice sheet (single-select, multi-select, custom reply, or `Esc` cancel).
- **Slash Commands, File Jumps & 1-Tap Model Switching**: Type `/` for command autocomplete, tap `file://#L` chips to jump straight to the matching line in the file reader (`←` returns to chat), switch models with 1 tap, or run background `/compact` directly.
- **Built for Reading on Phones**: Collapsible tool-call traces (capped so long runs never lock scrolling), KaTeX math rendering, horizontal-scroll & **fullscreen Markdown table viewer**, direct clipboard screenshot paste & file upload, and per-conversation drafts.

### 2. Live Agent Terminal + Built-In Desktop Keyboard
- **Direct Live PTY Attachment & 120Hz Touch Scrolling**: Switch straight into any running agent's terminal without interrupting its task, with `rAF`-coalesced inertial touch scrolling, calibrated TUI mouse-wheel pacing, and automatic reconnect across network switches.
- **3-Tab Mobile PC Keyboard**: Full `QWERTY` layout with sticky `Ctrl`/`Alt`/`Shift`, `F1–F12` & programming symbols, and curated Agent/Shell/tmux/Vim shortcuts — plus a 1-tap `中文` toggle that hides the virtual keyboard cleanly to use your phone's native IME.

### 3. Projects, Nodes, Usage & Structured Notifications
- **Projects (Diff / Files / Snippets)**: Zero-dependency syntax-highlighted file browser and unified Git diff viewer with line-level jump & **Ask Agent** handoff.
- **Nodes, Structured PWA Alerts & External Notify Inbox**: Manage multiple hosts with friendly aliases, remote SSH NVIDIA GPU metrics, 1-tap in-app PWA cache update, structured `[Source · Target] Reason` system notifications (`ServiceWorkerRegistration.showNotification` + deep-link tap-to-open), `ntfy` / ServerChan / Webhook push, and a Bearer-authenticated `POST /api/notify/event` inbox for local CLI tools and training scripts.
- **Decoupled `[ Usage | Speed ]` Analytics**: Inspect local CLI token usage, stacked daily trends, annual activity heatmaps, and model throughput (TPS/TTFT) with responsive mobile charts and stat-cached scans.

### 4. Security & Network Hardening
- Strict `allowedRoot` path and symlink confinement, `git --literal-pathspecs`, constant-time SHA-256 Bearer auth, `CF-Ray`-verified proxy IP resolution & LRU-bounded brute-force lockout, sandboxed CSP on `/api/files/raw`, and PTY concurrency/reaper guards.
- Tuned for **Cloudflare Tunnel** and **Tailscale**: `95s` HTTP `keepAliveTimeout` (> Cloudflare's 60s idle pool), `TCP_NODELAY`, `25s` WebSocket protocol heartbeats, stale-while-revalidate `/api/info` caching, debounced session metadata persistence with JSONL tail recovery, and lazy-loaded Live Demo fixtures (kept out of the production PWA chunk).

---

## Quick Start (Host Server)

**Requirements:** Node.js >= 20 and Python 3 (stdlib for PTY). Optional: `herdr`, `tmux`, `tailscale`, `cloudflared`.

### Option A: One-Command Launch (No Git Clone, No `pnpm`)

Run the self-contained CLI package (bundles the daemon + built PWA) directly via `npx`:

```bash
# Directly from the latest GitHub Release tarball (works immediately):
npx --yes https://github.com/1-pluto1/pocket-deck/releases/latest/download/pocket-deck-cli.tgz start --cwd ~/code

# Or via npm once published:
npx pocket-deck start --cwd ~/code
```

### Option B: Build from Source

```bash
git clone https://github.com/1-pluto1/pocket-deck.git
cd pocket-deck
./scripts/install.sh
```

Or build and start manually:

```bash
pnpm install
pnpm build

# Start the daemon (default 0.0.0.0:8787) and print a pairing QR code
node packages/daemon/dist/cli.js start --cwd /path/to/your/workspace --name dev-box

# Build a self-contained npm tarball locally (dist-npm/pocket-deck-cli.tgz)
pnpm pack:npm
```

### Daemon CLI

```bash
pocket-deck start [options]       # Start HTTP/WS daemon & print pairing QR
pocket-deck set-name <alias>      # Set friendly node display name
pocket-deck set-password --stdin  # Set custom login password (min 8 chars)
pocket-deck token                 # Print current Bearer token
pocket-deck qr                    # Print terminal QR & pocketdeck://pair URI
pocket-deck doctor                # Verify CLIs, Herdr, Tailscale, tmux & Python PTY
```

### Environment Variables

| Variable | Description | Default |
| :--- | :--- | :--- |
| `POCKET_DECK_HOST` | Bind address (`127.0.0.1` recommended behind Tunnel/proxy) | `0.0.0.0` |
| `POCKET_DECK_PORT` | HTTP/WebSocket listen port | `8787` |
| `POCKET_DECK_NAME` | Friendly display alias for this node | Hostname |
| `POCKET_DECK_CWD` | Default workspace working directory | Current directory |
| `POCKET_DECK_ALLOWED_ROOT` | Strict filesystem confinement boundary | Same as `defaultCwd` |
| `POCKET_DECK_TOKEN` | Custom Bearer auth token / password | Auto-generated (`0600`) |
| `POCKET_DECK_TRUST_PROXY` | Set to `1` only behind a non-loopback reverse proxy | Unset (loopback only) |
| `POCKET_DECK_USAGE_URL` | Optional remote `usage.json` feed URL | Empty (local scan only) |

### Persistent Deployment (`systemd --user` + Cloudflare Tunnel)

1. Run [`scripts/install-systemd-user.sh`](scripts/install-systemd-user.sh) or customize [`scripts/pocket-deck.service.example`](scripts/pocket-deck.service.example) (recommended bind: `127.0.0.1:8787`).
2. When exposing over Cloudflare Tunnel, match the daemon's `95s` keep-alive in `~/.cloudflared/config.yml`:

```yaml
originRequest:
  connectTimeout: 10s
  tcpKeepAlive: 30s
  keepAliveConnections: 100
  keepAliveTimeout: 60s
  noHappyEyeballs: true
```

---

## Mobile Client Setup

### Option 1: PWA (Instant, Any Phone)
1. Open your Tailscale IP (`http://<tailscale-ip>:8787`) or HTTPS Tunnel URL in **Chrome, Edge, or Safari**.
2. Sign in with your password or scan the `pocketdeck://pair` QR code.
3. Tap **Install App / Add to Home Screen** — PocketDeck ships full `192×192` / `512×512` PNG icons and `standalone`/`fullscreen` manifest settings for a clean, bar-free mobile experience where Back gestures stay inside the app.

### Option 2: Zero-GMS Android APK
- [`.github/workflows/android-apk.yml`](.github/workflows/android-apk.yml) builds a Zero-GMS Capacitor Android APK automatically (with [`scripts/patch-android-project.mjs`](scripts/patch-android-project.mjs) for Android 10–16 edge-to-edge insets, IME bottom-bar hiding, and native Back gestures) and verifies zero GMS/Firebase dependencies in CI.
- Push a `v*` tag with `ANDROID_KEYSTORE_*` secrets configured to publish a signed release APK on GitHub Releases.

---

## Project Structure

```text
pocket-deck/
├── packages/
│   ├── shared/                       # Shared TypeScript protocol & event types
│   └── daemon/                       # Lightweight host daemon
│       └── src/
│           ├── server.ts             # Composition root (HTTP/WS + graceful shutdown & store flush)
│           ├── server/               # Modular auth, http-utils, static cache, ws, notify-inbox, notifications & routes/*
│           ├── adapters/             # Herdr bridge, AGY subagent resolver, native CLI runners & transcript parsers
│           ├── terminal.ts           # Zero node-gyp Python 3 stdlib PTY bridge
│           ├── system.ts             # SWR /api/info cache, GPU/tmux probes, Tailscale & SSH parser
│           ├── files.ts              # allowedRoot confinement, read-only files, Git diff & uploads
│           ├── notify.ts             # Zero-GMS push notifications (ntfy / ServerChan / Webhook)
│           └── usage.ts              # Local CLI usage & speed analytics (stat-cached scans)
├── apps/
│   └── web/                          # Mobile-first React + Tailwind + xterm.js PWA & Capacitor Android
│       ├── public/                   # Brand icons (SVG + 192/512 PNG), manifest.webmanifest & sw.js
│       └── src/
│           ├── App.tsx               # Single-header immersive 5-tab shell, structured alerts, PWA update & routing
│           ├── components/           # ChatTab (+ chat/*), TerminalTab (+ terminal/*), WorkspaceTab (+ workspace/*), UsageTab (+ usage/*), ServersTab
│           └── lib/                  # API client, Markdown/KaTeX, file-ref jump, notify-rules, 120Hz terminal-scroll, lazy demo-mode
├── docs/                             # Brand assets, architecture diagrams & threat model
├── scripts/                          # One-command installer, systemd template & Android patcher
└── .github/workflows/                # CI test suite & Zero-GMS Android APK workflow
```

## Development & Verification

```bash
pnpm build                      # Build shared -> web -> daemon
pnpm -r typecheck               # Workspace TypeScript check
VITEST_MAX_THREADS=2 pnpm test  # Run all daemon + web Vitest unit & integration tests
```

## Documentation

- [简体中文文档 (README.zh-CN.md)](README.zh-CN.md)
- [Architecture & Threat Model](docs/ARCHITECTURE.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)

## License

[MIT](LICENSE)
