# Changelog

All notable changes to PocketDeck are documented here.

## [v0.3.1] - 2026-12-08

### Added
- **Zero-Backend Interactive Live Demo**: Deployed a full client-side interactive demo to GitHub Pages (`?demo=1` / `.github/workflows/pages-demo.yml`) covering choice modals, `/model` switching, fullscreen tables, 3-tab PC terminal keyboard, Git Diff, and usage charts.
- **One-Command Self-Contained CLI Package (`npx pocket-deck`)**: Added `scripts/pack-npm.mjs` (`pnpm pack:npm`), bundled `web-dist` resolution, `--version` flag, and `.github/workflows/npm-publish.yml` attaching `pocket-deck-cli.tgz` to every GitHub Release.
- **Sketch-Paper Directory Picker in Workspace Tab**: Replaced the native `<select>` dropdown in `WorkspaceTab` with `DirectoryPickerSheet`, backed by depth-2 Git repository discovery (`oss/*`, `research/*`, etc.) and automatic pruning of stale/migrated cached directories.
- **Engineering Standards & Automation**: Added Biome lint/format (`biome.json`), `.editorconfig`, unified `DAEMON_VERSION` from `package.json`, GitHub Issue/PR/Dependabot templates, and hardened CI with `concurrency` and lint/format gates.

### Fixed
- **Android APK Launcher Icon**: Removed Capacitor's default `res/drawable-v24/ic_launcher_foreground.xml` override (which shadowed our custom vector icon on Android 7+) and populated all 15 raster `mipmap-*dpi` PNG icons so APK installers and launchers show the PocketDeck logo crisply.
- **Mobile Terminal Touch Scrolling**: Added `terminal-scroll.ts` to translate single-finger vertical touch swipes (with inertial momentum) into native `WheelEvent` scroll events for mouse-tracking TUIs (`herdr`/`agy`/`claude`/`codex`), cursor keys for alternate-screen TUIs, and `scrollLines()` for normal scrollback.
- **Intermittent Mobile Chat Scroll Locks**: Locked root `html/body/#root` to `overflow: hidden` / `100dvh`, added explicit `touch-action` rules on chat scroll and horizontal code/math/terminal blocks, removed `.pd-code-block` `overflow: hidden`, and guarded upward scroll intent against auto-scroll re-sticking.
- **Fast Daemon Restarts**: Closed idle HTTP Keep-Alive sockets on shutdown (`server.closeIdleConnections()` + 2.5s fallback) so `systemd` restarts complete in <1s instead of hitting the 90s stop timeout.
- **Transparent Brand Logo**: Replaced the README hero logo with a cache-busted 4× anti-aliased transparent PNG (`docs/assets/pocketdeck-logo.png`) with a subtle dark-mode rim.

## [v0.3.0] - 2026-12-08

### Added
- **Brand Identity & True PWA Icons**: Added new transparent-background PocketDeck logo (`docs/assets/pocketdeck-logo.png`), matching vector favicon (`icon.svg`), `192×192` / `512×512` / `maskable` / `apple-touch-icon` PNG icons, `display_override: ["fullscreen", "standalone"]` in `manifest.webmanifest`, and matching Android adaptive vector launcher icon in `scripts/patch-android-project.mjs`.
- **Interactive Choice & Approval Modal (`AgentChoiceModal`)**: Automatically parses structured agent questions and live terminal menus into a mobile-native selection modal (single-select, multi-select, custom "Other" reply, interactive arrow controls, and `Esc` cancel).
- **Slash Commands & 1-Tap Model Switching**: Added `/` slash-command autocomplete (`slash-commands.ts`), a 1-tap Model Picker modal with verified CLI model slugs, persistent clickable header model badge, inline timeline switch notices, and direct background `/compact`.
- **Mobile Desktop Terminal Keyboard (`TerminalKeyboard`)**: Added a 3-tab PC keyboard (`QWERTY` + sticky `Ctrl`/`Alt`/`Shift`, `F1–F12` & symbols, Agent/Shell/tmux/Vim shortcuts) with clean 1-tap switching to the phone's native IME (hiding the virtual keyboard completely).
- **Direct Clipboard Screenshot Paste & Drag-Drop**: Chat composer now supports pasting screenshots/images directly from clipboard (`onPaste`) and drag-and-drop uploads.
- **Fullscreen Markdown Table Viewer & KaTeX Math**: Added portal-based fullscreen table viewer (sticky headers, optional sticky first column, density zoom, copy Markdown) alongside KaTeX inline/block math rendering.
- **Local Usage & Speed Analytics**: Added `Usage` tab with token usage overview, period deltas, stacked split bars, annual activity heatmaps, model speed leaderboard (TPS/TTFT), and pricing estimates.
- **Manual Web Fullscreen Toggle**: Added opt-in top-bar fullscreen button for mobile web browsers (auto-hidden inside native Android APK and standalone PWAs).

### Changed & Refactored
- **Major Codebase Modularization**: Split the 5 largest monoliths into clean, single-responsibility modules:
  - `packages/daemon/src/server.ts` (1,769 → 224 lines) → `server/{auth,http-utils,static,ws,notifications}` + `server/routes/{context,system,sessions,herdr,workspace}`
  - `apps/web/src/components/UsageTab.tsx` (1,984 → 427 lines) → `components/usage/*` (9 modules)
  - `apps/web/src/components/WorkspaceTab.tsx` (1,380 → 367 lines) → `components/workspace/*` (5 modules)
  - `apps/web/src/components/ChatTab.tsx` (3,333 → 1,735 lines) → `components/chat/*` (8 modules)
  - `apps/web/src/components/TerminalTab.tsx` (929 → 634 lines) → `components/terminal/TerminalModals.tsx`
- **Simplified Agent-First UX**: Streamlined the Terminal switcher to focus on live Agent terminals, removed unused header overflow menus and voice recognition button, made `Enter` send (`Shift+Enter` newline, IME-guarded), and defaulted `README.md` to English with `README.zh-CN.md`.
- **Performance & Real Latency Monitoring**:
  - Top-bar latency now measures real network RTT via lightweight `GET /api/health` (refreshed every 20s while visible).
  - Upgraded daemon `getServerInfo()` to stale-while-revalidate (3s fresh / 60s SWR) and added short-TTL dedup caches for `getHerdrStatus()` (1.5s), `getGpuMetrics()` (5s), and `getTmuxSessions()` (3s).

### Fixed
- **Mobile Scrolling & Quark U4 Compatibility**: Eliminated nested scroll traps in tool-call drawers, capped expanded activity trace blocks to latest 5 steps by default, prevented auto-scroll yanking during upward drag/wheel, and eliminated 2-value CSS `overflow` shorthands dropped by Quark U4 so Markdown tables scroll smoothly.
- **Markdown Ordered List Numbering**: Preserved `<ol start="N">` and `<li value="N">` across loose lists, interleaved code blocks, and nested sub-lists.
- **Service Worker Cache Freshness & Privacy Guard**: Registered `/sw.js` with `{ updateViaCache: 'none' }`, switched HTML navigations to `cache: 'no-store'`, added `.pocket-deck-uploads/` to `.gitignore`, and enforced `.gitignore` + PWA PNG icon checks in `invariants.test.ts` (151 total tests passing).

## [v0.2.0] - 2026-12-04

### Security
- Scrubbed personal identifiers from repository files and added automated architectural/privacy invariant tests (`invariants.test.ts`).
- Hardened daemon security: SHA-256 constant-time Bearer token verification, iterative dangling-symlink & loop-safe `allowedRoot` confinement, `git --literal-pathspecs`, loopback-only proxy IP trust, bounded LRU `AuthRateLimiter`, sandboxed CSP & RFC 5987 `Content-Disposition` on `/api/files/raw`, 1 MiB WebSocket payload limit, PTY concurrency cap & `SIGTERM -> SIGKILL` zombie reaping.
- Hardened web security: Markdown NUL-byte and protocol-relative `//` XSS guards, `http(s)`-only pairing URI validation, and visibility-gated `useAndroidBack` / polling isolation.

### Added
- Status & project conversation grouping, unread completion badges, per-conversation drafts, inline blocked approval previews, local conversation search, GFM Markdown export, diff line-level "Ask Agent", and sketch-paper directory picker.

### Fixed
- Hydrated truncated AGY transcripts from `transcript_full.jsonl`, fixed multi-byte UTF-8 boundary slicing with `StringDecoder('utf8')`, and stripped ANSI/carriage-return artifacts.

## [v0.1.0] - 2026-12-04

### Added
- Initial release with sketch-paper Light/Dark themes, Zero-ACP native CLI & Herdr integration, Zero-GMS Capacitor Android APK patcher, Zero `node-gyp` Python 3 stdlib PTY bridge, Cloudflare Tunnel 95s keep-alive / 25s WS heartbeat tuning, and GitHub Actions CI + APK build workflows.
