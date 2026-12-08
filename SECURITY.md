# Security Policy

## Supported Versions

Security fixes are applied to the latest commit on the `main` branch and the most recent tagged release.

| Version | Supported |
| :--- | :--- |
| `main` / latest `v0.x` | Yes |
| Older snapshots | No |

## Security Architecture Summary

PocketDeck is designed for **self-hosted personal and team infrastructure**. Because it provides remote access to AI coding agents and interactive shells, it enforces multiple defense-in-depth layers:

1. **Authentication & Brute-Force Protection**
   - Generates a 48-character random hex Bearer token (192 bits of entropy) on first run, stored in `~/.config/pocket-deck/config.json` with `0600` permissions.
   - Verifies Bearer tokens with constant-time SHA-256 digest comparison (`crypto.timingSafeEqual`) to prevent timing and length side-channels.
   - Locks out IPs for 15 minutes after 10 consecutive failed HTTP or WebSocket upgrade attempts, using bounded LRU tracking (`2000` entries) that evicts unblocked/expired entries first so active bans cannot be flushed.
   - Trusts `CF-Connecting-IP` / `X-Forwarded-For` headers **only** from loopback reverse proxies (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) unless `POCKET_DECK_TRUST_PROXY=1` is explicitly configured.
2. **Filesystem & Git Confinement (`allowedRoot`)**
   - All workspace browsing, file previews, raw file serving, uploads, Git queries, session `cwd`, and PTY `cwd` inputs are checked against `allowedRoot`.
   - Symlink resolution follows both existing and **dangling symlinks** (with a 40-hop loop guard) and fails closed on errors so symlinks cannot escape `allowedRoot` during reads or file creation.
   - Git commands run with `--literal-pathspecs` and scope unfiltered diffs when the repository root lies above `allowedRoot`.
   - Native transcript discovery rejects dot-traversal session IDs (`..`, `.`) and confines `agy` transcript paths inside the expected brain directory.
3. **XSS & Browser Origin Isolation**
   - Raw workspace files served at `/api/files/raw` carry `Content-Security-Policy: default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox`, `X-Content-Type-Options: nosniff`, and sanitized `Content-Disposition` headers so untrusted `.html`/`.svg` files in a workspace cannot execute scripts in PocketDeck's origin.
   - The Markdown renderer escapes raw HTML, strips NUL bytes, rejects `javascript:` / `data:` / `vbscript:` / protocol-relative `//` hrefs, and isolates link attributes from inline formatting passes.
   - Notification and deep-link URLs are validated to allow only `http://` and `https://` schemes.
4. **Process & Resource Limits**
   - Request JSON bodies are capped at 2 MiB; uploads at 20 MiB raw (28 MiB request envelope); WebSocket frames at 1 MiB.
   - Concurrent PTY sessions are bounded (`32` max), stale async `attach` generations are discarded immediately, and stubborn PTY child process groups are escalated (`SIGHUP` -> `SIGTERM` -> `SIGKILL`) to prevent zombie processes.
   - Static gzip cache is bounded by entry count (`64`), per-file size (`5 MiB`), and total memory (`16 MiB` LRU).

## Hardening Recommendations for Operators

- **Prefer private networking**: Bind to a Tailscale IP (`--host 100.x.y.z`) or bind to `127.0.0.1` behind `tailscale serve` / Cloudflare Tunnel / reverse proxy with TLS.
- **Scope `--allowed-root` tightly**: Point `--allowed-root` to your dedicated code workspace directory (e.g. `~/code`), never to `/` or `$HOME`.
- **Rotate tokens safely**: Use `pocket-deck set-password --stdin` instead of passing secrets on the shell command line so passwords do not appear in shell history or `ps`.
- **Review snippets & SSH config**: Only configure trusted hosts in `~/.ssh/config`, and avoid exposing the daemon directly on untrusted public networks without HTTPS.

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues.**

1. Use **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab) to submit a private report.
2. Include reproduction steps, affected files/endpoints, potential impact, and any suggested mitigation.
3. We aim to acknowledge reports within **72 hours** and coordinate a fix and disclosure timeline with the reporter.
