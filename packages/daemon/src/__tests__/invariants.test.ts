import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8')) as Record<string, unknown>;
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === 'android' ||
      entry.name === 'coverage'
    )
      continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx|js|mjs|css|html|sh|example|md|json)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('OSS release architectural & privacy invariants', () => {
  it('enforces the Three-Zero Rule (Zero-GMS, Zero-ACP, Zero node-gyp) in all package manifests', () => {
    const pkgPaths = [
      'package.json',
      'packages/shared/package.json',
      'packages/daemon/package.json',
      'apps/web/package.json',
    ];
    const forbidden = /firebase|play-services|google-services|node-gyp|node-pty|@agentclientprotocol/i;
    for (const rel of pkgPaths) {
      const pkg = readJson(rel);
      const deps = {
        ...(pkg.dependencies as Record<string, string> | undefined),
        ...(pkg.devDependencies as Record<string, string> | undefined),
      };
      for (const name of Object.keys(deps)) {
        expect(name, `Forbidden dependency "${name}" found in ${rel}`).not.toMatch(forbidden);
      }
    }
  });

  it('verifies sw.js declares a versioned CACHE_NAME and excludes /api/ and /ws/ routes', () => {
    const sw = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/public/sw.js'), 'utf8');
    expect(sw).toMatch(/const CACHE_NAME = 'pocketdeck-shell-v\d+';/);
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("url.pathname.startsWith('/ws/')");
  });

  it('verifies .gitignore excludes runtime upload directories and PWA manifest has PNG icons', () => {
    const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
    expect(gitignore).toContain('.pocket-deck/');
    expect(gitignore).toContain('.pocket-deck-uploads/');

    const manifest = readJson('apps/web/public/manifest.webmanifest') as {
      icons?: Array<{ src: string; sizes?: string; type?: string }>;
    };
    const icons = manifest.icons ?? [];
    expect(icons.some((i) => i.type === 'image/png' && i.sizes === '192x192')).toBe(true);
    expect(icons.some((i) => i.type === 'image/png' && i.sizes === '512x512')).toBe(true);
    for (const icon of icons) {
      const cleanRel = icon.src.replace(/^\/+/, '');
      expect(fs.existsSync(path.join(REPO_ROOT, 'apps/web/public', cleanRel))).toBe(true);
    }
  });

  it('contains zero hardcoded secrets, private keys, personal home paths, or real public IPv4 addresses', () => {
    const scanDirs = ['packages', 'apps', 'scripts', 'docs', '.github'].map((d) => path.join(REPO_ROOT, d));
    const rootDocs = fs
      .readdirSync(REPO_ROOT, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.(md|json)$/.test(e.name))
      .map((e) => path.join(REPO_ROOT, e.name));
    const files = [...scanDirs.flatMap((d) => walkSourceFiles(d)), ...rootDocs];
    const selfPath = fileURLToPath(import.meta.url);
    const forbiddenPatterns = [
      /-----BEGIN (?:RSA |OPENSSH |EC |)PRIVATE KEY-----/,
      /\b(?:ghp|gho)_[A-Za-z0-9]{20,}\b/,
      /\bAKIA[0-9A-Z]{16}\b/,
      /\/home\/[a-z][a-z0-9_-]{1,20}\//,
      /\/Users\/[a-zA-Z][a-zA-Z0-9_-]{1,20}\//,
      /qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[a-f0-9-]{20,}/i,
    ];
    // Allowed documentation/private/loopback/CGNAT/RFC5737 IPv4 ranges
    const safeIpv4Re =
      /^(?:0\.0\.0\.0|127\.|10\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;

    for (const file of files) {
      if (path.resolve(file) === path.resolve(selfPath)) continue;
      const rel = path.relative(REPO_ROOT, file);
      const content = fs.readFileSync(file, 'utf8');
      for (const pat of forbiddenPatterns) {
        expect(content, `Forbidden secret/path pattern ${pat} found in ${rel}`).not.toMatch(pat);
      }
      for (const m of content.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/g)) {
        const ip = m[1]!;
        const octets = ip.split('.').map(Number);
        if (octets.some((o) => o > 255)) continue; // version numbers or non-IPs
        expect(
          safeIpv4Re.test(ip),
          `Non-RFC5737/non-private IPv4 "${ip}" found in ${rel} — use RFC 5737 test ranges instead`,
        ).toBe(true);
      }
    }
  });

  it('keeps all React hooks in ChatTab before conditional early returns', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/components/ChatTab.tsx'), 'utf8');
    const viewAIdx = src.indexOf('if (activeSessionId) {');
    expect(viewAIdx).toBeGreaterThan(0);
    const afterEarlyReturns = src.slice(viewAIdx);
    expect(afterEarlyReturns).not.toMatch(/\buse(?:State|Effect|Memo|Callback|Ref|AndroidBack)\s*\(/);
  });
});
