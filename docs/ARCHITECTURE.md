# PocketDeck Architecture & Threat Model

PocketDeck is a self-hosted remote control deck for AI coding agents and remote Linux/macOS terminals, engineered around the **Three-Zero Rule**: **Zero-ACP**, **Zero-GMS/Firebase**, and **Zero `node-gyp`**.

## 1. System Topology

```mermaid
flowchart LR
    subgraph Mobile["Mobile Client (Zero-GMS)"]
        PWA["React 19 + Tailwind + xterm.js PWA"]
        APK["Capacitor 7 Android APK (Edge-to-Edge, Zero-GMS)"]
        SW["Service Worker (sw.js Cache-First Assets)"]
    end

    subgraph Transport["Encrypted Transport"]
        TS["Tailscale Mesh / tailscale serve"]
        CF["Cloudflare Tunnel / HTTPS Proxy"]
    end

    subgraph Daemon["PocketDeck Host Daemon (Node.js >= 20)"]
        HTTP["HTTP + WebSocket Server (95s keepAliveTimeout)"]
        AUTH["Bearer Auth + IP Rate Limiter + Path Guard"]
        STORE["SessionStore (Debounced sessions.json + JSONL)"]
        RUNNER["AgentRunner (NDJSON Stream Parsers)"]
        HERDR["Herdr Adapter + AGY Subagent Resolver"]
        PTY["PtySession + Python 3 stdlib PTY Bridge"]
        FILES["Workspace Inspector (Git + Files + Uploads)"]
        NOTIFY["Zero-GMS Push Dispatcher + NotifyInbox"]
    end

    subgraph Host["Host & Remote Compute"]
        CLIS["Native CLIs (agy / claude / codex / shell)"]
        HERDRD["Herdr Server + Native Transcripts"]
        TMUX["tmux / Local Shell / SSH Jump Hosts"]
        PUSH["ntfy / ServerChan / Webhook"]
    end

    PWA --> TS
    APK --> TS
    PWA --> CF
    APK --> CF
    TS --> HTTP
    CF --> HTTP

    HTTP --> AUTH
    AUTH --> STORE
    AUTH --> RUNNER
    AUTH --> HERDR
    AUTH --> PTY
    AUTH --> FILES
    RUNNER --> NOTIFY
    HERDR --> NOTIFY

    RUNNER --> CLIS
    HERDR --> HERDRD
    PTY --> TMUX
    NOTIFY --> PUSH
```

## 2. Package Responsibilities

| Package | Path | Responsibility |
| :--- | :--- | :--- |
| `@pocket-deck/shared` | `packages/shared/` | Shared TypeScript protocol contracts for REST responses, WebSocket frames (`ChatWsServerMsg`, `TerminalClientMsg`, `TerminalServerMsg`), Herdr snapshots, Git/file entries, and notification settings. |
| `@pocket-deck/daemon` | `packages/daemon/` | Self-contained Node.js HTTP/WS daemon (`src/server.ts` composition root + modular `src/server/{auth,http-utils,static,ws,notify-inbox,notifications,routes/*}`), CLI (`start`, `token`, `set-password`, `set-name`, `qr`, `doctor`), native CLI stream parsers, Herdr bridge with AGY parent/subagent canonicalization & short-TTL dedup caching, debounced `SessionStore` with JSONL tail recovery, SWR `/api/info` cache, Python 3 stdlib PTY bridge, workspace/Git inspector, stat-cached local usage analytics, and Zero-GMS push + external event inbox. |
| `@pocket-deck/web` | `apps/web/` | Mobile-first single-header 5-Tab React + Tailwind + xterm.js SPA (`components/{chat,terminal,workspace,usage}/*`), PWA manifest with relative icons + Service Worker (with `notificationclick` deep-links and 1-tap cache refresh), zero-dependency Markdown/KaTeX renderer with clickable `file://#L` reader jump, 120Hz `rAF` terminal touch scroll & PC keyboard, lazy-loaded Live Demo runtime (`demo-env.ts` + dynamic `demo-mode.ts`), and Capacitor Android wrapper. |
| Tooling & Scripts | `scripts/` | One-command installer, `systemd --user` setup templates, and `patch-android-project.mjs` (Android 15 Edge-to-Edge insets, IME detection, adaptive vector icon, back gesture bridge). |

## 3. Dual-Track Native Agent Architecture (Zero-ACP)

PocketDeck never downgrades native agent capabilities through a lowest-common-denominator ACP wrapper:

1. **Track A — Herdr Live Agents**:
   - Polls `herdr status --json` and `herdr api snapshot` to discover live interactive `agy`, `claude`, and `codex` panes.
   - Resolves AGY subagent transcripts back to their canonical parent conversation (`resolveCanonicalAgySession`) and detects active subagent work (`detectActiveAgySubagents`) so subagents never hijack parent timelines or falsely mark active panes idle.
   - Reads native on-disk JSONL transcripts (`~/.gemini/antigravity*/brain/...`, `~/.claude*/projects/...`, `~/.codex*/sessions/...`) incrementally via `afterSeq` with bounded file-stat caching.
   - Sends prompts via `herdr agent prompt` and approval/interrupt keys (`enter`, `1`, `2`, `esc`, `ctrl+c`, `shift+tab`, etc.) via `herdr agent send-keys`.
   - `startHerdrWatcher` monitors status transitions (`working -> done|idle`, `* -> blocked`) and dispatches Zero-GMS push alerts.
2. **Track B — Direct Managed Native CLI Sessions**:
   - Spawns native headless streaming CLIs directly in `AgentRunner`:
     - `agy --print --output-format stream-json [--conversation <id>]`
     - `claude --print --output-format stream-json --verbose --include-partial-messages [--resume <id>]`
     - `codex exec --json [--skip-git-repo-check]` / `codex exec resume --json`
     - Direct `/bin/bash -lc` shell turns
   - Normalizes heterogeneous streaming outputs into a unified `ChatEvent` timeline in `NdjsonStreamParser`, appends every event durably to `events/<id>.jsonl`, debounces high-frequency `sessions.json` metadata writes (with immediate flush on turn boundaries, shutdown, and JSONL tail crash-reconciliation on boot), and broadcasts over `/ws/chat` with `afterSeq` replay (tail-windowed at 2,000 events for initial full loads).
   - Supports 1-tap **tmux handoff** (`POST /api/sessions/:id/handoff-tmux`) to take over the exact same native conversation interactively.

## 4. Zero `node-gyp` PTY Lifecycle

```mermaid
sequenceDiagram
    participant Client as Mobile xterm.js
    participant WS as Daemon /ws/terminal
    participant Pty as PtySession (Node.js)
    participant Py as Python 3 stdlib PTY
    participant Target as tmux / herdr / ssh / shell

    Client->>WS: Upgrade ?token=... (Auth + Rate Limit)
    Client->>WS: {"type":"attach","backend":"tmux","cols":80,"rows":24}
    WS->>WS: Increment attachGen, detach previous PTY, check MAX_ACTIVE_PTYS
    WS->>Pty: PtySession.spawn(req, defaultCwd, allowedRoot)
    Pty->>Py: spawn python3 -u -c PYTHON_PTY_SCRIPT cols rows cmd...
    Py->>Target: pty.fork() + TIOCSWINSZ + os.execvp()
    WS-->>Client: {"type":"ready","ptyId":"pty_..."}

    loop Interactive Session (25s WS ping/pong heartbeat)
        Client->>WS: {"type":"input","data":"ls\r"}
        WS->>Py: JSON line {"t":"i","d":"base64"}
        Py->>Target: os.write(master_fd)
        Target-->>Py: stdout/stderr bytes
        Py-->>Pty: JSON line {"t":"o","d":"base64"}
        Pty-->>WS: UTF-8 StringDecoder output
        WS-->>Client: {"type":"output","data":"..."}
    end

    Client->>WS: Disconnect / Switch Target
    WS->>Pty: close()
    Pty->>Py: close stdin + SIGTERM (1.5s SIGKILL fallback if !exited)
    Py->>Target: SIGHUP -> 0.3s SIGTERM -> 0.8s SIGKILL on child pgrp
    Py->>Py: waitpid() reaps child (zero zombies)
```

## 5. Frontend Lifecycle, Visibility Isolation & Caching

- **Single-Header Immersive 5-Tab Architecture**: `Chat` (4-group live Herdr triage + standalone sessions, clickable `file://#L` jumps, empty-composer `Esc` Stop while working), `Terminal` (lazy-mounted on first visit and kept alive while connected, with `rAF`-coalesced 120Hz touch scroll & mobile PC keyboard), `Projects` (Git Diff / File Reader / Snippets), `Usage` (decoupled `[ Usage | Speed ]` views), and `Nodes` (Servers / Theme toggle / GPU / Push / 1-tap PWA update / Security). Bottom navigation auto-hides in Chat detail, Terminal, and File/Diff reader views; no redundant global top bar.
- **Hidden Tab Isolation & Background Notification Discipline**:
  - Every modal/sub-view back handler is registered via `useAndroidBack(visible && condition, cb)` into a LIFO stack (`window.__pdAndroidBack`), ensuring hidden tabs never intercept Android back gestures.
  - Background Herdr transcript polling, Workspace Git/file fetches, Usage refreshes, Terminal wake reconnects, and Nodes tab SSH GPU queries are gated on `visible` (and `document.hidden`). The only permitted background check is an opt-in 15s lightweight `GET /api/herdr/status` poll (which also piggybacks `notifyEventSeq` for `NotifyInbox`) exclusively when local notifications are enabled and OS permission is granted.
- **Keep-Alive, Caching & Bundle Hygiene**:
  - Daemon sets `server.keepAliveTimeout = 95_000` ms (`headersTimeout = 100_000` ms) to stay above Cloudflare Tunnel's 60-second idle pool timeout and avoid transient 502 resets.
  - Both `/ws/chat` and `/ws/terminal` run 25-second server-side protocol `ping`/`pong` heartbeats to traverse proxies and reap stale sockets.
  - `/api/info` uses stale-while-revalidate (3s fresh / 60s SWR) backed by deduplicated `herdr` (1.5s), `nvidia-smi` (5s), and `tmux` (3s) caches; `UsageAnalyticsService` stat-caches both parsed JSONL files and Codex session-meta header scans.
  - Live Demo fixtures (`demo-mode.ts` + `demo-fixtures.ts`) are dynamically imported only when `?demo=1` or `VITE_DEMO_MODE=1` is active, keeping production PWA bundles lean.
- **PWA Service Worker (`apps/web/public/sw.js`) & Structured Notifications**:
  - Network-first (`cache: 'no-store'`) with offline fallback for HTML navigation; Cache-first for content-hashed Vite `/assets/*` bundles; Stale-while-revalidate for shell metadata; complete pass-through for `/api/*` and `/ws/*`; registered with `{ updateViaCache: 'none' }`.
  - Delivers structured `[Source · Target] Reason` alerts via `ServiceWorkerRegistration.showNotification()` (compatible with Android Chromium/Edge PWAs where `new Notification()` throws) and handles `notificationclick` to focus/deep-link directly to the target agent.
  - `CACHE_NAME` is bumped on every frontend asset change; standalone PWAs surface a 1-tap update banner on `controllerchange` plus a manual cache-clearing refresh button in `Nodes`.

## 6. Threat Model & Security Controls

| Threat / Attack Vector | Security Control | Enforcing Module |
| :--- | :--- | :--- |
| Brute-force token guessing | 192-bit random Bearer token, constant-time SHA-256 comparison, 10-attempt / 15-min per-IP lockout | `packages/daemon/src/config.ts`, `packages/daemon/src/server/auth.ts` |
| Rate-limit bypass via spoofed `X-Forwarded-For` / `CF-Connecting-IP` or ban-table flushing | Proxy headers trusted only from loopback (or `POCKET_DECK_TRUST_PROXY=1`); `CF-Connecting-IP` accepted only when `CF-Ray` is present; uses rightmost `X-Forwarded-For` hop; LRU eviction evicts expired/unblocked entries first, never calling `.clear()` | `packages/daemon/src/server/auth.ts` (`resolveClientIp`, `AuthRateLimiter`) |
| Path traversal, attachment escape & symlink escapes (including dangling symlinks and loops) | `resolveWithSymlinks` follows existing and dangling symlinks via `lstatSync` + `readlinkSync` (40-hop limit, fail-closed); whitelisted `PATCH /api/sessions/:id` fields & absolute `attachments[].path` validation; rejects symlinked `.pocket-deck-uploads`; hides out-of-root symlinks in listings | `packages/daemon/src/config.ts`, `packages/daemon/src/files.ts`, `packages/daemon/src/server/routes/{sessions,herdr}.ts` |
| Git pathspec magic (`:(top)`) or parent-repo diff leak | All Git calls pass `--literal-pathspecs`; unfiltered diffs scope to `-- .` when repo root is outside `allowedRoot` | `packages/daemon/src/files.ts` |
| Native transcript ID traversal (`..`, `.`) | Strict `SAFE_NATIVE_ID_RE` (`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$` without `..`), `isPathWithinRoot` verification on `agy` brain paths, exact filename matching on `codex` | `packages/daemon/src/adapters/transcripts.ts` |
| Stored same-origin XSS via workspace `.html` / `.svg` files | `/api/files/raw` sets `Content-Security-Policy: default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox`, `X-Content-Type-Options: nosniff`, and sanitized `Content-Disposition` | `packages/daemon/src/server/routes/workspace.ts` |
| XSS / HTML corruption in agent Markdown output | HTML escaping before inline parsing, NUL-byte stripping, rejection of `javascript:`/`data:`/`vbscript:`/`//` hrefs, and placeholder protection for generated `<a>` tags | `apps/web/src/lib/markdown.ts` |
| Command / argument injection in SSH, tmux, or Herdr targets | Strict regex identifier whitelists (`validateSafeIdentifier`), `execFile` without shell interpolation, and SSH host lookup restricted to `~/.ssh/config` aliases | `packages/daemon/src/terminal.ts`, `packages/daemon/src/adapters/herdr.ts`, `packages/daemon/src/system.ts` |
| Process / memory exhaustion via WebSockets or PTYs | `maxPayload: 1 MiB` on WS servers, `MAX_ACTIVE_PTYS = 32`, `attachGen` race guard, bounded static gzip cache (64 entries / 16 MiB), and `SIGHUP -> SIGTERM -> SIGKILL` process-group reaping | `packages/daemon/src/server/ws.ts`, `packages/daemon/src/server/static.ts`, `packages/daemon/src/terminal.ts` |
