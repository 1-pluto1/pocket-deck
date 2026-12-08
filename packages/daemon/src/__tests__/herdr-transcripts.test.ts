import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HerdrStatus } from '@pocket-deck/shared';
import {
  discoverNativeSessions,
  normalizeHerdrKey,
  parseHerdrSnapshotPayload,
  peekNativeTranscriptSummary,
  readNativeTranscriptEvents,
  startHerdrWatcher,
  type HerdrTransitionInfo,
} from '../adapters/index.js';
import { isPathWithinRoot, loadConfig } from '../config.js';
import { parseSshConfig } from '../system.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-ht-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.POCKET_DECK_CONFIG_DIR;
  delete process.env.POCKET_DECK_DATA_DIR;
  delete process.env.POCKET_DECK_ALLOWED_ROOT;
});

describe('Herdr snapshot, keys, and watcher', () => {
  it('parses herdr snapshot payload and maps workspace labels and nativeSessionId', () => {
    const parsed = parseHerdrSnapshotPayload({
      id: 'cli:api:snapshot',
      result: {
        snapshot: {
          version: '0.9.5',
          workspaces: [
            {
              workspace_id: 'w1',
              label: 'pocket-deck',
              number: 1,
              pane_count: 2,
              tab_count: 1,
              focused: true,
              agent_status: 'working',
            },
          ],
          agents: [
            {
              agent: 'agy',
              agent_session: {
                agent: 'agy',
                kind: 'id',
                source: 'herdr:antigravity_cli',
                value: '11111111-2222-4333-8444-555555555555',
              },
              agent_status: 'blocked',
              cwd: '/workspace/code',
              foreground_cwd: '/workspace/code/pocket-deck',
              focused: true,
              pane_id: 'w1:p1',
              tab_id: 'w1:t1',
              terminal_id: 'term_1',
              terminal_title_stripped: 'agy: pocket-deck',
              workspace_id: 'w1',
              state_change_seq: 99,
            },
          ],
          panes: [
            {
              agent: 'agy',
              agent_session: { value: '11111111-2222-4333-8444-555555555555' },
              agent_status: 'blocked',
              cwd: '/workspace/code/pocket-deck',
              focused: true,
              pane_id: 'w1:p1',
              tab_id: 'w1:t1',
              terminal_title_stripped: 'agy: pocket-deck',
              workspace_id: 'w1',
            },
          ],
        },
      },
    });

    expect(parsed.version).toBe('0.9.5');
    expect(parsed.agents).toHaveLength(1);
    expect(parsed.agents[0]).toMatchObject({
      paneId: 'w1:p1',
      workspaceId: 'w1',
      workspaceLabel: 'pocket-deck',
      agent: 'agy',
      agentStatus: 'blocked',
      cwd: '/workspace/code/pocket-deck',
      nativeSessionId: '11111111-2222-4333-8444-555555555555',
      sessionSource: 'herdr:antigravity_cli',
      stateChangeSeq: 99,
    });
    expect(parsed.panes[0]?.workspaceLabel).toBe('pocket-deck');
    expect(parsed.panes[0]?.nativeSessionId).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('normalizes canonical logical key names for send-keys', () => {
    expect(normalizeHerdrKey('Escape')).toBe('esc');
    expect(normalizeHerdrKey('Return')).toBe('enter');
    expect(normalizeHerdrKey('Ctrl+C')).toBe('ctrl+c');
    expect(normalizeHerdrKey('Shift+Tab')).toBe('shift+tab');
    expect(normalizeHerdrKey(' ')).toBe('space');
    expect(normalizeHerdrKey('ArrowUp')).toBe('up');
    expect(normalizeHerdrKey('y')).toBe('y');
    expect(normalizeHerdrKey('1')).toBe('1');
    expect(normalizeHerdrKey('Backspace')).toBe('backspace');
  });

  it('fires startHerdrWatcher on working->done/idle/blocked and any->blocked transitions', async () => {
    const states: Array<'working' | 'idle' | 'blocked' | 'done'> = ['working', 'done', 'idle', 'blocked'];
    let idx = 0;

    const makeStatus = (st: 'working' | 'idle' | 'blocked' | 'done'): HerdrStatus => ({
      available: true,
      running: true,
      sessions: [],
      workspaces: [],
      panes: [],
      agents: [
        {
          paneId: 'w1:p1',
          workspaceId: 'w1',
          tabId: 'w1:t1',
          agent: 'claude',
          agentStatus: st,
          cwd: '/tmp',
          focused: true,
        },
      ],
    });

    const transitions: HerdrTransitionInfo[] = [];
    const stop = startHerdrWatcher(
      (info) => transitions.push(info),
      25,
      async () => {
        const s = states[Math.min(idx, states.length - 1)]!;
        idx += 1;
        return makeStatus(s);
      },
    );

    await new Promise((r) => setTimeout(r, 150));
    stop();

    expect(transitions.map((t) => `${t.prevStatus}->${t.nextStatus}`)).toEqual([
      'working->done',
      'idle->blocked',
    ]);
  });
});

describe('Native transcript discovery and reading', () => {
  it('discovers agy, claude (excluding subagents), and codex transcripts sorted by mtime desc and converts events', async () => {
    const root = makeTempDir();
    const geminiDir = path.join(root, '.gemini');
    const claudeDir = path.join(root, '.claude');
    const codexDir = path.join(root, '.codex');

    // 1. agy transcript
    const agyFile = path.join(
      geminiDir,
      'antigravity-cli',
      'brain',
      'agy-conv-1',
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    fs.mkdirSync(path.dirname(agyFile), { recursive: true });
    fs.writeFileSync(
      agyFile,
      [
        JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'sys', created_at: '2026-12-04T01:00:00Z' }),
        JSON.stringify({
          type: 'USER_INPUT',
          content:
            '<USER_REQUEST>\nFix PocketDeck auth\n</USER_REQUEST>\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>',
          created_at: '2026-12-04T01:00:01Z',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          thinking: 'Check config',
          content: 'Inspecting files.',
          tool_calls: [{ name: 'read_file', args: { Path: 'config.ts' } }],
          created_at: '2026-12-04T01:00:02Z',
        }),
        JSON.stringify({
          type: 'GENERIC',
          content: 'export const X = 1;',
          created_at: '2026-12-04T01:00:03Z',
        }),
      ].join('\n'),
    );

    // 2. claude transcript + subagent (subagent must be skipped)
    const claudeFile = path.join(claudeDir, 'projects', '-workspace-app', 'claude-sess-2.jsonl');
    const claudeSub = path.join(claudeDir, 'projects', '-workspace-app', 'subagents', 'sub-999.jsonl');
    fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
    fs.mkdirSync(path.dirname(claudeSub), { recursive: true });
    fs.writeFileSync(
      claudeFile,
      [
        JSON.stringify({
          type: 'user',
          sessionId: 'claude-sess-2',
          cwd: '/workspace/app',
          message: { role: 'user', content: 'Add SSH config parser' },
          timestamp: '2026-12-04T02:00:00Z',
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'claude-sess-2',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'Reading ssh config' },
              { type: 'tool_use', id: 'tu_ssh', name: 'Read', input: { file_path: '~/.ssh/config' } },
            ],
          },
          timestamp: '2026-12-04T02:00:01Z',
        }),
        JSON.stringify({
          type: 'user',
          sessionId: 'claude-sess-2',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tu_ssh', content: 'Host gpu' }],
          },
          timestamp: '2026-12-04T02:00:02Z',
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'claude-sess-2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Parsed SSH hosts.' }] },
          timestamp: '2026-12-04T02:00:03Z',
        }),
      ].join('\n'),
    );
    fs.writeFileSync(
      claudeSub,
      JSON.stringify({
        type: 'user',
        sessionId: 'sub-999',
        message: { role: 'user', content: 'Should be skipped' },
      }),
    );

    // 3. codex transcript (with both response_item and event_msg to verify dedup)
    const codexFile = path.join(codexDir, 'sessions', '2026', '12', '04', 'rollout-123-codex-sess-3.jsonl');
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(
      codexFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: 'codex-sess-3', cwd: '/workspace/ml' },
          timestamp: '2026-12-04T03:00:00Z',
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<environment_context>ignore</environment_context>' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Train eval script' }],
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'user_message', message: 'Train eval script' },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'function_call',
            call_id: 'call_1',
            name: 'shell',
            arguments: '{"cmd":"python eval.py"}',
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'call_1', output: 'acc=0.98' },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Eval accuracy 0.98.' }],
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'agent_message', message: 'Eval accuracy 0.98.' },
        }),
      ].join('\n'),
    );

    // Set deterministic mtimes: codex newest, claude middle, agy oldest
    const now = Date.now() / 1000;
    fs.utimesSync(agyFile, now - 300, now - 300);
    fs.utimesSync(claudeFile, now - 200, now - 200);
    fs.utimesSync(codexFile, now - 100, now - 100);

    const roots = { geminiDir, claudeDirs: [claudeDir], codexDirs: [codexDir] };
    const sessions = await discoverNativeSessions(10, roots);

    expect(sessions.map((s) => `${s.engine}:${s.nativeSessionId}`)).toEqual([
      'codex:codex-sess-3',
      'claude:claude-sess-2',
      'agy:agy-conv-1',
    ]);
    expect(sessions[0]).toMatchObject({ title: 'Train eval script', cwd: '/workspace/ml', messageCount: 2 });
    expect(sessions[1]).toMatchObject({
      title: 'Add SSH config parser',
      cwd: '/workspace/app',
      messageCount: 3,
    });
    expect(sessions[2]).toMatchObject({ title: 'Fix PocketDeck auth', messageCount: 2 });

    // Read agy events
    const agyEvents = await readNativeTranscriptEvents('agy', 'agy-conv-1', 0, roots);
    expect(agyEvents.map((e) => e.payload.type)).toEqual([
      'user_message',
      'thinking_delta',
      'text_delta',
      'tool_start',
      'tool_result',
    ]);
    expect(agyEvents[0]?.payload).toEqual({ type: 'user_message', text: 'Fix PocketDeck auth' });

    // Read claude events with afterSeq
    const claudeEvents = await readNativeTranscriptEvents('claude', 'claude-sess-2', 2, roots);
    expect(claudeEvents.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(claudeEvents[1]?.payload).toMatchObject({
      type: 'tool_result',
      toolName: 'Read',
      output: 'Host gpu',
    });

    // Read codex events (no duplicate user_message or assistant text)
    const codexEvents = await readNativeTranscriptEvents('codex', 'codex-sess-3', 0, roots);
    expect(codexEvents.map((e) => e.payload.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'text_delta',
    ]);
    expect(codexEvents[0]?.payload).toEqual({ type: 'user_message', text: 'Train eval script' });
    expect(codexEvents[3]?.payload).toMatchObject({ type: 'text_delta', text: 'Eval accuracy 0.98.' });

    // Fast tail-peek summary for all 3 engines (used by Herdr live cards)
    const agyPeek = peekNativeTranscriptSummary('agy', 'agy-conv-1', roots);
    expect(agyPeek.lastPreview).toContain('Inspecting files.');
    expect(agyPeek.activeTool).toBe('read_file');
    expect(agyPeek.lastActivityAt).toBeTruthy();

    const claudePeek = peekNativeTranscriptSummary('claude', 'claude-sess-2', roots);
    expect(claudePeek.lastPreview).toBe('Parsed SSH hosts.');
    expect(claudePeek.activeTool).toBeUndefined();

    const codexPeek = peekNativeTranscriptSummary('codex', 'codex-sess-3', roots);
    expect(codexPeek.lastPreview).toBe('Eval accuracy 0.98.');
    expect(codexPeek.activeTool).toBeUndefined();
  });
});

describe('SSH config parser, config allowedRoot, and isPathWithinRoot', () => {
  it('parses SSH hosts, multi-aliases, proxyJump, and skips wildcards/Match', () => {
    const dir = makeTempDir();
    const sshCfg = path.join(dir, 'config');
    fs.writeFileSync(
      sshCfg,
      `
# Global wildcard ignored
Host *
    ServerAliveInterval 30
    User ignored_global

Host A40 gpu # comment
    HostName 10.0.1.20
    Port 2220
    User dev
    ProxyJump jump_server2

Host jump_server2
    HostName=127.0.0.1
    Port=2201
    User="relay"
    ProxyJump jump_server1

Host *.internal !bastion
    HostName 10.0.0.1

Match host foo
    User match_user
`,
    );

    const parsed = parseSshConfig(sshCfg);
    expect(parsed).toEqual([
      { alias: 'A40', hostname: '10.0.1.20', port: 2220, user: 'dev', proxyJump: 'jump_server2' },
      { alias: 'gpu', hostname: '10.0.1.20', port: 2220, user: 'dev', proxyJump: 'jump_server2' },
      { alias: 'jump_server2', hostname: '127.0.0.1', port: 2201, user: 'relay', proxyJump: 'jump_server1' },
    ]);

    expect(parseSshConfig(path.join(dir, 'missing'))).toEqual([]);
  });

  it('guards paths strictly with isPathWithinRoot including symlink escapes', () => {
    const root = makeTempDir();
    const workspace = path.join(root, 'workspace');
    const sibling = path.join(root, 'workspace2');
    const outside = path.join(root, 'secret');
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'key.txt'), 'secret');

    const escapeLink = path.join(workspace, 'escape-link');
    fs.symlinkSync(outside, escapeLink);

    expect(isPathWithinRoot(workspace, workspace)).toBe(true);
    expect(isPathWithinRoot(path.join(workspace, 'sub', 'new.txt'), workspace)).toBe(true);
    expect(isPathWithinRoot(path.join(workspace, '..file'), workspace)).toBe(true);

    expect(isPathWithinRoot(path.join(workspace, '..', 'secret'), workspace)).toBe(false);
    expect(isPathWithinRoot(sibling, workspace)).toBe(false);
    expect(isPathWithinRoot(path.join(escapeLink, 'key.txt'), workspace)).toBe(false);
    expect(isPathWithinRoot('bad\0path', workspace)).toBe(false);
  });

  it('loads allowedRoot and clean notify defaults into DaemonConfig while ignoring legacy keys', () => {
    const dir = makeTempDir();
    const cfgDir = path.join(dir, 'cfg');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({
        notify: {
          ntfyTopic: 'my-topic',
          legacyRemovedField: 'ignored',
        },
      }),
      'utf8',
    );
    process.env.POCKET_DECK_CONFIG_DIR = cfgDir;
    process.env.POCKET_DECK_DATA_DIR = path.join(dir, 'data');
    process.env.POCKET_DECK_ALLOWED_ROOT = path.join(dir, 'allowed');

    const cfg = loadConfig({ defaultCwd: path.join(dir, 'allowed', 'sub') });
    expect(cfg.allowedRoot).toBe(path.resolve(dir, 'allowed'));
    expect(cfg.notify.ntfyTopic).toBe('my-topic');
    expect(cfg.notify.ntfyUrl).toBe('https://ntfy.sh');
    expect(cfg.notify.notifyOnBlocked).toBe(true);
    expect(cfg.notify.actionBaseUrl).toBe('');
    expect(Object.keys(cfg.notify)).not.toContain('legacyRemovedField');
  });
});
