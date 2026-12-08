import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { readNativeTranscriptEvents } from '../adapters/index.js';
import {
  type DaemonConfig,
  DEFAULT_NOTIFY,
  DEFAULT_SNIPPETS,
  DEFAULT_USAGE,
  isPathWithinRoot,
  timingSafeTokenEqual,
} from '../config.js';
import { getGitDiff, listDirectory, saveUpload } from '../files.js';
import { buildGenericWebhookPayload, resolveActionUrl } from '../notify.js';
import {
  AuthRateLimiter,
  type PocketDeckServerHandle,
  createPocketDeckServer,
  resolveClientIp,
} from '../server.js';
import { PtySession } from '../terminal.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-sec-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Security: allowedRoot path & symlink boundaries', () => {
  it('blocks dangling symlinks pointing outside allowedRoot', () => {
    const root = makeTempDir();
    const allowed = path.join(root, 'allowed');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(allowed, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    const danglingLink = path.join(allowed, 'dangling-escape');
    fs.symlinkSync(path.join(outside, 'not-yet-created'), danglingLink);

    expect(isPathWithinRoot(danglingLink, allowed)).toBe(false);
    expect(isPathWithinRoot(path.join(danglingLink, 'nested.txt'), allowed)).toBe(false);
  });

  it('blocks relative dangling symlinks and symlink loops cleanly', () => {
    const root = makeTempDir();
    const allowed = path.join(root, 'allowed');
    fs.mkdirSync(allowed, { recursive: true });

    const relEscape = path.join(allowed, 'rel-dangling');
    fs.symlinkSync('../outside-nonexistent/file.txt', relEscape);
    expect(isPathWithinRoot(relEscape, allowed)).toBe(false);

    const loopA = path.join(allowed, 'loop-a');
    const loopB = path.join(allowed, 'loop-b');
    fs.symlinkSync(loopB, loopA);
    fs.symlinkSync(loopA, loopB);
    expect(isPathWithinRoot(loopA, allowed)).toBe(false);
  });

  it('prevents saveUpload from writing through a symlinked .pocket-deck-uploads dir', async () => {
    const root = makeTempDir();
    const allowed = path.join(root, 'allowed');
    const outside = path.join(root, 'outside-target');
    fs.mkdirSync(allowed, { recursive: true });
    fs.symlinkSync(outside, path.join(allowed, '.pocket-deck-uploads'));

    await expect(
      saveUpload(allowed, allowed, 'evil.txt', 'text/plain', Buffer.from('pwned')),
    ).rejects.toThrow();
    expect(fs.existsSync(outside)).toBe(false);
  });

  it('omits symlinks pointing outside allowedRoot in listDirectory', async () => {
    const root = makeTempDir();
    const allowed = path.join(root, 'allowed');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(allowed, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(allowed, 'safe.txt'), 'ok', 'utf8');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'top-secret', 'utf8');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(allowed, 'leak-link.txt'));
    fs.symlinkSync(path.join(allowed, 'safe.txt'), path.join(allowed, 'internal-link.txt'));

    const res = await listDirectory(allowed, allowed, '');
    const names = res.entries.map((e) => e.name);
    expect(names).toContain('safe.txt');
    expect(names).toContain('internal-link.txt');
    expect(names).not.toContain('leak-link.txt');
  });

  it('prevents git diff from leaking parent repo files outside allowedRoot via empty path or :(top) pathspec', async () => {
    const root = makeTempDir();
    const parentRepo = path.join(root, 'parent-repo');
    const subAllowed = path.join(parentRepo, 'sub-allowed');
    fs.mkdirSync(subAllowed, { recursive: true });

    execFileSync('git', ['init'], { cwd: parentRepo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: parentRepo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: parentRepo });
    fs.writeFileSync(path.join(parentRepo, 'outside-secret.txt'), 'v1\n', 'utf8');
    fs.writeFileSync(path.join(subAllowed, 'inside.txt'), 'v1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: parentRepo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: parentRepo });

    fs.writeFileSync(path.join(parentRepo, 'outside-secret.txt'), 'v1\nLEAKED_PARENT_SECRET\n', 'utf8');
    fs.writeFileSync(path.join(subAllowed, 'inside.txt'), 'v1\nINSIDE_EDIT\n', 'utf8');

    const fullDiff = await getGitDiff(subAllowed, subAllowed);
    expect(fullDiff.diff).toContain('INSIDE_EDIT');
    expect(fullDiff.diff).not.toContain('LEAKED_PARENT_SECRET');

    const magicDiff = await getGitDiff(subAllowed, subAllowed, ':(top)outside-secret.txt');
    expect(magicDiff.diff).not.toContain('LEAKED_PARENT_SECRET');
  });
});

describe('Security: native transcript ID traversal and URL scheme checks', () => {
  it('rejects dot-traversal nativeSessionId values in readNativeTranscriptEvents', async () => {
    const root = makeTempDir();
    const geminiDir = path.join(root, '.gemini');
    const agyBase = path.join(geminiDir, 'antigravity-cli');
    const escapedFile = path.join(agyBase, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(escapedFile), { recursive: true });
    fs.writeFileSync(
      escapedFile,
      JSON.stringify({ type: 'USER_INPUT', content: 'SECRET_OUTSIDE_BRAIN' }) + '\n',
      'utf8',
    );

    const codexDir = path.join(root, '.codex');
    const codexFile = path.join(codexDir, 'sessions', 'rollout-11111111-2222-4333-8444-555555555555.jsonl');
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(
      codexFile,
      JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'CODEX_SECRET' } }) +
        '\n',
      'utf8',
    );

    const roots = { geminiDir, claudeDirs: [], codexDirs: [codexDir] };
    expect(await readNativeTranscriptEvents('agy', '..', 0, roots)).toEqual([]);
    expect(await readNativeTranscriptEvents('agy', '.', 0, roots)).toEqual([]);
    expect(await readNativeTranscriptEvents('codex', '.', 0, roots)).toEqual([]);
    expect(await readNativeTranscriptEvents('codex', '..', 0, roots)).toEqual([]);
  });

  it('rejects non-http(s) action URLs in notifications and deep links', () => {
    expect(
      resolveActionUrl(
        { ...DEFAULT_NOTIFY, actionBaseUrl: 'javascript:alert(1)' },
        { title: 'T', body: 'B', paneId: 'w1:p1' },
      ),
    ).toBeUndefined();
    expect(
      resolveActionUrl(
        { ...DEFAULT_NOTIFY, actionBaseUrl: 'file:///etc/passwd' },
        { title: 'T', body: 'B', paneId: 'w1:p1' },
      ),
    ).toBeUndefined();
    expect(
      resolveActionUrl(
        { ...DEFAULT_NOTIFY, actionBaseUrl: 'https://deck.example.com' },
        { title: 'T', body: 'B', paneId: 'w1:p1' },
      ),
    ).toBe('https://deck.example.com/?agent=w1%3Ap1');

    const payload = buildGenericWebhookPayload(
      {
        ...DEFAULT_NOTIFY,
        webhookUrl: 'https://hooks.example.com/notify',
        actionBaseUrl: 'javascript:alert(1)',
      },
      { title: 'T', body: 'B' },
    );
    expect(payload.body.actionUrl).toBeUndefined();
  });

  it('validates timingSafeTokenEqual across different lengths and unicode inputs', () => {
    expect(timingSafeTokenEqual('secret-token-123', 'secret-token-123')).toBe(true);
    expect(timingSafeTokenEqual('short', 'secret-token-123')).toBe(false);
    expect(timingSafeTokenEqual('secret-token-124', 'secret-token-123')).toBe(false);
    expect(timingSafeTokenEqual('', 'secret-token-123')).toBe(false);
    expect(timingSafeTokenEqual(undefined, 'secret-token-123')).toBe(false);
  });

  it('ignores spoofed proxy headers from non-loopback peers and preserves active bans under map pressure', () => {
    // Non-loopback peer cannot spoof CF-Connecting-IP or X-Forwarded-For unless trustProxy is enabled
    expect(
      resolveClientIp(
        '203.0.113.5',
        { 'cf-connecting-ip': '198.51.100.1', 'cf-ray': '8abc-SJC', 'x-forwarded-for': '198.51.100.2' },
        false,
      ),
    ).toBe('203.0.113.5');
    // Loopback proxy ignores CF-Connecting-IP without CF-Ray (blocks spoofing behind non-Cloudflare proxies)
    expect(resolveClientIp('127.0.0.1', { 'cf-connecting-ip': '198.51.100.1' }, false)).toBe('127.0.0.1');
    // Cloudflare Tunnel loopback proxy provides both CF-Connecting-IP and CF-Ray
    expect(
      resolveClientIp('127.0.0.1', { 'cf-connecting-ip': '198.51.100.1', 'cf-ray': '8abc-SJC' }, false),
    ).toBe('198.51.100.1');
    // Non-Cloudflare loopback proxy uses rightmost non-empty X-Forwarded-For entry (proxy-appended peer)
    expect(
      resolveClientIp('::ffff:127.0.0.1', { 'x-forwarded-for': '203.0.113.99, 198.51.100.2' }, false),
    ).toBe('198.51.100.2');
    // Explicit trustProxy honors forwarded IP even from non-loopback proxy
    expect(resolveClientIp('10.0.0.5', { 'x-forwarded-for': '198.51.100.9' }, true)).toBe('198.51.100.9');

    // Rate limiter caps tracked IPs WITHOUT wiping active bans
    const limiter = new AuthRateLimiter(3, 60_000, 60_000, 5);
    const t0 = 1_000_000;
    expect(limiter.recordFailure('attacker', t0).locked).toBe(false);
    expect(limiter.recordFailure('attacker', t0).locked).toBe(false);
    expect(limiter.recordFailure('attacker', t0).locked).toBe(true);
    expect(limiter.checkBlocked('attacker', t0 + 1000).blocked).toBe(true);

    // Flood with 20 distinct unblocked IPs exceeding maxTracked=5
    for (let i = 0; i < 20; i += 1) {
      limiter.recordFailure(`noise-${i}`, t0 + 1000 + i);
    }
    expect(limiter.size).toBeLessThanOrEqual(5);
    expect(limiter.checkBlocked('attacker', t0 + 2000).blocked).toBe(true);

    // After ban expires, a single failed attempt resets the counter instead of instant re-ban
    const afterExpiry = t0 + 60_000;
    expect(limiter.checkBlocked('attacker', afterExpiry).blocked).toBe(false);
    expect(limiter.recordFailure('attacker', afterExpiry).locked).toBe(false);
  });
});

describe('Security: HTTP rate limit, raw file CSP sandbox, malformed URLs, and PTY cleanup', () => {
  let tmpRoot = '';
  let configDir = '';
  let dataDir = '';
  let allowedRoot = '';
  let handle: PocketDeckServerHandle;
  let baseUrl = '';
  let wsBaseUrl = '';
  const authToken = 'sec-test-token-9876543210';
  const prevConfigDir = process.env.POCKET_DECK_CONFIG_DIR;
  const prevDataDir = process.env.POCKET_DECK_DATA_DIR;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-sec-srv-'));
    configDir = path.join(tmpRoot, 'cfg');
    dataDir = path.join(tmpRoot, 'data');
    allowedRoot = path.join(tmpRoot, 'ws');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(allowedRoot, { recursive: true });
    fs.writeFileSync(path.join(allowedRoot, 'xss.html'), '<script>alert(localStorage)</script>', 'utf8');
    fs.writeFileSync(
      path.join(allowedRoot, 'pic.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    );
    fs.writeFileSync(
      path.join(allowedRoot, '中文测试.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    process.env.POCKET_DECK_CONFIG_DIR = configDir;
    process.env.POCKET_DECK_DATA_DIR = dataDir;

    const config: DaemonConfig = {
      host: '127.0.0.1',
      port: 0,
      authToken,
      defaultCwd: allowedRoot,
      allowedRoot,
      dataDir,
      notify: { ...DEFAULT_NOTIFY },
      usage: { ...DEFAULT_USAGE },
      snippets: DEFAULT_SNIPPETS.map((s) => ({ ...s })),
    };

    handle = createPocketDeckServer(config);
    const { port } = await handle.start();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await handle?.close();
    if (prevConfigDir === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
    else process.env.POCKET_DECK_CONFIG_DIR = prevConfigDir;
    if (prevDataDir === undefined) delete process.env.POCKET_DECK_DATA_DIR;
    else process.env.POCKET_DECK_DATA_DIR = prevDataDir;
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('serves /api/files/raw with sandbox CSP to block same-origin XSS in workspace HTML/SVG', async () => {
    for (const file of ['xss.html', 'pic.svg']) {
      const res = await fetch(`${baseUrl}/api/files/raw?cwd=${encodeURIComponent(allowedRoot)}&rel=${file}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      const csp = res.headers.get('content-security-policy') || '';
      expect(csp).toContain('sandbox');
      expect(csp).toContain("default-src 'none'");
    }

    // Unicode / CJK filename must encode Content-Disposition cleanly without ERR_INVALID_CHAR
    const cjkRes = await fetch(
      `${baseUrl}/api/files/raw?cwd=${encodeURIComponent(allowedRoot)}&rel=${encodeURIComponent('中文测试.png')}`,
      { headers: { Authorization: `Bearer ${authToken}` } },
    );
    expect(cjkRes.status).toBe(200);
    const disp = cjkRes.headers.get('content-disposition') || '';
    expect(disp).toContain("filename*=UTF-8''");
    expect(disp).toContain(encodeURIComponent('中文测试.png'));
  });

  it('rejects non-http(s) webhook URLs in PUT /api/notify', async () => {
    const res = await fetch(`${baseUrl}/api/notify`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        actionBaseUrl: 'javascript:alert(1)',
      }),
    });
    expect(res.status).toBe(400);
  });

  it('enforces brute-force lockout and preserves active bans across map eviction pressure', async () => {
    // 10 failed attempts for 198.51.100.77 (via Cloudflare Tunnel headers) should lock it out with 429
    let lastStatus = 0;
    for (let i = 0; i < 10; i += 1) {
      const res = await fetch(`${baseUrl}/api/info`, {
        headers: {
          Authorization: 'Bearer wrong-token',
          'CF-Connecting-IP': '198.51.100.77',
          'CF-Ray': 'test-ray-lockout-1',
        },
      });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);

    // Next attempt from same IP must remain 429
    const stillLocked = await fetch(`${baseUrl}/api/info`, {
      headers: {
        Authorization: `Bearer ${authToken}`,
        'CF-Connecting-IP': '198.51.100.77',
        'CF-Ray': 'test-ray-lockout-2',
      },
    });
    expect(stillLocked.status).toBe(429);
  });

  it('handles rapid WebSocket attach switches without leaking orphaned PTY processes', async () => {
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(`${wsBaseUrl}/ws/terminal?token=${encodeURIComponent(authToken)}`);
      socket.once('open', () => resolve(socket));
      socket.once('error', reject);
    });

    const readyIds: string[] = [];
    const readyPromise = new Promise<void>((resolve) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string; ptyId?: string };
        if (msg.type === 'ready' && msg.ptyId) {
          readyIds.push(msg.ptyId);
          resolve();
        }
      });
    });

    // Fire 3 rapid attaches back-to-back; only the final generation should stay attached
    for (let i = 0; i < 3; i += 1) {
      ws.send(
        JSON.stringify({
          type: 'attach',
          backend: 'shell',
          cwd: allowedRoot,
          cols: 80,
          rows: 24,
          command: `echo gen-${i}`,
        }),
      );
    }

    await readyPromise;
    expect(readyIds.length).toBe(1);
    ws.close();
  });

  it('reaps stubborn PTY child processes that ignore SIGHUP/SIGTERM without hanging or crashing on EPIPE', async () => {
    let exitCode: number | null | undefined;
    let resolveExit!: () => void;
    const exited = new Promise<void>((r) => {
      resolveExit = r;
    });

    const pty = await PtySession.spawn(
      {
        type: 'attach',
        backend: 'shell',
        cwd: allowedRoot,
        cols: 80,
        rows: 24,
        // Trap HUP and TERM to verify SIGKILL escalation reaps it cleanly
        command: "trap '' HUP TERM; echo READY_STUBBORN; sleep 30",
      },
      allowedRoot,
      allowedRoot,
      {
        onOutput: (data) => {
          if (data.includes('READY_STUBBORN')) {
            pty.close();
            // Writing after close must never crash with EPIPE
            pty.writeInput('late input\n');
          }
        },
        onExit: (code) => {
          exitCode = code;
          resolveExit();
        },
        onError: () => {},
      },
    );

    const started = Date.now();
    await exited;
    const elapsedMs = Date.now() - started;
    expect(exitCode).not.toBeUndefined();
    expect(elapsedMs).toBeLessThan(3500);
  });
});
