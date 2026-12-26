import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { QuickChatStreamEvent } from '@pocket-deck/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type DaemonConfig, DEFAULT_NOTIFY, DEFAULT_SNIPPETS, DEFAULT_USAGE } from '../config.js';
import {
  buildQuickChatPrompt,
  buildQuickChatSpawnSpec,
  QUICK_CHAT_SYSTEM_PROMPT,
} from '../server/routes/quick-chat.js';
import { createPocketDeckServer, type PocketDeckServerHandle } from '../server.js';

function parseSseEvents(raw: string): QuickChatStreamEvent[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5).trim()) as QuickChatStreamEvent);
}

describe('quick-chat pure helpers', () => {
  it('formats single-turn and multi-turn prompts cleanly', () => {
    expect(buildQuickChatPrompt([{ role: 'user', text: '  你好世界  ' }])).toBe('你好世界');

    expect(
      buildQuickChatPrompt([
        { role: 'user', text: 'First question' },
        { role: 'assistant', text: 'First answer' },
        { role: 'user', text: '   ' },
        { role: 'user', text: 'Follow up' },
      ]),
    ).toBe('User: First question\n\nAssistant: First answer\n\nUser: Follow up');
  });

  it('builds safe zero-persistence read-only spawn specs per engine', () => {
    const claudeSpec = buildQuickChatSpawnSpec('claude', 'sonnet', 'hello');
    expect(claudeSpec.cmd).toBe('claude');
    expect(claudeSpec.args).toContain('--print');
    expect(claudeSpec.args).toContain('--output-format');
    expect(claudeSpec.args).toContain('stream-json');
    expect(claudeSpec.args).toContain('--verbose');
    expect(claudeSpec.args).toContain('--include-partial-messages');
    expect(claudeSpec.args).toContain('--no-session-persistence');
    expect(
      claudeSpec.args.slice(claudeSpec.args.indexOf('--tools'), claudeSpec.args.indexOf('--tools') + 2),
    ).toEqual(['--tools', '']);
    expect(claudeSpec.args).toContain('--system-prompt');
    expect(claudeSpec.args).toContain(QUICK_CHAT_SYSTEM_PROMPT);
    expect(
      claudeSpec.args.slice(claudeSpec.args.indexOf('--model'), claudeSpec.args.indexOf('--model') + 2),
    ).toEqual(['--model', 'sonnet']);
    expect(claudeSpec.args.at(-1)).toBe('hello');
    expect(claudeSpec.args).not.toContain('--');

    const agySpec = buildQuickChatSpawnSpec('agy', 'gemini-helium-medium', 'hello');
    expect(agySpec.cmd).toBe('agy');
    expect(agySpec.args.slice(0, 2)).toEqual(['--output-format', 'stream-json']);
    expect(agySpec.args.slice(agySpec.args.indexOf('--mode'), agySpec.args.indexOf('--mode') + 2)).toEqual([
      '--mode',
      'plan',
    ]);
    expect(agySpec.args).not.toContain('--system-prompt');
    expect(agySpec.args.slice(agySpec.args.indexOf('--model'), agySpec.args.indexOf('--model') + 2)).toEqual([
      '--model',
      'gemini-helium-medium',
    ]);
    expect(agySpec.args.at(-1)).toBe(`--print=${QUICK_CHAT_SYSTEM_PROMPT}\n\nhello`);

    const codexSpec = buildQuickChatSpawnSpec('codex', 'gpt-5', 'hello');
    expect(codexSpec.cmd).toBe('codex');
    expect(codexSpec.args[0]).toBe('exec');
    expect(codexSpec.args).toContain('--json');
    expect(codexSpec.args).toContain('--skip-git-repo-check');
    expect(codexSpec.args).toContain('--ephemeral');
    expect(
      codexSpec.args.slice(codexSpec.args.indexOf('--sandbox'), codexSpec.args.indexOf('--sandbox') + 2),
    ).toEqual(['--sandbox', 'read-only']);
    expect(codexSpec.args.slice(codexSpec.args.indexOf('-m'), codexSpec.args.indexOf('-m') + 2)).toEqual([
      '-m',
      'gpt-5',
    ]);
    expect(codexSpec.args.at(-1)).toBe(`${QUICK_CHAT_SYSTEM_PROMPT}\n\nhello`);
  });

  it('inserts "--" before prompts that start with "-"', () => {
    const claudeSpec = buildQuickChatSpawnSpec('claude', undefined, '--not-a-flag');
    expect(claudeSpec.args.slice(-2)).toEqual(['--', '--not-a-flag']);

    const agySpec = buildQuickChatSpawnSpec('agy', undefined, '-prompt');
    expect(agySpec.args.at(-1)).toBe(`--print=${QUICK_CHAT_SYSTEM_PROMPT}\n\n-prompt`);

    const codexSpec = buildQuickChatSpawnSpec('codex', undefined, '-prompt');
    expect(codexSpec.args.slice(-2)).toEqual(['--', `${QUICK_CHAT_SYSTEM_PROMPT}\n\n-prompt`]);
  });
});

describe('POST /api/quick-chat/stream HTTP route', () => {
  const authToken = 'qc-test-token-1234567890';
  const origPath = process.env.PATH ?? '';
  let tmpRoot = '';
  let binDir = '';
  let baseUrl = '';
  let handle: PocketDeckServerHandle;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketdeck-qc-test-'));
    binDir = path.join(tmpRoot, 'bin');
    const dataDir = path.join(tmpRoot, 'data');
    const allowedRoot = path.join(tmpRoot, 'workspace');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(allowedRoot, { recursive: true });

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
  });

  afterEach(() => {
    process.env.PATH = origPath;
  });

  afterAll(async () => {
    process.env.PATH = origPath;
    if (handle) {
      await handle.close();
    }
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  async function postQuickChat(body: unknown, auth?: string): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth !== '') {
      headers.Authorization = auth ?? `Bearer ${authToken}`;
    }
    return fetch(`${baseUrl}/api/quick-chat/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  }

  it('rejects unauthenticated requests with 401', async () => {
    const noAuth = await postQuickChat({ engine: 'claude', messages: [{ role: 'user', text: 'hi' }] }, '');
    expect(noAuth.status).toBe(401);

    const badAuth = await postQuickChat(
      { engine: 'claude', messages: [{ role: 'user', text: 'hi' }] },
      'Bearer wrong-token',
    );
    expect(badAuth.status).toBe(401);
  });

  it('rejects invalid engine, messages, and model values with 400', async () => {
    const invalidCases = [
      { engine: 'shell', messages: [{ role: 'user', text: 'hi' }] },
      { engine: 'claude', messages: [] },
      { engine: 'claude', messages: [{ role: 'user', text: '   ' }] },
      { engine: 'claude', messages: [{ role: 'system', text: 'hi' }] },
      { engine: 'claude', model: '-dangerous', messages: [{ role: 'user', text: 'hi' }] },
      { engine: 'claude', model: 'bad;model', messages: [{ role: 'user', text: 'hi' }] },
      { engine: 'claude', model: '   ', messages: [{ role: 'user', text: 'hi' }] },
      { engine: 'claude', model: 'a'.repeat(129), messages: [{ role: 'user', text: 'hi' }] },
      { engine: 'claude', messages: [{ role: 'user', text: 'x'.repeat(64_001) }] },
    ];

    for (const payload of invalidCases) {
      const res = await postQuickChat(payload);
      expect(res.status).toBe(400);
    }
  });

  it('streams only text deltas without duplicating final assistant text or leaking thinking/tools', async () => {
    const shimPath = path.join(binDir, 'claude');
    fs.writeFileSync(
      shimPath,
      [
        '#!/usr/bin/env node',
        'const lines = [',
        '  { type: "stream_event", event: { type: "message_start", message: { model: "sonnet" } } },',
        '  { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "secret thought" } } },',
        '  { type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "Bash", input: { cmd: "ls" } } } },',
        '  { type: "stream_event", event: { type: "content_block_stop", index: 1 } },',
        '  { type: "stream_event", event: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "你好" } } },',
        '  { type: "stream_event", event: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "！" } } },',
        '  { type: "assistant", message: { content: [{ type: "text", text: "你好！" }] } },',
        '  { type: "result", result: "你好！" },',
        '];',
        'for (const item of lines) process.stdout.write(JSON.stringify(item) + "\\n");',
      ].join('\n'),
      'utf8',
    );
    fs.chmodSync(shimPath, 0o755);
    process.env.PATH = `${binDir}${path.delimiter}${origPath}`;

    const res = await postQuickChat({
      engine: 'claude',
      model: 'sonnet',
      messages: [{ role: 'user', text: 'hi' }],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');

    const events = parseSseEvents(await res.text());
    expect(events).toEqual([
      { type: 'delta', text: '你好' },
      { type: 'delta', text: '！' },
      { type: 'done' },
    ]);
  });

  it('emits an error event when the CLI exits non-zero without text deltas', async () => {
    const shimPath = path.join(binDir, 'agy');
    fs.writeFileSync(
      shimPath,
      ['#!/usr/bin/env node', 'process.stderr.write("model unavailable\\n");', 'process.exit(2);'].join('\n'),
      'utf8',
    );
    fs.chmodSync(shimPath, 0o755);
    process.env.PATH = `${binDir}${path.delimiter}${origPath}`;

    const res = await postQuickChat({
      engine: 'agy',
      messages: [{ role: 'user', text: 'hi' }],
    });
    expect(res.status).toBe(200);
    const events = parseSseEvents(await res.text());
    expect(events).toEqual([{ type: 'error', message: 'model unavailable' }]);
  });
});
