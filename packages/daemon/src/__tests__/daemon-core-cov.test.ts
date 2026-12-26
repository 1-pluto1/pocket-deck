import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import type { ChatSession, NotifyConfig } from '@pocket-deck/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFY, isPathWithinRoot, loadConfig, saveConfig, timingSafeTokenEqual } from '../config.js';
import {
  getGitDiff,
  getGitStatus,
  listDirectory,
  readFilePreview,
  resolveRawFile,
  resolveWorkspaceCwd,
  saveUpload,
  WorkspaceFileError,
} from '../files.js';
import {
  buildGenericWebhookPayload,
  dispatchNotification,
  isSafeHttpUrl,
  resolveActionUrl,
} from '../notify.js';
import {
  mutateCliPermissionRule,
  parseCliPermissionEngine,
  parseCliPermissionKind,
  parseCliPermissionScope,
  readCliPermissions,
  validatePermissionRule,
} from '../permissions.js';
import { SessionStore } from '../store.js';
import { PtySession, resolvePtyCommand } from '../terminal.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-core-cov-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.doUnmock('node:child_process');
  vi.doUnmock('qrcode');
  vi.doUnmock('../server.js');
  vi.doUnmock('../server/static.js');
  vi.doUnmock('../system.js');
});

describe('version.ts coverage', () => {
  it('reads package version normally and falls back when unreadable or invalid', async () => {
    vi.resetModules();
    const normal = await import('../version.js');
    expect(normal.DAEMON_VERSION).toMatch(/^\d+\.\d+\.\d+/);

    vi.resetModules();
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw new Error('ENOENT');
    });
    const fallbackErr = await import('../version.js');
    expect(fallbackErr.DAEMON_VERSION).toBe('0.3.2');

    vi.resetModules();
    vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify({ version: '   ' }));
    const fallbackEmpty = await import('../version.js');
    expect(fallbackEmpty.DAEMON_VERSION).toBe('0.3.2');
  });
});

describe('config.ts coverage', () => {
  it('handles env overrides, corrupt config.json, fallback types, and symlink/path guards', () => {
    const cfgDir = makeTempDir('pd-cfg-');
    const dataDir = makeTempDir('pd-data-');
    const rootDir = makeTempDir('pd-root-');
    const keys = [
      'POCKET_DECK_CONFIG_DIR',
      'POCKET_DECK_DATA_DIR',
      'POCKET_DECK_TOKEN',
      'POCKET_DECK_CWD',
      'POCKET_DECK_ALLOWED_ROOT',
      'POCKET_DECK_PORT',
      'POCKET_DECK_HOST',
      'POCKET_DECK_NAME',
      'POCKET_DECK_USAGE_URL',
    ] as const;
    const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

    try {
      process.env.POCKET_DECK_CONFIG_DIR = cfgDir;
      process.env.POCKET_DECK_DATA_DIR = dataDir;
      for (const k of keys.slice(2)) delete process.env[k];

      // Corrupt JSON triggers reset + save
      fs.writeFileSync(path.join(cfgDir, 'config.json'), '{not-json', 'utf8');
      const recovered = loadConfig();
      expect(recovered.port).toBe(8787);
      expect(recovered.host).toBe('0.0.0.0');
      expect(recovered.authToken.length).toBeGreaterThanOrEqual(32);

      // Invalid port env, non-string notify fields, non-array snippets, whitespace nodeName
      fs.writeFileSync(
        path.join(cfgDir, 'config.json'),
        JSON.stringify({
          host: '127.0.0.1',
          port: 9001,
          nodeName: '   ',
          authToken: 'saved-token-123456',
          defaultCwd: rootDir,
          allowedRoot: rootDir,
          notify: {
            ntfyUrl: 123,
            ntfyTopic: null,
            ntfyToken: false,
            webhookUrl: {},
            serverChanKey: [],
            actionBaseUrl: 42,
            notifyOnComplete: 'yes',
            notifyOnBlocked: 0,
            notifyOnError: null,
          },
          usage: { feedUrl: 123 },
          snippets: 'invalid',
        }),
        'utf8',
      );
      process.env.POCKET_DECK_PORT = 'not-a-number';
      const loadedInvalid = loadConfig();
      expect(loadedInvalid.port).toBe(9001);
      expect(loadedInvalid.nodeName).toBeUndefined();
      expect(loadedInvalid.notify).toEqual(DEFAULT_NOTIFY);
      expect(loadedInvalid.usage).toEqual({ feedUrl: '' });
      expect(loadedInvalid.snippets.length).toBeGreaterThan(0);

      // Valid env overrides including numeric port, host, cwd, allowedRoot, name, token
      process.env.POCKET_DECK_TOKEN = 'env-token-123456';
      process.env.POCKET_DECK_CWD = rootDir;
      process.env.POCKET_DECK_ALLOWED_ROOT = rootDir;
      process.env.POCKET_DECK_PORT = '9999';
      process.env.POCKET_DECK_HOST = '127.0.0.1';
      process.env.POCKET_DECK_NAME = `  ${'a'.repeat(60)}  `;
      const envLoaded = loadConfig();
      expect(envLoaded.authToken).toBe('env-token-123456');
      expect(envLoaded.port).toBe(9999);
      expect(envLoaded.nodeName).toHaveLength(48);
      saveConfig(envLoaded);

      // timingSafeTokenEqual edge cases
      expect(timingSafeTokenEqual(undefined, 'abc')).toBe(false);
      expect(timingSafeTokenEqual('abc', '')).toBe(false);
      expect(timingSafeTokenEqual('abc', 'abc')).toBe(true);
      expect(timingSafeTokenEqual('abc', 'abd')).toBe(false);

      // isPathWithinRoot edge cases
      expect(isPathWithinRoot('', rootDir)).toBe(false);
      expect(isPathWithinRoot(rootDir, '')).toBe(false);
      expect(isPathWithinRoot(`${rootDir}\0bad`, rootDir)).toBe(false);
      expect(isPathWithinRoot(rootDir, rootDir)).toBe(true);
      expect(isPathWithinRoot(path.join(rootDir, 'missing', 'nested'), rootDir)).toBe(true);
      expect(isPathWithinRoot(path.dirname(rootDir), rootDir)).toBe(false);

      // Symlink loop (> 40 hops)
      const loopA = path.join(rootDir, 'loopA');
      const loopB = path.join(rootDir, 'loopB');
      fs.symlinkSync(loopB, loopA);
      fs.symlinkSync(loopA, loopB);
      expect(isPathWithinRoot(loopA, rootDir)).toBe(false);

      // Symlink pointing directly to existing file inside root
      const realFile = path.join(rootDir, 'real.txt');
      fs.writeFileSync(realFile, 'ok');
      const linkToReal = path.join(rootDir, 'link-real');
      fs.symlinkSync(realFile, linkToReal);
      expect(isPathWithinRoot(linkToReal, rootDir)).toBe(true);

      // Symlink pointing to missing nested path
      const linkToMissing = path.join(rootDir, 'link-missing');
      fs.symlinkSync(path.join(rootDir, 'nonexistent'), linkToMissing);
      expect(isPathWithinRoot(path.join(linkToMissing, 'sub'), rootDir)).toBe(true);

      // lstatSync non-ENOENT error
      vi.spyOn(fs, 'lstatSync').mockImplementationOnce(() => {
        const err = new Error('EACCES') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      });
      expect(isPathWithinRoot(realFile, rootDir)).toBe(false);

      // readlinkSync failure
      vi.spyOn(fs, 'readlinkSync').mockImplementationOnce(() => {
        throw new Error('EIO');
      });
      expect(isPathWithinRoot(linkToReal, rootDir)).toBe(false);

      // realpathSync failure
      vi.spyOn(fs, 'realpathSync').mockImplementationOnce(() => {
        throw new Error('EIO');
      });
      expect(isPathWithinRoot(realFile, rootDir)).toBe(false);

      // Load config with defaultCwd override (allowedRoot absent) and with neither override
      fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ authToken: 't-12345678' }), 'utf8');
      delete process.env.POCKET_DECK_ALLOWED_ROOT;
      delete process.env.POCKET_DECK_CWD;
      expect(loadConfig({ defaultCwd: rootDir }).allowedRoot).toBe(rootDir);
      expect(loadConfig().allowedRoot).toBeTruthy();

      // Default config/data dirs when env vars are unset
      delete process.env.POCKET_DECK_CONFIG_DIR;
      delete process.env.POCKET_DECK_DATA_DIR;
      const fakeHome = makeTempDir('pd-home-cfg-');
      vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);
      const defaultEnvCfg = loadConfig({ defaultCwd: rootDir, allowedRoot: rootDir });
      expect(defaultEnvCfg.dataDir).toBe(path.join(fakeHome, '.local', 'share', 'pocket-deck'));
      vi.restoreAllMocks();
      process.env.POCKET_DECK_CONFIG_DIR = cfgDir;
      process.env.POCKET_DECK_DATA_DIR = dataDir;

      // Missing path all the way to filesystem root (returns joined missingParts on /)
      const origLstat = fs.lstatSync.bind(fs);
      vi.spyOn(fs, 'lstatSync').mockImplementation((p, ...args) => {
        const s = String(p);
        if (s.includes('ghost') || s === rootDir || s === path.dirname(rootDir) || s === path.sep) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return origLstat(p, ...args);
      });
      expect(isPathWithinRoot(path.join(rootDir, 'ghost'), path.join(rootDir, 'ghost2'))).toBe(false);
      expect(isPathWithinRoot(path.sep, path.sep)).toBe(true);
    } finally {
      for (const k of keys) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
    }
  });
});

describe('notify.ts coverage', () => {
  const baseCfg: NotifyConfig = {
    ntfyUrl: 'https://ntfy.example.com/',
    ntfyTopic: 'pd-topic',
    ntfyToken: 'tok-123',
    webhookUrl: 'https://hook.example.com/notify',
    serverChanKey: 'SCT123',
    actionBaseUrl: 'https://app.example.com/?tab=chat',
    notifyOnComplete: true,
    notifyOnBlocked: true,
    notifyOnError: true,
  };

  it('validates URLs, action URLs, RFC2047 headers, and DingTalk/generic payloads', () => {
    expect(isSafeHttpUrl('')).toBe(false);
    expect(isSafeHttpUrl('not-a-url')).toBe(false);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('http://127.0.0.1:8787')).toBe(true);
    expect(isSafeHttpUrl('https://example.com')).toBe(true);

    expect(resolveActionUrl({ ...baseCfg, actionBaseUrl: '' }, { title: 't', body: 'b' })).toBeUndefined();
    expect(
      resolveActionUrl(baseCfg, { title: 't', body: 'b', actionUrl: 'ftp://example.com' }),
    ).toBeUndefined();
    expect(resolveActionUrl(baseCfg, { title: 't', body: 'b' })).toBe('https://app.example.com/?tab=chat');
    expect(resolveActionUrl(baseCfg, { title: 't', body: 'b', paneId: 'pane-1' })).toBe(
      'https://app.example.com/?tab=chat&agent=pane-1',
    );
    expect(
      resolveActionUrl(baseCfg, {
        title: 't',
        body: 'b',
        paneId: 'pane-2',
        actionUrl: 'https://app.example.com/?agent=keep-me',
      }),
    ).toBe('https://app.example.com/?agent=keep-me');

    const dingWithAction = buildGenericWebhookPayload(
      { ...baseCfg, webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc' },
      { title: 'Done', body: 'Build ok', paneId: 'p1' },
    );
    expect(dingWithAction.kind).toBe('dingtalk');
    expect(String((dingWithAction.body.markdown as { text: string }).text)).toContain('agent=p1');

    const dingNoAction = buildGenericWebhookPayload(
      { ...baseCfg, actionBaseUrl: '', webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc' },
      { title: 'Done', body: 'Build ok' },
    );
    expect(String((dingNoAction.body.markdown as { text: string }).text)).not.toContain('PocketDeck');

    const genericHigh = buildGenericWebhookPayload(baseCfg, {
      title: 'Blocked',
      body: 'Need approval',
      priority: 'high',
      host: 'box-1',
      source: 'codex',
      cwd: '/workspace/demo',
      durationMs: 1200,
      preview: 'ok',
    });
    expect(genericHigh.kind).toBe('generic');
    expect(genericHigh.body.status).toBe('blocked');

    const genericInfo = buildGenericWebhookPayload(baseCfg, { title: 'Info', body: 'hi' });
    expect(genericInfo.body.status).toBe('info');
    expect(genericInfo.body.host).toBe(os.hostname());

    const genericExplicit = buildGenericWebhookPayload(baseCfg, {
      title: 'Err',
      body: 'boom',
      status: 'error',
    });
    expect(genericExplicit.body.status).toBe('error');
  });

  it('dispatches ntfy, ServerChan, and generic/DingTalk webhooks covering ok and error branches', async () => {
    expect(
      await dispatchNotification(
        { ...baseCfg, ntfyTopic: '', serverChanKey: '', webhookUrl: '' },
        {
          title: 't',
          body: 'b',
        },
      ),
    ).toEqual([]);

    // Success path with non-ASCII title, tags (some filtered out), token, click URL, cwd
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ code: 0, errcode: 0 }), { status: 200 });
    });
    const okResults = await dispatchNotification(baseCfg, {
      title: '完成任务\nDone',
      body: 'Everything passed',
      priority: 'high',
      tags: ['white_check_mark', '非ascii', 'rocket,star\r\n'],
      cwd: '/workspace/app',
    });
    expect(okResults.every((r) => r.ok)).toBe(true);
    const ntfyCall = fetchSpy.mock.calls[0]!;
    const ntfyHeaders = (ntfyCall[1] as RequestInit).headers as Record<string, string>;
    expect(ntfyHeaders.Title).toMatch(/^=\?UTF-8\?B\?/);
    expect(ntfyHeaders.Tags).toBe('white_check_mark,rocketstar');
    expect(ntfyHeaders.Authorization).toBe('Bearer tok-123');
    expect(ntfyHeaders.Click).toBe('https://app.example.com/?tab=chat');

    // ASCII title, no token, no action URL, tags all non-ASCII
    await dispatchNotification(
      { ...baseCfg, ntfyToken: '', actionBaseUrl: '', serverChanKey: '', webhookUrl: '' },
      { title: 'Plain ASCII', body: 'ok', tags: ['中文'] },
    );

    // HTTP error responses + non-JSON text
    fetchSpy.mockImplementation(async () => new Response('Server error text', { status: 502 }));
    const httpErrResults = await dispatchNotification(baseCfg, { title: 't', body: 'b' });
    expect(httpErrResults).toHaveLength(3);
    expect(httpErrResults.every((r) => !r.ok && r.detail.startsWith('HTTP 502:'))).toBe(true);

    // ServerChan non-zero code (with and without message) & DingTalk non-zero errcode (with and without errmsg)
    fetchSpy.mockImplementation(async (url) => {
      const s = String(url);
      if (s.includes('sctapi.ftqq.com')) {
        return new Response(JSON.stringify({ code: 40001, message: 'bad key' }), { status: 200 });
      }
      return new Response(JSON.stringify({ errcode: 310000, errmsg: 'bad sign' }), { status: 200 });
    });
    const codeErrs = await dispatchNotification(
      {
        ...baseCfg,
        ntfyTopic: '',
        webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
      },
      { title: 't', body: 'b' },
    );
    expect(codeErrs[0]!.detail).toContain('code 40001: bad key');
    expect(codeErrs[1]!.detail).toContain('errcode 310000: bad sign');

    fetchSpy.mockImplementation(async (url) => {
      const s = String(url);
      if (s.includes('sctapi.ftqq.com')) {
        return new Response(JSON.stringify({ code: 99 }), { status: 200 });
      }
      return new Response(JSON.stringify({ errcode: 88 }), { status: 200 });
    });
    const codeErrsNoMsg = await dispatchNotification(
      {
        ...baseCfg,
        ntfyTopic: '',
        webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
      },
      { title: 't', body: 'b' },
    );
    expect(codeErrsNoMsg[0]!.detail).toContain('code 99:');
    expect(codeErrsNoMsg[1]!.detail).toContain('errcode 88:');

    // Network throws
    fetchSpy.mockImplementation(async () => {
      throw new Error('network down');
    });
    const netErrs = await dispatchNotification(baseCfg, { title: 't', body: 'b' });
    expect(netErrs.every((r) => !r.ok && r.detail === 'network down')).toBe(true);
  });
});

describe('permissions.ts coverage (Codex Starlark & Claude preservation)', () => {
  it('parses and validates engines, scopes, kinds, and rules', () => {
    expect(parseCliPermissionEngine('antigravity')).toBe('agy');
    expect(parseCliPermissionEngine('AGY')).toBe('agy');
    expect(parseCliPermissionEngine('claude')).toBe('claude');
    expect(parseCliPermissionEngine('codex')).toBe('codex');
    expect(() => parseCliPermissionEngine('invalid')).toThrow(/Unsupported permissions engine/);
    expect(() => parseCliPermissionEngine(null)).toThrow(/Unsupported permissions engine/);

    expect(parseCliPermissionScope('project', 'agy')).toBe('global');
    expect(parseCliPermissionScope('project', 'claude')).toBe('project');
    expect(parseCliPermissionScope('other', 'codex')).toBe('global');
    expect(parseCliPermissionScope(123, 'claude')).toBe('global');

    expect(parseCliPermissionKind('ALLOW')).toBe('allow');
    expect(parseCliPermissionKind('deny')).toBe('deny');
    expect(() => parseCliPermissionKind('ask')).toThrow(/Invalid permission kind/);
    expect(() => parseCliPermissionKind(null)).toThrow(/Invalid permission kind/);

    expect(validatePermissionRule('  Bash(ls:*)  ')).toBe('Bash(ls:*)');
    expect(() => validatePermissionRule(123)).toThrow(/must be a string/);
    expect(() => validatePermissionRule('   ')).toThrow(/cannot be empty/);
    expect(() => validatePermissionRule('a'.repeat(241))).toThrow(/exceeds/);
    expect(() => validatePermissionRule('bad\nrule')).toThrow(/control characters/);
  });

  it('handles Codex Starlark prefix_rule kwargs, quotes, comments, prompt decisions, and mutation', () => {
    const homeDir = makeTempDir('pd-perm-home-');
    const rootDir = makeTempDir('pd-perm-root-');
    const rulesPath = path.join(homeDir, '.codex', 'rules', 'default.rules');
    fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
    fs.writeFileSync(
      rulesPath,
      [
        '# Top comment',
        '',
        'prefix_rule(pattern=["git", "status"], decision="allow", justification="safe (#check) \\"ok\\"\\nline\\t1", match=["git status"], not_match=["git status --bad"],) # trailing',
        "prefix_rule(decision='forbidden', pattern=['rm', '-rf',], justification='dangerous')",
        'prefix_rule(pattern=["curl"], decision="prompt", justification="always ask")',
        'prefix_rule(pattern=["echo", "unclosed)',
        'prefix_rule(pattern="not-a-list", decision="allow")',
        'prefix_rule(pattern=[], decision="allow")',
        'prefix_rule(pattern=["git", 123], decision="allow")',
        'prefix_rule(pattern=["git", "diff"], decision="allow") trailing_junk',
        'prefix_rule(not_a_kwarg, pattern=["x"], decision="allow")',
        'prefix_rule(pattern=["git", "log"], decision="allow"',
        'prefix_rule(pattern=["git", "status"], decision="allow")',
        'prefix_rule(pattern=["custom", "a b"], decision="allow", note=(1, 2))',
        'prefix_rule(pattern=["bad\\"',
        'non_rule_helper()',
      ].join('\n') + '\n',
      'utf8',
    );

    const read = readCliPermissions({ engine: 'codex', allowedRoot: rootDir, homeDir });
    expect(read.exists).toBe(true);
    expect(read.allow).toEqual(['git status', 'custom "a b"']);
    expect(read.deny).toEqual(['rm -rf']);

    // Adding an already-present allow rule is a no-op
    const dupAdd = mutateCliPermissionRule({
      action: 'add',
      engine: 'codex',
      kind: 'allow',
      rule: "prefix_rule(decision=\"allow\", pattern=['git', 'status'])",
      allowedRoot: rootDir,
      homeDir,
    });
    expect(dupAdd.changed).toBe(false);

    // Adding a new rule with quoted args & adding deny rule
    const added = mutateCliPermissionRule({
      action: 'add',
      engine: 'codex',
      kind: 'allow',
      rule: 'git commit -m "init commit" \'--allow-empty\'',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(added.changed).toBe(true);
    expect(added.allow).toContain('git commit -m "init commit" --allow-empty');

    // Removing a rule with full prefix_rule syntax preserves comments, prompt rules, and unknown lines
    const removed = mutateCliPermissionRule({
      action: 'remove',
      engine: 'codex',
      kind: 'allow',
      rule: 'git status',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(removed.changed).toBe(true);
    const updatedText = fs.readFileSync(rulesPath, 'utf8');
    expect(updatedText).toContain('# Top comment');
    expect(updatedText).toContain('decision="prompt"');
    expect(updatedText).toContain('non_rule_helper()');
    expect(updatedText).not.toContain('"git", "status"');

    // Removing non-existent rule is no-op
    const noopRemove = mutateCliPermissionRule({
      action: 'remove',
      engine: 'codex',
      kind: 'deny',
      rule: 'does-not-exist',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(noopRemove.changed).toBe(false);

    // Empty tokenized prefix_rule pattern=[] throws 400
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'codex',
        kind: 'allow',
        rule: 'prefix_rule(pattern=[])',
        allowedRoot: rootDir,
        homeDir,
      }),
    ).toThrow(/cannot be empty/);

    // Project scope with missing cwd & valid cwd, removing down to empty file
    expect(() =>
      readCliPermissions({ engine: 'codex', scope: 'project', allowedRoot: rootDir, homeDir }),
    ).toThrow(/cwd is required/);
    const projAdd = mutateCliPermissionRule({
      action: 'add',
      engine: 'codex',
      scope: 'project',
      cwd: rootDir,
      kind: 'deny',
      rule: 'npm publish',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(projAdd.filePath).toBe('.codex/rules/default.rules');
    const projRem = mutateCliPermissionRule({
      action: 'remove',
      engine: 'codex',
      scope: 'project',
      cwd: rootDir,
      kind: 'deny',
      rule: 'npm publish',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(projRem.changed).toBe(true);
    expect(fs.readFileSync(path.join(rootDir, '.codex/rules/default.rules'), 'utf8')).toBe('');

    // Malformed prefix_rule fallback to whitespace tokens
    const fallbackAdd = mutateCliPermissionRule({
      action: 'add',
      engine: 'codex',
      scope: 'project',
      cwd: rootDir,
      kind: 'allow',
      rule: 'prefix_rule(pattern=[bad])',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(fallbackAdd.changed).toBe(true);

    // Unclosed quote in prefix_rule falls through
    const fallbackUnclosed = mutateCliPermissionRule({
      action: 'add',
      engine: 'codex',
      scope: 'project',
      cwd: rootDir,
      kind: 'allow',
      rule: 'prefix_rule(pattern=["bad)',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(fallbackUnclosed.changed).toBe(true);
  });

  it('preserves Claude Code settings fields and enforces JSON/symlink/confinement guards', () => {
    const homeDir = makeTempDir('pd-cl-home-');
    const rootDir = makeTempDir('pd-cl-root-');
    const outsideDir = makeTempDir('pd-cl-out-');

    const claudeGlobalPath = path.join(homeDir, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(claudeGlobalPath), { recursive: true });
    fs.writeFileSync(
      claudeGlobalPath,
      JSON.stringify({
        env: { CUSTOM_FLAG: '1' },
        hooks: { Stop: [{ matcher: '', hooks: [] }] },
        model: 'claude-sonnet-4-6',
        theme: 'dark',
        permissions: {
          defaultMode: 'acceptEdits',
          ask: ['Bash(git push:*)'],
          allow: ['Read', 42, '   ', 'Read'],
          deny: ['Write(.env)'],
        },
      }),
      'utf8',
    );

    const added = mutateCliPermissionRule({
      action: 'add',
      engine: 'claude',
      kind: 'allow',
      rule: 'Bash(npm test:*)',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(added.changed).toBe(true);
    const saved = JSON.parse(fs.readFileSync(claudeGlobalPath, 'utf8'));
    expect(saved.env).toEqual({ CUSTOM_FLAG: '1' });
    expect(saved.hooks).toEqual({ Stop: [{ matcher: '', hooks: [] }] });
    expect(saved.model).toBe('claude-sonnet-4-6');
    expect(saved.theme).toBe('dark');
    expect(saved.permissions.defaultMode).toBe('acceptEdits');
    expect(saved.permissions.ask).toEqual(['Bash(git push:*)']);
    expect(saved.permissions.deny).toEqual(['Write(.env)']);
    expect(saved.permissions.allow).toEqual(['Read', 'Bash(npm test:*)']);

    // Duplicate add and missing remove are no-ops
    expect(
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        kind: 'allow',
        rule: 'Read',
        allowedRoot: rootDir,
        homeDir,
      }).changed,
    ).toBe(false);
    expect(
      mutateCliPermissionRule({
        action: 'remove',
        engine: 'claude',
        kind: 'allow',
        rule: 'Missing',
        allowedRoot: rootDir,
        homeDir,
      }).changed,
    ).toBe(false);
    expect(
      mutateCliPermissionRule({
        action: 'remove',
        engine: 'claude',
        kind: 'allow',
        rule: 'Read',
        allowedRoot: rootDir,
        homeDir,
      }).changed,
    ).toBe(true);

    // AGY global with toolPermission + empty settings.json
    const agyPath = path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json');
    fs.mkdirSync(path.dirname(agyPath), { recursive: true });
    fs.writeFileSync(agyPath, '', 'utf8');
    expect(readCliPermissions({ engine: 'agy', allowedRoot: rootDir, homeDir }).allow).toEqual([]);
    fs.writeFileSync(agyPath, JSON.stringify({ toolPermission: ' auto ' }), 'utf8');
    expect(readCliPermissions({ engine: 'agy', allowedRoot: rootDir, homeDir }).toolPermission).toBe('auto');

    // Non-object JSON, invalid JSON, and unreadable file
    fs.writeFileSync(agyPath, '[]', 'utf8');
    expect(() => readCliPermissions({ engine: 'agy', allowedRoot: rootDir, homeDir })).toThrow(
      /must be a JSON object/,
    );
    fs.writeFileSync(agyPath, '{broken', 'utf8');
    expect(() => readCliPermissions({ engine: 'agy', allowedRoot: rootDir, homeDir })).toThrow(
      /invalid JSON/,
    );
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw new Error('EPERM');
    });
    expect(() => readCliPermissions({ engine: 'agy', allowedRoot: rootDir, homeDir })).toThrow(
      /Failed to read settings file/,
    );

    // Project scope errors and symlink inside/outside allowedRoot
    expect(() =>
      readCliPermissions({ engine: 'claude', scope: 'project', allowedRoot: rootDir, homeDir }),
    ).toThrow(/cwd is required/);

    const claudeProj = path.join(rootDir, '.claude');
    fs.mkdirSync(claudeProj, { recursive: true });
    const realInside = path.join(rootDir, 'target.json');
    fs.writeFileSync(realInside, '{}', 'utf8');
    const localSettings = path.join(claudeProj, 'settings.local.json');
    fs.symlinkSync(realInside, localSettings);
    const symOk = mutateCliPermissionRule({
      action: 'add',
      engine: 'claude',
      scope: 'project',
      cwd: rootDir,
      kind: 'allow',
      rule: 'Read',
      allowedRoot: rootDir,
      homeDir,
    });
    expect(symOk.changed).toBe(true);

    // Directory in place of settings.local.json triggers non-regular file error
    fs.unlinkSync(localSettings);
    fs.mkdirSync(localSettings);
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        scope: 'project',
        cwd: rootDir,
        kind: 'allow',
        rule: 'Write',
        allowedRoot: rootDir,
        homeDir,
      }),
    ).toThrow(/Failed to read settings file/);

    // Direct non-regular file error on write (using CODEX file with FIFO or mocking lstatSync)
    fs.rmdirSync(localSettings);
    fs.writeFileSync(localSettings, '{}', 'utf8');
    const realLstat = fs.lstatSync.bind(fs);
    vi.spyOn(fs, 'lstatSync').mockImplementation((p, ...args) => {
      if (String(p) === localSettings) {
        return { isSymbolicLink: () => false, isFile: () => false } as fs.Stats;
      }
      return realLstat(p, ...args);
    });
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        scope: 'project',
        cwd: rootDir,
        kind: 'allow',
        rule: 'Write',
        allowedRoot: rootDir,
        homeDir,
      }),
    ).toThrow(/not a regular file/);
    vi.restoreAllMocks();

    // Symlink target escaping allowedRoot on write (mocking realpathSync check)
    fs.unlinkSync(localSettings);
    const outsideFile = path.join(outsideDir, 'escape.json');
    fs.writeFileSync(outsideFile, '{}', 'utf8');
    fs.symlinkSync(outsideFile, localSettings);
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        scope: 'project',
        cwd: rootDir,
        kind: 'allow',
        rule: 'Write',
        allowedRoot: rootDir,
        homeDir,
      }),
    ).toThrow(/escapes allowed root/);

    // Codex & Claude symlinked config dirs escaping allowedRoot
    const escapedCodexDir = path.join(outsideDir, 'codex-dir');
    fs.mkdirSync(escapedCodexDir, { recursive: true });
    const projWithSymCodex = makeTempDir('pd-sym-codex-');
    fs.symlinkSync(escapedCodexDir, path.join(projWithSymCodex, '.codex'));
    expect(() =>
      readCliPermissions({
        engine: 'codex',
        scope: 'project',
        cwd: projWithSymCodex,
        allowedRoot: projWithSymCodex,
        homeDir,
      }),
    ).toThrow(/escapes allowed root/);

    const escapedClaudeDir = path.join(outsideDir, 'claude-dir');
    fs.mkdirSync(escapedClaudeDir, { recursive: true });
    const projWithSymClaude = makeTempDir('pd-sym-claude-');
    fs.symlinkSync(escapedClaudeDir, path.join(projWithSymClaude, '.claude'));
    expect(() =>
      readCliPermissions({
        engine: 'claude',
        scope: 'project',
        cwd: projWithSymClaude,
        allowedRoot: projWithSymClaude,
        homeDir,
      }),
    ).toThrow(/escapes allowed root/);

    // Non-object existing permissions field is safely replaced
    fs.writeFileSync(localSettings.replace(localSettings, path.join(projWithSymClaude, 'ok.json')), '{}');
    fs.unlinkSync(localSettings);
    fs.writeFileSync(localSettings, JSON.stringify({ permissions: 'bad' }), 'utf8');
    expect(
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        scope: 'project',
        cwd: rootDir,
        kind: 'allow',
        rule: 'Read',
        allowedRoot: rootDir,
        homeDir,
      }).allow,
    ).toEqual(['Read']);

    // Symlink target escaping allowedRoot inside writeTextFileAtomic (race after read)
    const realExists = fs.existsSync.bind(fs);
    const raceDir = makeTempDir('pd-race-');
    fs.mkdirSync(path.join(raceDir, '.claude'), { recursive: true });
    const raceFile = path.join(raceDir, '.claude', 'settings.local.json');
    fs.writeFileSync(raceFile, '{}', 'utf8');
    const origLstat2 = fs.lstatSync.bind(fs);
    const origRealpath2 = fs.realpathSync.bind(fs);
    const origMkdir2 = fs.mkdirSync.bind(fs);
    let inWrite = false;
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => realExists(p));
    vi.spyOn(fs, 'mkdirSync').mockImplementation((p, ...args) => {
      if (String(p) === path.dirname(raceFile)) inWrite = true;
      return origMkdir2(p, ...args);
    });
    vi.spyOn(fs, 'lstatSync').mockImplementation((p, ...args) => {
      if (String(p) === raceFile && inWrite) {
        return { isSymbolicLink: () => true, isFile: () => false } as fs.Stats;
      }
      return origLstat2(p, ...args);
    });
    vi.spyOn(fs, 'realpathSync').mockImplementation((p, ...args) => {
      if (String(p) === raceFile && inWrite) return outsideFile;
      return origRealpath2(p, ...args);
    });
    // Race symlink target escape inside writeTextFileAtomic
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => realExists(p));
    vi.spyOn(fs, 'mkdirSync').mockImplementation((p, ...args) => {
      if (String(p) === path.dirname(raceFile)) inWrite = true;
      return origMkdir2(p, ...args);
    });
    vi.spyOn(fs, 'lstatSync').mockImplementation((p, ...args) => {
      if (String(p) === raceFile && inWrite) {
        return { isSymbolicLink: () => true, isFile: () => false } as fs.Stats;
      }
      return origLstat2(p, ...args);
    });
    vi.spyOn(fs, 'realpathSync').mockImplementation((p, ...args) => {
      if (String(p) === raceFile && inWrite) return outsideFile;
      return origRealpath2(p, ...args);
    });
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        scope: 'project',
        cwd: raceDir,
        kind: 'allow',
        rule: 'Read',
        allowedRoot: raceDir,
        homeDir,
      }),
    ).toThrow(/symlink target escapes allowed root/);
    vi.restoreAllMocks();

    // Fresh codex global read when default.rules does not exist yet
    expect(
      readCliPermissions({ engine: 'codex', allowedRoot: rootDir, homeDir: makeTempDir('pd-no-codex-') })
        .exists,
    ).toBe(false);

    // Deterministic parentDir escape: symlink raceFile's parent on second read check
    const raceParentDir = makeTempDir('pd-race-parent-');
    fs.mkdirSync(path.join(raceParentDir, '.claude'), { recursive: true });
    const raceParentFile = path.join(raceParentDir, '.claude', 'settings.local.json');
    fs.writeFileSync(raceParentFile, '{}', 'utf8');
    let seenRead = false;
    const origReadFile = fs.readFileSync.bind(fs);
    const origRealpath3 = fs.realpathSync.bind(fs);
    const origLstat3 = fs.lstatSync.bind(fs);
    vi.spyOn(fs, 'readFileSync').mockImplementation((p, ...args) => {
      if (String(p) === raceParentFile) seenRead = true;
      return origReadFile(p, ...args);
    });
    vi.spyOn(fs, 'lstatSync').mockImplementation((p, ...args) => {
      if (seenRead && String(p) === path.dirname(raceParentFile)) {
        return { isSymbolicLink: () => true, isFile: () => false } as fs.Stats;
      }
      return origLstat3(p, ...args);
    });
    vi.spyOn(fs, 'realpathSync').mockImplementation((p, ...args) => {
      if (seenRead && String(p) === path.dirname(raceParentFile)) return outsideDir;
      return origRealpath3(p, ...args);
    });
    vi.spyOn(fs, 'readlinkSync').mockImplementationOnce(() => outsideDir);
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        scope: 'project',
        cwd: raceParentDir,
        kind: 'allow',
        rule: 'Read',
        allowedRoot: raceParentDir,
        homeDir,
      }),
    ).toThrow(/directory escapes allowed root/);
    vi.restoreAllMocks();

    // Default homeDir fallback (omitted homeDir)
    const defaultHomeDir = makeTempDir('pd-def-home-');
    vi.spyOn(os, 'homedir').mockReturnValue(defaultHomeDir);
    expect(readCliPermissions({ engine: 'claude', allowedRoot: rootDir }).exists).toBe(false);
    expect(
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        kind: 'allow',
        rule: 'Read',
        allowedRoot: rootDir,
      }).changed,
    ).toBe(true);
    vi.restoreAllMocks();

    // Codex rule with unclosed quote inside tokenizeCodexCommand & empty first write
    const codexFresh = makeTempDir('pd-codex-fresh-');
    expect(
      mutateCliPermissionRule({
        action: 'add',
        engine: 'codex',
        scope: 'project',
        cwd: codexFresh,
        kind: 'allow',
        rule: 'prefix_rule(pattern=["bad")',
        allowedRoot: codexFresh,
        homeDir,
      }).changed,
    ).toBe(true);
    expect(
      mutateCliPermissionRule({
        action: 'add',
        engine: 'codex',
        scope: 'project',
        cwd: codexFresh,
        kind: 'allow',
        rule: 'git status',
        allowedRoot: codexFresh,
        homeDir,
      }).changed,
    ).toBe(true);
  });
});

describe('store.ts coverage', () => {
  it('reconciles large/corrupt event tails, handles debounced flush failures, and enforces limits', async () => {
    const dataDir = makeTempDir('pd-store-');
    const store = new SessionStore(dataDir, { persistDebounceMs: 20 });

    const s1 = store.createSession({ engine: 'codex', cwd: dataDir }, dataDir);
    expect(store.updateSession('missing', { title: 'x' })).toBeUndefined();
    expect(store.deleteSession('missing')).toBe(false);
    expect(() => store.appendEvent('missing', { type: 'text_delta', turnId: 't', text: 'x' })).toThrow(
      /Session not found/,
    );

    // Update session with blank title/model/cwd keeps defaults cleanly
    const updated = store.updateSession(s1.id, { title: '   ', model: '  ', cwd: '   ' });
    expect(updated?.title).toBe(s1.title);
    expect(updated?.model).toBeUndefined();
    expect(updated?.cwd).toBe(s1.cwd);

    // Append events: user_message, turn_start, text_delta (debounced), then critical boundary while timer is active
    store.appendEvent(s1.id, { type: 'user_message', text: 'hello world' });
    store.appendEvent(s1.id, { type: 'turn_start', turnId: 't1', engine: 'codex', mode: 'accept-edits' });
    // Trigger debounced persist twice (second hits persistTimer !== null branch)
    store.appendEvent(s1.id, { type: 'text_delta', turnId: 't1', text: 'first delta' });
    store.appendEvent(s1.id, { type: 'text_delta', turnId: 't1', text: '   ' });
    // Critical boundary while persistTimer !== null clears pending timer inside persistSessions()
    store.appendEvent(s1.id, {
      type: 'system_note',
      level: 'info',
      text: 'attached',
      nativeSessionId: 'nat-1',
    });
    store.flush();
    // Calling flush when clean is a no-op
    store.flush();

    // Event with empty timestamp keeps session.updatedAt, and createSession with blank defaultCwd/model/nativeSessionId
    const sEmpty = store.createSession(
      { engine: 'codex', cwd: '', model: '  ', nativeSessionId: '  ' },
      dataDir,
    );
    fs.appendFileSync(
      path.join(dataDir, 'events', `${sEmpty.id}.jsonl`),
      JSON.stringify({
        seq: 1,
        sessionId: sEmpty.id,
        timestamp: '',
        payload: { type: 'text_delta', turnId: 't', text: 'no-ts' },
      }) + '\n',
      'utf8',
    );
    store.appendEvent(s1.id, {
      type: 'turn_end',
      turnId: 't1',
      status: 'completed',
      exitCode: 0,
      durationMs: 100,
      nativeSessionId: 'nat-2',
    });

    // Build a huge event file (> 64KB) with a corrupt line to test tail reconciliation offset > 0
    const s2 = store.createSession({ engine: 'claude', cwd: dataDir }, dataDir);
    store.updateSession(s2.id, { status: 'running' });
    const evPath = path.join(dataDir, 'events', `${s2.id}.jsonl`);
    const bigPad = 'x'.repeat(70_000);
    fs.writeFileSync(
      evPath,
      [
        JSON.stringify({
          seq: 1,
          sessionId: s2.id,
          timestamp: new Date().toISOString(),
          payload: { type: 'text_delta', turnId: 't1', text: bigPad },
        }),
        '',
        '{corrupt-tail',
        JSON.stringify({
          seq: 2,
          sessionId: s2.id,
          timestamp: new Date().toISOString(),
          payload: { type: 'user_message', text: 'tail recovered' },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    // Reload from disk: s2 recovers from 'running' -> 'idle' and reconciles tail
    const reloaded = new SessionStore(dataDir);
    expect(reloaded.getSession(s2.id)?.status).toBe('idle');
    expect(reloaded.getSession(s2.id)?.lastPreview).toBe('tail recovered');

    const sNoEvents = reloaded.createSession({ engine: 'shell', cwd: dataDir }, dataDir);
    expect(sNoEvents.id).toBeTruthy();
    // Empty event file
    const s3 = reloaded.createSession({ engine: 'shell', cwd: dataDir }, dataDir);
    fs.writeFileSync(path.join(dataDir, 'events', `${s3.id}.jsonl`), '', 'utf8');
    new SessionStore(dataDir);

    // Unreadable event file during reconcile
    vi.spyOn(fs, 'openSync').mockImplementationOnce(() => {
      throw new Error('EACCES');
    });
    new SessionStore(dataDir);
    vi.restoreAllMocks();

    // getEvents edge cases: limit <= 0, missing file, afterSeq > 0 with limit, afterSeq === 0 over limit
    expect(reloaded.getEvents(s1.id, 0, 0)).toEqual([]);
    expect(reloaded.getEvents('no-such', 0, 10)).toEqual([]);
    expect(reloaded.getEvents(s1.id, 1, 2)).toHaveLength(2);
    expect(reloaded.getEvents(s1.id, 0, 2)).toHaveLength(2);
    expect(reloaded.getEvents(s2.id, 0, 10)).toHaveLength(2); // skips corrupt line

    // Corrupt sessions.json clears map cleanly
    const corruptDir = makeTempDir('pd-store-corrupt-');
    fs.mkdirSync(path.join(corruptDir, 'events'), { recursive: true });
    fs.writeFileSync(path.join(corruptDir, 'sessions.json'), '{bad', 'utf8');
    expect(new SessionStore(corruptDir).listSessions()).toEqual([]);

    // Debounced flush after dataDir removed silently cancels, and unlinkSync error ignored
    const tempStoreDir = makeTempDir('pd-store-del-');
    const ds = new SessionStore(tempStoreDir, { persistDebounceMs: 10 });
    const sDel = ds.createSession({ engine: 'codex', cwd: tempStoreDir }, tempStoreDir);
    ds.appendEvent(sDel.id, { type: 'text_delta', turnId: 't1', text: 'pending' });
    fs.rmSync(tempStoreDir, { recursive: true, force: true });
    await new Promise((r) => setTimeout(r, 35));

    // Deferred persist write error is caught safely
    const errStoreDir = makeTempDir('pd-store-err-');
    const es = new SessionStore(errStoreDir, { persistDebounceMs: 10 });
    const sErr = es.createSession({ engine: 'codex', cwd: errStoreDir }, errStoreDir);
    es.appendEvent(sErr.id, { type: 'text_delta', turnId: 't1', text: 'pending' });
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw new Error('ENOSPC');
    });
    await new Promise((r) => setTimeout(r, 35));

    // deleteSession ignores unlinkSync error and works when no event file exists
    const sNoEv = es.createSession({ engine: 'shell', cwd: errStoreDir }, errStoreDir);
    expect(es.deleteSession(sNoEv.id)).toBe(true);
    vi.spyOn(fs, 'unlinkSync').mockImplementationOnce(() => {
      throw new Error('ENOENT');
    });
    expect(es.deleteSession(sErr.id)).toBe(true);

    // persistDebounceMs: 0 writes synchronously
    const syncStore = new SessionStore(errStoreDir, { persistDebounceMs: 0 });
    const sSync = syncStore.createSession({ engine: 'codex', cwd: '/' }, '/');
    expect(sSync.title).toContain('root');
    syncStore.appendEvent(sSync.id, { type: 'text_delta', turnId: 't1', text: 'sync' });
    expect(syncStore.getSession(sSync.id)?.lastPreview).toBe('sync');
  });
});

describe('files.ts coverage', () => {
  it('covers workspace validation, git status/diff edge cases, directory listing, preview, raw, and upload', async () => {
    const rootDir = makeTempDir('pd-files-root-');
    const outsideDir = makeTempDir('pd-files-out-');
    const nonGitDir = path.join(rootDir, 'nongit');
    fs.mkdirSync(nonGitDir, { recursive: true });

    // resolveWorkspaceCwd errors
    expect(() => resolveWorkspaceCwd(`${rootDir}\0bad`, rootDir)).toThrow(WorkspaceFileError);
    expect(() => resolveWorkspaceCwd(outsideDir, rootDir)).toThrow(/outside allowed root/);
    expect(() => resolveWorkspaceCwd(path.join(rootDir, 'missing'), rootDir)).toThrow(/not found/);
    const plainFile = path.join(rootDir, 'file.txt');
    fs.writeFileSync(plainFile, 'hello\n', 'utf8');
    expect(() => resolveWorkspaceCwd(plainFile, rootDir)).toThrow(/not a directory/);

    // Non-git repo
    expect(await getGitStatus(nonGitDir, rootDir)).toEqual({
      isGitRepo: false,
      cwd: nonGitDir,
      files: [],
    });
    expect(await getGitDiff(nonGitDir, rootDir)).toEqual({ cwd: nonGitDir, path: undefined, diff: '' });

    // Git repo with branch headers, renames, untracked binary/truncated/empty/dir, staged/unstaged
    const { execFileSync } = await import('node:child_process');
    const repo = path.join(rootDir, 'repo');
    const sub = path.join(repo, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });

    // Status with no commits yet
    const noCommits = await getGitStatus(repo, rootDir);
    expect(noCommits.branch).toBe('main');

    fs.writeFileSync(path.join(repo, 'a.txt'), 'line1\nline2\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

    // Rename + staged edit + untracked text (CRLF + truncated) + untracked binary + empty untracked
    execFileSync('git', ['mv', 'a.txt', 'b.txt'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'b.txt'), 'line1\nchanged\n', 'utf8');
    fs.writeFileSync(path.join(sub, 'new.txt'), 'hello\r\nworld\r\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'big-untracked.txt'), 'A'.repeat(70_000), 'utf8');
    fs.writeFileSync(path.join(repo, 'newbin.bin'), Buffer.from([0, 255, 1, 2]));
    fs.writeFileSync(path.join(repo, 'empty.txt'), '', 'utf8');

    const status = await getGitStatus(repo, rootDir);
    expect(status.isGitRepo).toBe(true);
    expect(status.files.some((f) => f.path === 'b.txt')).toBe(true);

    // Status from subdirectory (tests repoRoot !== resolvedCwd)
    const subStatus = await getGitStatus(sub, rootDir);
    expect(subStatus.isGitRepo).toBe(true);

    // Diff all files & specific untracked file & repo outside allowedRoot
    const diffAll = await getGitDiff(repo, rootDir);
    expect(diffAll.diff).toContain('diff --git');
    expect(diffAll.diff).toContain('Binary files /dev/null');
    expect(diffAll.diff).toContain('truncated at 64 KB');
    const diffOne = await getGitDiff(repo, rootDir, 'sub/new.txt');
    expect(diffOne.diff).toContain('+hello');
    const diffSubScoped = await getGitDiff(sub, sub);
    expect(diffSubScoped.diff).toContain('new.txt');

    // Detached HEAD status
    execFileSync('git', ['checkout', '--detach'], { cwd: repo, stdio: 'ignore' });
    const detached = await getGitStatus(repo, rootDir);
    expect(detached.branch).toBe('HEAD (detached)');

    // listDirectory: not found, not dir, symlink outside root, broken symlink, escaping cwd within allowedRoot
    await expect(listDirectory(rootDir, rootDir, 'missing-dir')).rejects.toThrow(/not found/);
    await expect(listDirectory(rootDir, rootDir, 'file.txt')).rejects.toThrow(/not a directory/);
    await expect(listDirectory(rootDir, rootDir, '../outside')).rejects.toThrow(/escapes/);
    await expect(listDirectory(nonGitDir, rootDir, '../repo')).rejects.toThrow(/escapes workspace directory/);
    const extTarget = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(extTarget, 'secret', 'utf8');
    fs.symlinkSync(extTarget, path.join(nonGitDir, 'escape-link'));
    fs.symlinkSync(path.join(nonGitDir, 'dangling-target'), path.join(nonGitDir, 'broken-link'));
    const listed = await listDirectory(nonGitDir, rootDir);
    expect(listed.entries.some((e) => e.name === 'escape-link')).toBe(false);
    expect(listed.entries.some((e) => e.name === 'broken-link')).toBe(true);

    // readFilePreview & resolveRawFile edge cases
    await expect(readFilePreview(rootDir, rootDir, '')).rejects.toThrow(/Missing rel/);
    await expect(readFilePreview(rootDir, rootDir, 'missing.txt')).rejects.toThrow(/not found/);
    await expect(readFilePreview(rootDir, rootDir, 'nongit')).rejects.toThrow(/not a regular file/);
    fs.writeFileSync(path.join(nonGitDir, 'empty.txt'), '', 'utf8');
    expect((await readFilePreview(nonGitDir, rootDir, 'empty.txt')).isBinary).toBe(false);
    fs.writeFileSync(path.join(nonGitDir, 'pic.png'), Buffer.from([1, 2, 3]));
    expect((await readFilePreview(nonGitDir, rootDir, 'pic.png')).isBinary).toBe(true);
    fs.writeFileSync(path.join(nonGitDir, 'nul.txt'), Buffer.from([65, 0, 66]));
    expect((await readFilePreview(nonGitDir, rootDir, 'nul.txt')).isBinary).toBe(true);

    await expect(resolveRawFile(rootDir, rootDir, '')).rejects.toThrow(/Missing rel/);
    await expect(resolveRawFile(rootDir, rootDir, 'missing.txt')).rejects.toThrow(/not found/);
    await expect(resolveRawFile(rootDir, rootDir, 'nongit')).rejects.toThrow(/not a regular file/);
    const rawOk = await resolveRawFile(rootDir, rootDir, 'file.txt');
    expect(rawOk.filename).toBe('file.txt');

    // saveUpload edge cases
    await expect(
      saveUpload(
        nonGitDir,
        rootDir,
        'huge.bin',
        'application/octet-stream',
        Buffer.alloc(20 * 1024 * 1024 + 1),
      ),
    ).rejects.toThrow(/exceeds maximum/);
    const dotUp = await saveUpload(nonGitDir, rootDir, '...', '', Buffer.from('ok'));
    expect(dotUp.name).toBe('upload.bin');
    expect(dotUp.mimeType).toBe('application/octet-stream');
    const blankUp = await saveUpload(nonGitDir, rootDir, '   ', 'text/plain', Buffer.from('ok'));
    expect(blankUp.name).toBe('upload.bin');
    const normUp = await saveUpload(nonGitDir, rootDir, 'my report.txt', 'text/plain', Buffer.from('hi'));
    expect(normUp.name).toBe('my_report.txt');

    // getGitDiff with '.' target path (rel === '' -> fallback '.')
    const dotDiff = await getGitDiff(repo, rootDir, '.');
    expect(dotDiff.cwd).toBe(repo);
    expect((await listDirectory(nonGitDir, rootDir, '.')).rel).toBe('');

    // saveUpload destPath escape guard (symlinked/escaped after mkdir)
    const escUpDir = makeTempDir('pd-esc-up-');
    const origWriteFile = fs.promises.writeFile.bind(fs.promises);
    const origJoin = path.join.bind(path);
    const spyJoin = vi.spyOn(path, 'join').mockImplementation((...parts) => {
      const res = origJoin(...parts);
      if (
        parts.length === 2 &&
        String(parts[0]).endsWith('.pocket-deck-uploads') &&
        String(parts[1]).endsWith('sneaky.txt')
      ) {
        return path.join(outsideDir, 'sneaky.txt');
      }
      return res;
    });
    await expect(
      saveUpload(escUpDir, escUpDir, 'sneaky.txt', 'text/plain', Buffer.from('x')),
    ).rejects.toThrow(/invalid upload target path/);
    spyJoin.mockRestore();
    void origWriteFile;

    // Symlink .pocket-deck-uploads rejected
    const symUpDir = makeTempDir('pd-sym-up-');
    fs.symlinkSync(outsideDir, path.join(symUpDir, '.pocket-deck-uploads'));
    await expect(saveUpload(symUpDir, symUpDir, 'a.txt', 'text/plain', Buffer.from('x'))).rejects.toThrow(
      /outside allowed root|symbolic link/,
    );
    const insideTarget = path.join(symUpDir, 'real-up');
    fs.mkdirSync(insideTarget);
    fs.unlinkSync(path.join(symUpDir, '.pocket-deck-uploads'));
    fs.symlinkSync(insideTarget, path.join(symUpDir, '.pocket-deck-uploads'));
    await expect(saveUpload(symUpDir, symUpDir, 'a.txt', 'text/plain', Buffer.from('x'))).rejects.toThrow(
      /cannot be a symbolic link/,
    );

    // Non-ENOENT lstat error on uploadsDir
    const errUpDir = makeTempDir('pd-err-up-');
    const origLstat = fs.promises.lstat.bind(fs.promises);
    vi.spyOn(fs.promises, 'lstat').mockImplementationOnce(async (p) => {
      if (String(p).endsWith('.pocket-deck-uploads')) {
        const err = new Error('EACCES') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      return origLstat(p);
    });
    await expect(saveUpload(errUpDir, errUpDir, 'a.txt', 'text/plain', Buffer.from('x'))).rejects.toThrow(
      /Unable to inspect upload directory/,
    );
  });

  it('covers mocked git edge branches in files.ts', async () => {
    const rootDir = makeTempDir('pd-files-mock-');
    fs.writeFileSync(path.join(rootDir, 'u1.txt'), 'a\n', 'utf8');
    const unlinked = path.join(rootDir, 'vanished.txt');
    const subDir = path.join(rootDir, 'dir');
    fs.mkdirSync(subDir);

    vi.resetModules();
    let untrackedList = Array.from({ length: 32 }, (_, i) =>
      i === 0 ? 'vanished.txt' : i === 1 ? 'dir' : i === 2 ? '../escape.txt' : `f${i}.txt`,
    );
    for (let i = 3; i < 9; i += 1) {
      fs.writeFileSync(path.join(rootDir, `f${i}.txt`), 'B'.repeat(65_000), 'utf8');
    }
    vi.doMock('node:child_process', () => ({
      execFile: (
        _cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (args.includes('--is-inside-work-tree')) return cb(null, { stdout: 'true\n', stderr: '' });
        if (args.includes('--show-toplevel')) return cb(new Error('fail'), { stdout: '', stderr: 'no root' });
        if (args.includes('--porcelain=v1')) {
          return cb(null, {
            stdout: [
              '## main...origin/main [ahead 2, behind 1]',
              'M  staged.txt',
              'R  new.txt',
              'old.txt',
              '?? untracked.txt',
              '?? ../../escape.txt',
              'bad',
              '   inside.txt',
              '  ',
            ].join('\0'),
            stderr: '',
          });
        }
        if (args.includes('--numstat')) {
          return cb(null, {
            stdout: [
              '1\t2\tstaged.txt',
              '3\t4\tstaged.txt',
              '-\t-\tbin.dat',
              'abc\t1\tbad.txt',
              'short\tline',
              '1\t0\t',
              '',
            ].join('\0'),
            stderr: '',
          });
        }
        if (args.includes('ls-files')) {
          return cb(null, { stdout: untrackedList.join('\0'), stderr: '' });
        }
        return cb(null, { stdout: '', stderr: '' });
      },
    }));

    const filesMod = await import('../files.js');
    const st = await filesMod.getGitStatus(rootDir, rootDir);
    expect(st.ahead).toBe(2);
    expect(st.behind).toBe(1);
    const diff = await filesMod.getGitDiff(rootDir, rootDir);
    expect(diff.diff).toContain('f3.txt');
    expect(unlinked).toBeTruthy();

    // Also test empty branch header, "No commits yet", and branch with ahead/no tracking
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        _cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (args.includes('--is-inside-work-tree')) return cb(null, { stdout: 'true\n', stderr: '' });
        if (args.includes('--show-toplevel')) return cb(null, { stdout: `${rootDir}\n`, stderr: '' });
        if (args.includes('--porcelain=v1')) {
          return cb(null, { stdout: '##  \0', stderr: '' });
        }
        if (args.includes('--numstat')) return cb(new Error('fail'), { stdout: '', stderr: '' });
        return cb(null, { stdout: '', stderr: '' });
      },
    }));
    const filesMod2 = await import('../files.js');
    expect((await filesMod2.getGitStatus(rootDir, rootDir)).branch).toBeUndefined();

    // Non-tracking branch with [ahead 3]
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        _cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (args.includes('--is-inside-work-tree')) return cb(null, { stdout: 'true\n', stderr: '' });
        if (args.includes('--show-toplevel')) return cb(null, { stdout: `${rootDir}\n`, stderr: '' });
        if (args.includes('--porcelain=v1'))
          return cb(null, { stdout: '## ...origin/main [ahead 3]\0', stderr: '' });
        return cb(null, { stdout: '', stderr: '' });
      },
    }));
    const filesMod3 = await import('../files.js');
    const st3 = await filesMod3.getGitStatus(rootDir, rootDir);
    expect(st3.branch).toBeUndefined();
    expect(st3.ahead).toBe(3);

    // Non-tracking branch with [ahead 3] and without bracket metadata
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        _cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (args.includes('--is-inside-work-tree')) return cb(null, { stdout: 'true\n', stderr: '' });
        if (args.includes('--show-toplevel')) return cb(null, { stdout: `${rootDir}\n`, stderr: '' });
        if (args.includes('--porcelain=v1')) return cb(null, { stdout: '## feat [ahead 3]\0', stderr: '' });
        return cb(null, { stdout: '', stderr: '' });
      },
    }));
    const filesMod3a = await import('../files.js');
    expect((await filesMod3a.getGitStatus(rootDir, rootDir)).branch).toBe('feat');

    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        _cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (args.includes('--is-inside-work-tree')) return cb(null, { stdout: 'true\n', stderr: '' });
        if (args.includes('--show-toplevel')) return cb(null, { stdout: `${rootDir}\n`, stderr: '' });
        if (args.includes('--porcelain=v1')) return cb(null, { stdout: '## main\0', stderr: '' });
        return cb(null, { stdout: '', stderr: '' });
      },
    }));
    const filesMod3b = await import('../files.js');
    expect((await filesMod3b.getGitStatus(rootDir, rootDir)).branch).toBe('main');

    // listDirectory readdir with subdir rel & unreadable entry (stat & lstat fail)
    fs.mkdirSync(path.join(rootDir, 'sub'), { recursive: true });
    vi.resetModules();
    const filesMod4 = await import('../files.js');
    expect((await filesMod4.listDirectory(rootDir, rootDir, 'sub')).rel).toBe('sub');
    const origStat = fs.promises.stat.bind(fs.promises);
    const origLstat = fs.promises.lstat.bind(fs.promises);
    vi.spyOn(fs.promises, 'stat').mockImplementation(async (p) => {
      if (String(p).endsWith('u1.txt')) throw new Error('ENOENT');
      return origStat(p);
    });
    vi.spyOn(fs.promises, 'lstat').mockImplementation(async (p) => {
      if (String(p).endsWith('u1.txt')) throw new Error('ENOENT');
      return origLstat(p);
    });
    const list4 = await filesMod4.listDirectory(rootDir, rootDir);
    expect(list4.entries.some((e) => e.name === 'u1.txt')).toBe(false);
    untrackedList = [];
  });
});

describe('terminal.ts coverage', () => {
  it('validates resolvePtyCommand errors and real python3 PtySession lifecycle', async () => {
    const rootDir = makeTempDir('pd-term-');
    const outsideDir = makeTempDir('pd-term-out-');

    await expect(
      resolvePtyCommand({ type: 'attach', cols: 80, rows: 24, cwd: outsideDir }, rootDir, rootDir),
    ).rejects.toThrow(/outside allowedRoot/);
    await expect(
      resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, cwd: path.join(rootDir, 'missing') },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/does not exist/);
    await expect(
      resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'herdr-agent', herdrTarget: '-bad' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/Invalid herdr agent target/);
    await expect(
      resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'tmux', tmuxSession: 'bad name!' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/Invalid tmux session name/);
    await expect(
      resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'ssh', sshHost: '' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/Invalid SSH host alias/);
    await expect(
      resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'bogus' as 'shell' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/Unsupported terminal backend/);

    const shellDefault = await resolvePtyCommand({ type: 'attach', cols: 80, rows: 24 }, rootDir, rootDir);
    expect(shellDefault.backend).toBe('shell');
    const shellCmd = await resolvePtyCommand(
      { type: 'attach', cols: 80, rows: 24, command: 'echo hi' },
      rootDir,
      rootDir,
    );
    expect(shellCmd.cmd.slice(-2)).toEqual(['-lc', 'echo hi']);

    // Real short-lived PTY session covering spawn, output, resize, writeInput, and exit
    const outputs: string[] = [];
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      void PtySession.spawn(
        { type: 'attach', backend: 'shell', command: 'read line; echo "ECHO:$line"', cols: 0, rows: 999 },
        rootDir,
        rootDir,
        {
          onOutput: (d) => outputs.push(d),
          onExit: (c) => resolve(c),
          onError: (m) => reject(new Error(m)),
        },
      ).then((pty) => {
        pty.resize(100, 30);
        pty.writeInput('');
        pty.writeInput('hello\n');
      });
    });
    expect(exitCode).toBe(0);
    expect(outputs.join('')).toContain('ECHO:hello');
  });

  it('covers mocked resolvePtyCommand backends, PtySession error/kill paths, and handoffToTmux', async () => {
    const rootDir = makeTempDir('pd-term-mock-');

    // Case 1: all binaries available
    vi.resetModules();
    let lastProc: FakeProc | null = null;
    class FakeProc extends EventEmitter {
      stdin = new PassThrough();
      stdout = new PassThrough();
      stderr = new PassThrough();
      kill = vi.fn(() => {
        return true;
      });
    }
    let failTmuxKill = false;
    let whichMissing = new Set<string>();
    vi.doMock('node:child_process', () => ({
      execFile: (
        cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (cmd === 'which') {
          const name = args[0]!;
          if (whichMissing.has(name)) return cb(new Error('not found'), { stdout: '', stderr: '' });
          return cb(null, { stdout: `/usr/bin/${name}\n`, stderr: '' });
        }
        if (args[0] === 'kill-session' && failTmuxKill) {
          return cb(new Error('no session'), { stdout: '', stderr: '' });
        }
        return cb(null, { stdout: '', stderr: '' });
      },
      spawn: () => {
        lastProc = new FakeProc();
        return lastProc;
      },
    }));

    const term = await import('../terminal.js');
    expect(
      (
        await term.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, herdrTarget: 'a1' },
          rootDir,
          rootDir,
        )
      ).backend,
    ).toBe('herdr-agent');
    expect(
      (
        await term.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, backend: 'herdr-shell', herdrTarget: 's1' },
          rootDir,
          rootDir,
        )
      ).backend,
    ).toBe('herdr-shell');
    expect(
      (
        await term.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, backend: 'herdr-session' },
          rootDir,
          rootDir,
        )
      ).backend,
    ).toBe('herdr-session');
    expect(
      (
        await term.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, tmuxSession: 'dev' },
          rootDir,
          rootDir,
        )
      ).backend,
    ).toBe('tmux');
    expect(
      (
        await term.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, sshHost: 'gpu.local' },
          rootDir,
          rootDir,
        )
      ).tmuxSession,
    ).toBe('ssh-gpu_local');

    // Missing binaries + empty SHELL + undefined TERM + empty which output + close catch paths
    const prevShell = process.env.SHELL;
    const prevTerm = process.env.TERM;
    delete process.env.SHELL;
    delete process.env.TERM;
    whichMissing = new Set(['herdr', 'tmux', 'python3']);
    await expect(
      term.resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'herdr-agent' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/Invalid herdr agent target/);
    await expect(
      term.resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'herdr-shell' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/Invalid herdr terminal target/);
    await expect(
      term.resolvePtyCommand({ type: 'attach', cols: 80, rows: 24, backend: 'ssh' }, rootDir, rootDir),
    ).rejects.toThrow(/Invalid SSH host alias/);
    await expect(
      term.resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'herdr-agent', herdrTarget: 'a1' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/herdr CLI is not available/);
    await expect(
      term.resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'herdr-shell', herdrTarget: 's1' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/herdr CLI is not available/);
    await expect(
      term.resolvePtyCommand(
        { type: 'attach', cols: 80, rows: 24, backend: 'herdr-session' },
        rootDir,
        rootDir,
      ),
    ).rejects.toThrow(/herdr CLI is not available/);
    expect(
      (
        await term.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, backend: 'tmux' },
          rootDir,
          rootDir,
        )
      ).backend,
    ).toBe('shell');
    expect(
      (
        await term.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, backend: 'ssh', sshHost: 'gpu' },
          rootDir,
          rootDir,
        )
      ).cmd,
    ).toEqual(['ssh', 'gpu']);

    // handoffToTmux error when tmux missing
    const baseSession: ChatSession = {
      id: 's_abc123',
      title: 'T',
      engine: 'codex',
      cwd: rootDir,
      mode: 'accept-edits',
      status: 'idle',
      createdAt: '',
      updatedAt: '',
      lastSeq: 0,
    };
    await expect(term.handoffToTmux(baseSession, 'codex')).rejects.toThrow(/tmux is not installed/);

    whichMissing = new Set();
    await expect(
      term.handoffToTmux({ ...baseSession, cwd: path.join(rootDir, 'nope') }, 'codex'),
    ).rejects.toThrow(/does not exist/);
    const handoffOk = await term.handoffToTmux(baseSession, 'codex');
    expect(handoffOk.tmuxSession).toBe('pd-abc123');
    failTmuxKill = true;
    const handoff = await term.handoffToTmux({ ...baseSession, id: 's_!@#' }, 'codex');
    expect(handoff.tmuxSession).toBe('pd-session');

    // PtySession error, stderr cap, malformed bridge line, tail flush, close idempotency, SIGKILL timer
    vi.useFakeTimers();
    const out: string[] = [];
    const errs: string[] = [];
    const exits: Array<number | null> = [];
    await term.PtySession.spawn({ type: 'attach', cols: 80, rows: 24, backend: 'shell' }, rootDir, rootDir, {
      onOutput: (d) => out.push(d),
      onError: (e) => errs.push(e),
      onExit: (c) => exits.push(c),
    });
    const proc = lastProc!;
    proc.stdout.write('\nnot-json\n');
    proc.stdout.write(`${JSON.stringify({ t: 'o', d: Buffer.from('hi').toString('base64') })}\n`);
    proc.stdout.write(JSON.stringify({ t: 'o', d: Buffer.from([0xe2, 0x82]).toString('base64') }) + '\n');
    proc.stderr.write('x'.repeat(5000));
    proc.emit('error', new Error('spawn failed'));
    proc.stdout.write(JSON.stringify({ t: 'x', c: 'bad' })); // no trailing newline -> flushed on close
    proc.emit('close', 1);
    expect(out.join('')).toContain('hi');
    expect(errs.some((e) => e.includes('spawn failed'))).toBe(true);
    expect(exits).toEqual([null]);

    // Second session: close() triggers SIGTERM then SIGKILL timer + exit event + error on close
    const errs2: string[] = [];
    const exits2: Array<number | null> = [];
    const pty2 = await term.PtySession.spawn(
      { type: 'attach', cols: 80, rows: 24, backend: 'shell' },
      rootDir,
      rootDir,
      {
        onOutput: () => {},
        onError: (e) => errs2.push(e),
        onExit: (c) => exits2.push(c),
      },
    );
    const proc2 = lastProc!;
    pty2.close();
    pty2.close(); // idempotent
    pty2.writeInput('ignored');
    pty2.resize(80, 24);
    vi.advanceTimersByTime(1600);
    expect(proc2.kill).toHaveBeenCalledWith('SIGTERM');
    expect(proc2.kill).toHaveBeenCalledWith('SIGKILL');
    proc2.stderr.write('fatal stderr');
    proc2.emit('exit', 2);
    proc2.emit('close', 2);
    expect(errs2).toContain('fatal stderr');
    expect(exits2).toEqual([2]);

    // Third session: partial UTF-8 bridge stdout tail + partial UTF-8 PTY base64 tail + close() throwing
    const out3: string[] = [];
    await term.PtySession.spawn({ type: 'attach', cols: 80, rows: 24, backend: 'shell' }, rootDir, rootDir, {
      onOutput: (d) => out3.push(d),
      onError: () => {},
      onExit: () => {},
    });
    const proc3 = lastProc!;
    proc3.stdout.write(JSON.stringify({ t: 'o', d: Buffer.from([0xe2, 0x82]).toString('base64') }) + '\n');
    proc3.stdout.write(Buffer.from([0xe2, 0x82])); // incomplete UTF-8 byte sequence in bridgeStdoutDecoder
    proc3.emit('close', 0);
    expect(out3.join('')).toContain('\ufffd');

    const prevTerm2 = process.env.TERM;
    process.env.TERM = 'xterm-256color';
    whichMissing = new Set(['python3']);
    const pty4 = await term.PtySession.spawn(
      { type: 'attach', cols: 80, rows: 24, backend: 'shell' },
      rootDir,
      rootDir,
      {
        onOutput: () => {},
        onError: () => {},
        onExit: () => {},
      },
    );
    const proc4 = lastProc!;
    await term.handoffToTmux(baseSession, 'codex');
    if (prevTerm2 === undefined) delete process.env.TERM;
    else process.env.TERM = prevTerm2;
    proc4.stdin.end = () => {
      throw new Error('stdin end fail');
    };
    proc4.kill = vi.fn(() => {
      throw new Error('kill fail');
    });
    pty4.close();
    vi.advanceTimersByTime(1600);
    expect(proc4.kill).toHaveBeenCalledTimes(2);

    if (prevShell === undefined) delete process.env.SHELL;
    else process.env.SHELL = prevShell;
    if (prevTerm === undefined) delete process.env.TERM;
    else process.env.TERM = prevTerm;

    // Empty which stdout branch
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        _cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => cb(null, { stdout: '   \n', stderr: '' }),
      spawn: () => new FakeProc(),
    }));
    const termEmpty = await import('../terminal.js');
    expect(
      (
        await termEmpty.resolvePtyCommand(
          { type: 'attach', cols: 80, rows: 24, backend: 'tmux' },
          rootDir,
          rootDir,
        )
      ).backend,
    ).toBe('shell');
  });
});

describe('cli.ts coverage', () => {
  it('tests all commands, flags, doctor, pairing banner, start/shutdown, and error branches', async () => {
    const cfgDir = makeTempDir('pd-cli-cfg-');
    const dataDir = makeTempDir('pd-cli-data-');
    const prevCfg = process.env.POCKET_DECK_CONFIG_DIR;
    const prevData = process.env.POCKET_DECK_DATA_DIR;
    process.env.POCKET_DECK_CONFIG_DIR = cfgDir;
    process.env.POCKET_DECK_DATA_DIR = dataDir;

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });

    const closeMock = vi.fn(async () => {});
    const startMock = vi.fn(async () => ({ port: 8787, host: '127.0.0.1' }));
    let pairingAlias: string | undefined = 'my-box';
    let pairingTsIp: string | undefined = '100.64.0.1';
    let pairingTsDns: string | undefined = 'my-box.ts.net';
    let webDistVal: string | undefined = '/tmp/dist';
    let checkCmdFail = false;
    let mockInfo = {
      platform: 'linux',
      arch: 'x64',
      engines: [
        { id: 'claude', available: true, version: '2.1.346 (Claude Code)', path: '/usr/bin/claude' },
        { id: 'codex', available: true, version: 'codex-cli 0.179.0', path: undefined },
        { id: 'agy', available: false, version: undefined, path: undefined },
      ],
      herdr: { available: true, running: true, agents: [{}], workspaces: [{}] },
      tailscale: {
        available: true,
        online: true,
        selfIp: '100.64.0.1',
        dnsName: 'my-box.ts.net',
        peers: [{}],
      },
      sshHosts: [{ alias: 'gpu' }],
      system: { tmuxSessions: [{ name: 'main' }] },
    };

    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (checkCmdFail) return cb(new Error('missing'), { stdout: '', stderr: '' });
        if (bin === 'git') return cb(null, { stdout: '', stderr: 'git version 2.40\n' });
        return cb(null, { stdout: `${bin} 1.0\n`, stderr: '' });
      },
    }));
    vi.doMock('qrcode', () => ({
      default: { toString: vi.fn(async () => '[QR]') },
    }));
    vi.doMock('../server.js', () => ({
      buildPairingInfo: vi.fn(async () => ({
        alias: pairingAlias,
        hostname: 'host-a',
        localUrl: 'http://127.0.0.1:8787',
        tailscaleIpUrl: pairingTsIp ? `http://${pairingTsIp}:8787` : undefined,
        tailscaleDnsUrl: pairingTsDns ? `http://${pairingTsDns}:8787` : undefined,
        pairingUri: 'pocketdeck://pair',
      })),
      createPocketDeckServer: vi.fn(() => ({ start: startMock, close: closeMock })),
    }));
    vi.doMock('../server/static.js', () => ({
      resolveWebDistDir: vi.fn(() => webDistVal),
    }));
    vi.doMock('../system.js', () => ({
      getServerInfo: vi.fn(async () => mockInfo),
    }));

    const cli = await import('../cli.js');
    try {
      // isCliEntrypoint
      expect(cli.isCliEntrypoint(undefined, import.meta.url)).toBe(false);
      expect(cli.isCliEntrypoint(new URL(import.meta.url).pathname, import.meta.url)).toBe(true);
      expect(cli.isCliEntrypoint(path.join(cfgDir, 'missing.js'), import.meta.url)).toBe(false);

      // version & help
      await cli.runCli(['--version']);
      await cli.runCli(['-v']);
      await cli.runCli(['version']);
      await cli.runCli(['--help']);
      await cli.runCli(['-h']);
      await cli.runCli(['help']);

      // arg validation errors
      await expect(cli.runCli(['--port'])).rejects.toThrow(/Missing value/);
      await expect(cli.runCli(['--port', '99999'])).rejects.toThrow(/Invalid port/);
      await expect(cli.runCli(['--unknown'])).rejects.toThrow(/Unknown option/);
      await expect(cli.runCli(['bogus'])).rejects.toThrow(/Unknown command/);

      // token with all flags
      await cli.runCli([
        'token',
        '-p',
        '8080',
        '-H',
        '127.0.0.1',
        '-n',
        'box',
        '-C',
        dataDir,
        '--allowed-root',
        dataDir,
        '--token',
        'tok-custom-123',
      ]);
      expect(logs).toContain('tok-custom-123');

      // set-password errors & positional & --stdin
      await expect(cli.runCli(['set-password'])).rejects.toThrow(/Provide a password/);
      await expect(cli.runCli(['set-password', 'short'])).rejects.toThrow(/at least 8/);
      await cli.runCli(['set-password', 'strong-pass-123']);

      const fakeStdin = Readable.from([Buffer.from('stdin-pass-123'), '456']);
      Object.defineProperty(process, 'stdin', { value: fakeStdin, configurable: true });
      await cli.runCli(['set-password', '--stdin']);

      // set-name errors & success (positional and -n)
      await expect(cli.runCli(['set-name'])).rejects.toThrow(/Provide an alias/);
      await expect(cli.runCli(['set-name', 'a'.repeat(49)])).rejects.toThrow(/Provide an alias/);
      await cli.runCli(['set-name', 'dev-box']);
      await cli.runCli(['set-name', '-n', 'dev-box-2']);

      // qr with and without alias/tailscale
      await cli.runCli(['qr']);
      pairingAlias = undefined;
      pairingTsIp = undefined;
      pairingTsDns = undefined;
      await cli.runCli(['qr']);

      // doctor: everything OK with notify channels
      const cfgPath = path.join(cfgDir, 'config.json');
      const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      saved.notify = {
        ntfyUrl: 'https://ntfy.example.com',
        ntfyTopic: 't',
        serverChanKey: 'k',
        webhookUrl: 'https://hook.example.com',
      };
      fs.writeFileSync(cfgPath, JSON.stringify(saved), 'utf8');
      await cli.runCli(['doctor']);
      expect(logs.some((l) => l.includes('2.1.346 (Claude Code) (/usr/bin/claude)'))).toBe(true);
      expect(logs.some((l) => l.includes('codex-cli 0.179.0'))).toBe(true);
      expect(logs.some((l) => l.includes('ntfy, serverchan, webhook'))).toBe(true);

      // doctor: installed-not-running / offline branches
      saved.notify = { ntfyUrl: '', ntfyTopic: '', serverChanKey: '', webhookUrl: '' };
      fs.writeFileSync(cfgPath, JSON.stringify(saved), 'utf8');
      webDistVal = undefined;
      checkCmdFail = true;
      mockInfo = {
        ...mockInfo,
        herdr: { available: true, running: false, agents: [], workspaces: [] },
        tailscale: { available: true, online: false, selfIp: '', dnsName: '', peers: [] },
        sshHosts: [],
      };
      await cli.runCli(['doctor']);

      // doctor: not installed branches
      mockInfo = {
        ...mockInfo,
        herdr: { available: false, running: false, agents: [], workspaces: [] },
        tailscale: { available: false, online: false, selfIp: '', dnsName: '', peers: [] },
      };
      await cli.runCli(['doctor']);

      // doctor: tailscale online with empty selfIp/dnsName
      mockInfo = {
        ...mockInfo,
        tailscale: { available: true, online: true, selfIp: '', dnsName: '', peers: [] },
      };
      await cli.runCli(['doctor']);

      // start + SIGINT/SIGTERM + duplicate signal
      const handlers = new Map<string, () => void>();
      const onSpy = vi.spyOn(process, 'on').mockImplementation((sig, fn) => {
        handlers.set(String(sig), fn as () => void);
        return process;
      });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      await cli.runCli([]);
      expect(startMock).toHaveBeenCalledTimes(1);
      handlers.get('SIGINT')?.();
      handlers.get('SIGTERM')?.(); // ignored due to shuttingDown flag
      await new Promise((r) => setTimeout(r, 15));
      expect(closeMock).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(0);
      onSpy.mockRestore();
      exitSpy.mockRestore();
    } finally {
      if (prevCfg === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
      else process.env.POCKET_DECK_CONFIG_DIR = prevCfg;
      if (prevData === undefined) delete process.env.POCKET_DECK_DATA_DIR;
      else process.env.POCKET_DECK_DATA_DIR = prevData;
    }
  });
});
