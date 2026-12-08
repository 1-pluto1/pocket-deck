# AGENTS.md — PocketDeck

> Engineering guide for AI coding agents & contributors (inherits `../AGENTS.md` §0 engineering workflow & guardrails; `CLAUDE.md` is a symlink to this file).

## Project Scope

- **Goal**: Self-hosted, **Zero-GMS**, **Zero-ACP** (native CLI only) Android APK & PWA remote control deck for AI coding agents and remote Linux/macOS servers.

## Repository Map

- `packages/shared/` — Shared TypeScript protocol & event models
- `packages/daemon/` — Lightweight host daemon (HTTP/WS + `herdr`/native CLI drivers + Python 3 stdlib PTY + ntfy/Webhook push)
- `apps/web/` — Mobile-first React + Tailwind + xterm.js PWA & Capacitor Android project
- `scripts/` — Installers, Android project patcher, and `systemd --user` templates
- `docs/` — Architecture and threat-model documentation
- `.github/workflows/` — CI & Zero-GMS Android APK build workflows

## Non-Negotiable Architecture & Security Constraints

1. **Three-Zero Rule**: Maintain **Zero-ACP** (drive native `agy`/`claude`/`codex` and `herdr` directly), **Zero-GMS/Firebase**, and **Zero `node-gyp`** (keep the PTY bridge in Python 3 stdlib).
2. **Security Boundaries**: Strictly enforce `allowedRoot` path/symlink confinement, constant-time Bearer token auth + IP brute-force rate limiting, sandbox CSP on raw workspace files, and never hardcode personal domains, IPs, credentials, Webhook URLs, or tokens.
3. **Frontend Lifecycle & Caching**:
   - Gate `useAndroidBack` handlers and background polling/network fetches by tab `visible` state so hidden tabs never hijack back gestures or run idle requests.
   - Keep daemon HTTP `keepAliveTimeout` at `95_000` ms (> Cloudflare Tunnel's 60s idle pool timeout).
   - Increment `CACHE_NAME` in `apps/web/public/sw.js` whenever frontend static assets change.
4. **Live Services**: Do not automatically restart running `systemd --user` services (`pocket-deck.service`, `pocket-deck-tunnel.service`) without explicit operator confirmation.

## Verification Commands

- Quiet agent-native fast check (typecheck + daemon/web tests): `agent-check .` (add `--hygiene` for closeout check)
- Quiet full check (adds `pnpm build`): `agent-check . --mode full`
- Unified check + 1-round cross-model review (complete modules only): `agent-check . --files <files...> -r "<requirement>"`
- Individual commands:
  - Typecheck: `pnpm -r typecheck`
  - Tests (bounded threads for low-RAM hosts): `VITEST_MAX_THREADS=2 pnpm test`
  - Full build: `pnpm build`
  - Android patcher syntax check: `node --check scripts/patch-android-project.mjs`
  - Daemon diagnostics: `node packages/daemon/dist/cli.js doctor`
