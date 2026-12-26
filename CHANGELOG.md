# Changelog

All notable changes to PocketDeck are documented here.

## [v0.4.0] - 2026-12-26

### Added
- **Quick Chat ("随口聊聊") — Zero-Persistence Casual AI Chat**:
  - Open Quick Chat from the conversation list header to brainstorm, translate, or ask questions without creating a workspace project, persisting server session files, or touching repository files.
  - Streams text deltas over `POST /api/quick-chat/stream` across native `agy` (`--mode plan`), `claude` (`--tools '' --strict-mcp-config --no-session-persistence`), and `codex` (`exec --ephemeral --sandbox read-only --no-subagents`), with inline engine/model switching, 1-tap Stop, and local-only browser thread history (`localStorage`, capped at 30 threads × 100 messages; isolated in Live Demo mode).
- **Mobile HiDPI PDF Reader in Projects (`PdfPreviewView`)**:
  - Tap any `.pdf` file in **Projects → Files** (or a `file://` chip in Chat) to preview pages directly inside PocketDeck without leaving the app.
  - Lazy-loaded `pdfjs-dist` bundle + local Web Worker (`0 KB` added to initial startup chunk), crisp HiDPI canvas rendering with a 16.7M-pixel mobile GPU memory cap, smooth 60fps two-finger pinch-to-zoom, stationary double-tap `100% ↔ 200%` zoom (filtering out pan flicks and `touchcancel`), fit-to-width reset, and 1-tap open/download fallback.
- **Live Transcript Push, History Paging, Queued Bubbles & Multi-Engine Subagent Resolution**:
  - Added authenticated `/ws/herdr-transcript` `fs.watch` push notifications (including dynamic Claude `subagents/` directory watching), upward history pagination (`beforeSeq` / `limit`), reconcilable queued message bubbles (`herdr-queue.ts`), and full-screen image attachment lightbox in Chat.
  - Extended canonical parent-session & active-subagent status resolution from AGY to **Claude Code** and **Codex**, plus expanded `NdjsonStreamParser` and `apply_patch` tool-diff previews across `agy`, `claude`, `codex`, `opencode`, `pi`, `omp`, and `zcode`.
- **In-Chat Quick Tools Sheet & Native Permissions Rule Manager**:
  - Manage Allow / Deny permission rules directly from mobile for `agy` (`~/.gemini/antigravity-cli/settings.json`), `claude` (global & project `.claude/settings.local.json`), and `codex` (global & project Starlark `.codex/rules/default.rules` `prefix_rule(...)`).
- **100% V8 Test Coverage Gate Across Daemon & Web**:
  - Enforced strict **100% statements, 100% branches, 100% functions, and 100% lines** V8 coverage thresholds across both `@pocket-deck/daemon` (18 suites, 171 tests) and `@pocket-deck/web` (28 suites, 318 tests) — 489 automated tests total.

## [v0.3.2] - 2026-12-08

### Added
- **1-Tap Copy on Sent User Messages**: Added a quiet `复制` button under every sent user message bubble (matching assistant replies) plus a legacy `execCommand('copy')` fallback so 1-tap copy also works over non-HTTPS LAN / Tailscale HTTP origins.
- **Clickable `file://#L` Code Chips in Chat**: Tapping any `file://` chip in Markdown replies opens the target file directly in the `Projects` reader scrolled and highlighted at the referenced line range, with `←` / Android Back returning seamlessly to the conversation (graceful clipboard-copy toast fallback if unavailable).
- **1-Tap Composer Stop (`Esc`) for Live Agents**: While a Herdr agent is working and the composer input is empty, the right action button switches to a red Stop (`Esc`) button; typing a steering draft automatically restores Send.
- **Structured PWA System Notifications & Generic External Notify Inbox**:
  - Unified `[Source · Target] Reason` + summary notification format (`notify-rules.ts`) covering approvals, completions, crashed runs, debounced disconnects, host disk/RAM alerts, and cross-pane foreground alerts.
  - Delivered via `ServiceWorkerRegistration.showNotification()` (Android Edge/Chrome PWA compatible) with `notificationclick` deep-linking straight to the target agent.
  - Added Bearer-authenticated `POST /api/notify/event` & `GET /api/notify/events` (`NotifyInbox`) piggybacked on `GET /api/herdr/status` (`notifyEventSeq`) so local CLI tools and training scripts can push structured alerts with zero idle polling.
- **1-Tap PWA Cache Refresh**: Added automatic top banner on Service Worker update (`pocketdeck:sw-updated`) plus a manual in-app cache refresh button (`forceReloadWebApp`) in the `Nodes` tab for standalone PWAs without browser chrome.
- **AGY Subagent Canonical Resolution & Active Subagent Status**: Mapped internal AGY subagent transcripts back to their parent conversation UUID (`resolveCanonicalAgySession`), filtered subagents out of standalone session lists, and upgraded parent panes running active subagents from `done`/`idle` to `working`.

### Changed
- **Immersive Single-Header Navigation & Calm 4-Group Triage**:
  - Removed the redundant global top node header (moved theme switch to `Nodes`), unified flat `--theme` surfaces, renamed the middle tab from `代码` to `项目`, and auto-hid the bottom nav inside Chat detail, Terminal, and File/Diff readers.
  - Simplified conversation list into 4 mutually exclusive groups (`Needs Approval` → `Working` → unreviewed `Done` with 1-tap `✓ 已阅` → collapsed `Idle`), removing cluttered inline terminal previews and action buttons from list rows.
- **Decoupled `[ Usage | Speed ]` Dashboard**: Split token analytics and speed benchmarking into two top-level views with responsive mobile SVG charts, consistent range/date/machine filtering, and touch scrubbing on `TpsTrendChart`.
- **120Hz `rAF`-Coalesced Terminal Touch Scrolling**: Upgraded `terminal-scroll.ts` to drive normal-buffer `.xterm-viewport.scrollTop` smoothly via `requestAnimationFrame` inertia, calibrated ~30Hz TUI mouse-wheel pacing, and coalesced WebSocket input frames via `queueMicrotask`.
- **Production Bundle & Daemon I/O Optimizations**:
  - Split `demo-env.ts` so `demo-mode.ts` + `demo-fixtures.ts` (~3,550 lines) load dynamically only in Demo Mode, shrinking the production PWA chunk.
  - Debounced `SessionStore` `sessions.json` writes during streaming deltas (400ms coalesce + immediate flush at turn boundaries/shutdown + durable `events/<id>.jsonl` tail crash-recovery on boot) and added stat-cached Codex `session_meta` header reads in `UsageAnalyticsService`.

### Fixed
- **Daemon Stability & Security Hardening**: Guarded `AgentRunner` against deleted-session crashes, guarded `/ws/terminal` against JSON `null` frames, whitelisted `PATCH /api/sessions/:id` fields and absolute attachment paths, verified `CF-Ray` + rightmost `X-Forwarded-For` in `resolveClientIp`, separated JSON error extraction from terminal output text in `adapters/herdr.ts`, expanded AGY subagent tail reads to 512 KB with `/g` regexes, tail-windowed `SessionStore.getEvents(afterSeq=0)` to the latest 2,000 events, and fixed `buildPairingInfo` LAN `localUrl` and `df -Pk` parsing.
- **Frontend & Packaging Fixes**: Fixed Markdown fullwidth-space (`\u3000`/`\u00a0`) list infinite loop, memoized `PocketDeckApi` on `[baseUrl, token]`, fixed IME `maxHeight` on orientation/split-screen changes, isolated Demo Mode from `localStorage`, replaced chat scroll-to-bottom lockouts with a hysteresis state machine (`chat-scroll.ts`), fixed stale `ChatTab`/`TerminalTab`/`WorkspaceTab`/`ServersTab` race & cache bugs, fixed `YearActivityChart` week-column alignment, fixed relative `manifest.webmanifest` paths for GitHub Pages subpath, and synced `package.json` version into Android `build.gradle` in `scripts/patch-android-project.mjs`.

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
