# Contributing to PocketDeck

Thank you for your interest in contributing to **PocketDeck**! We welcome bug reports, security hardening improvements, documentation updates, and focused pull requests.

## Prerequisites

- **Node.js >= 20** (tested on Node 20 and 22)
- **pnpm >= 10** (CI uses pnpm 12)
- **Python 3** (standard library only, used by the PTY bridge)
- Optional: `git`, `tmux`, `tailscale`, `herdr`, and Android SDK + JDK 21 (for local APK builds)

## Local Development Setup

```bash
git clone https://github.com/1-pluto1/pocket-deck.git
cd pocket-deck
pnpm install
pnpm build

# Run the daemon in watch mode (port 8787)
pnpm dev:daemon

# Run the Vite web frontend with API/WS proxy to 127.0.0.1:8787 (port 5173)
pnpm dev:web
```

## Architectural Non-Negotiables

Please preserve these core design principles in every PR:

1. **The Three-Zero Rule**
   - **Zero-ACP**: Drive native CLI tools (`agy`, `claude`, `codex`) and `herdr` directly without lossy intermediate protocol wrappers.
   - **Zero-GMS / Zero-Firebase**: Never add `com.google.android.gms`, `com.google.firebase`, or `play-services` dependencies to the Android project.
   - **Zero `node-gyp`**: Keep the PTY bridge in Python 3 standard library (`packages/daemon/src/terminal.ts`) so installation never requires a C++ compiler.
2. **Security Boundaries**
   - Every file, Git, upload, session `cwd`, and PTY `cwd` route must enforce `isPathWithinRoot(..., config.allowedRoot)`.
   - Never hardcode personal domains, IPs (use RFC 5737 ranges like `198.51.100.x` in tests), credentials, tokens, or webhook URLs.
   - Keep `/api/files/raw` served with `X-Content-Type-Options: nosniff` and a sandboxed `Content-Security-Policy`.
3. **Frontend Lifecycle & Caching**
   - Gate `useAndroidBack` handlers and background polling/network fetches by tab `visible` state so hidden tabs never hijack back gestures or make idle requests.
   - Keep `server.keepAliveTimeout = 95_000` ms in `packages/daemon/src/server.ts` (> Cloudflare Tunnel's 60s idle pool timeout).
   - Increment `CACHE_NAME` in `apps/web/public/sw.js` whenever frontend static assets change.
4. **Minimalist Sketch-Paper Aesthetic**
   - Keep mobile screens calm, high-contrast, touch-friendly (`>= 42px` primary targets), and free of unnecessary visual clutter.

## Verification Checklist

Before opening a pull request, run the full local check suite:

```bash
pnpm lint
pnpm format:check
pnpm build
pnpm -r typecheck
VITEST_MAX_THREADS=2 pnpm test
node --check scripts/patch-android-project.mjs
node packages/daemon/dist/cli.js doctor
```

Guidelines for tests:
- Keep all Vitest tests **deterministic** with zero flaky timing assumptions.
- For security or boundary bug fixes, add a minimal reproducing test first and verify it passes after the fix.
- Use `VITEST_MAX_THREADS=2` on memory-constrained hosts.

## Pull Request Process

1. Create a focused branch (e.g., `feat/...` or `fix/...`) from `main`.
2. Keep commits atomic and descriptive using conventional prefixes (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
3. Describe the motivation, behavioral changes, and verification output in your PR description.
4. Ensure both GitHub Actions workflows (`CI` and `Android APK (No-GMS)`) pass cleanly.
