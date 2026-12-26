import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HerdrAgentInfo, HerdrPaneInfo, HerdrStatus, HerdrWorkspaceInfo } from '@pocket-deck/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectActiveAgySubagents,
  detectActiveClaudeSubagents,
  detectActiveCodexSubagents,
  discoverNativeSessions,
  enrichHerdrSnapshotAgents,
  type HerdrTransitionInfo,
  normalizeHerdrKey,
  parseHerdrSnapshotPayload,
  peekNativeTranscriptSummary,
  readNativeTranscriptEvents,
  resolveCanonicalAgySession,
  resolveCanonicalClaudeSession,
  resolveCanonicalCodexSession,
  resolveZcodeNativeSessionId,
  startHerdrWatcher,
} from '../adapters/index.js';
import { openSqliteReadOnly } from '../adapters/sqlite-ro.js';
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

  it('resolves AGY subagent sessions back to canonical parent, filters them from discovery, and upgrades active-subagent status to working', async () => {
    const root = makeTempDir();
    const geminiDir = path.join(root, '.gemini');
    const roots = { geminiDir, claudeDirs: [], codexDirs: [] };
    const brainRoot = path.join(geminiDir, 'antigravity-cli', 'brain');
    const writeAgyTranscript = (id: string, records: unknown[], mtimeSec: number) => {
      const fp = path.join(brainRoot, id, '.system_generated', 'logs', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, records.map((r) => JSON.stringify(r)).join('\n'));
      fs.utimesSync(fp, mtimeSec, mtimeSec);
      return fp;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const parentId = '5e7a5627-20e9-446b-93bf-249ba3a6633d';
    const childRunningId = 'e24ead1f-5cb5-4a84-9028-1d84d2bdaa74';
    const grandchildId = '7b3e4c90-1111-4222-8333-444444444444';
    const childDoneId = '2ebeace5-ab32-4849-9d1c-d6dd209af136';

    writeAgyTranscript(
      parentId,
      [
        { type: 'SYSTEM_MESSAGE', source: 'SYSTEM_SDK', content: 'SessionStart hook' },
        {
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\nBuild global gpu-pool tool\n</USER_REQUEST>',
          created_at: '2026-12-08T20:10:00Z',
        },
        {
          type: 'PLANNER_RESPONSE',
          content: 'Dispatching two parallel subagents.',
          tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Core Builder"' } }],
          created_at: '2026-12-08T20:10:05Z',
        },
        {
          type: 'GENERIC',
          content: `Created the following subagent:\n{\n  "conversationId": "${childRunningId}"\n}`,
          created_at: '2026-12-08T20:10:06Z',
        },
        {
          type: 'GENERIC',
          content: `Created the following subagent:\n{\n  "conversationId": "${childDoneId}"\n}`,
          created_at: '2026-12-08T20:10:07Z',
        },
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: `[Message] timestamp=2026-12-08T20:15:00Z sender=${childDoneId} priority=MESSAGE_PRIORITY_HIGH content=Finished docs.`,
          created_at: '2026-12-08T20:15:00Z',
        },
        {
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'Waiting on Core Builder subagent.',
          created_at: '2026-12-08T20:15:05Z',
        },
      ],
      nowSec - 60,
    );

    // Running child subagent (currently executing a tool, no USER_INPUT)
    writeAgyTranscript(
      childRunningId,
      [
        { type: 'SYSTEM_MESSAGE', source: 'SYSTEM_SDK', content: 'SessionStart hook' },
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: `[Message] timestamp=2026-12-08T20:10:06Z sender=${parentId} priority=MESSAGE_PRIORITY_HIGH content=Build CLI`,
        },
        {
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [{ name: 'mcp_agy-fast_fast_run_checks', args: {} }],
        },
      ],
      nowSec - 5,
    );

    // Grandchild nested 2 hops deep -> still resolves all the way to parentId
    writeAgyTranscript(
      grandchildId,
      [
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: `[Message] timestamp=2026-12-08T20:11:00Z sender=${childRunningId} content=Nested helper`,
        },
        { type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Nested reply.' },
      ],
      nowSec - 10,
    );

    // Completed child subagent (final PLANNER_RESPONSE without tool_calls)
    writeAgyTranscript(
      childDoneId,
      [
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: `[Message] timestamp=2026-12-08T20:10:07Z sender=${parentId} content=Write docs`,
        },
        { type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Reported back to parent.' },
      ],
      nowSec - 30,
    );

    // 1. Canonical parent resolution (1-hop, 2-hop, and parent untouched)
    expect(resolveCanonicalAgySession(childRunningId, roots)).toEqual({
      sessionId: parentId,
      wasSubagent: true,
      subagentIds: [childRunningId],
    });
    expect(resolveCanonicalAgySession(grandchildId, roots)).toEqual({
      sessionId: parentId,
      wasSubagent: true,
      subagentIds: [grandchildId, childRunningId],
    });
    expect(resolveCanonicalAgySession(parentId, roots)).toEqual({
      sessionId: parentId,
      wasSubagent: false,
      subagentIds: [],
    });

    // 2. Cycle guard (A <-> B subagent cycle terminates cleanly without hanging)
    const cycA = 'aaaa1111-1111-4111-8111-111111111111';
    const cycB = 'bbbb2222-2222-4222-8222-222222222222';
    writeAgyTranscript(
      cycA,
      [{ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: `[Message] sender=${cycB} content=hi` }],
      nowSec - 5,
    );
    writeAgyTranscript(
      cycB,
      [{ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: `[Message] sender=${cycA} content=hi` }],
      nowSec - 5,
    );
    expect(resolveCanonicalAgySession(cycA, roots).sessionId).toBe(cycB);

    // 3. Discovery skips internal subagent transcripts and keeps only the real parent conversation
    const discovered = await discoverNativeSessions(10, roots);
    expect(discovered.map((s) => s.nativeSessionId)).toEqual([parentId]);
    expect(discovered[0]?.title).toBe('Build global gpu-pool tool');

    // 4. Active subagent detection sees 1 active child (childRunningId), ignoring finished childDoneId
    const activeInfo = detectActiveAgySubagents(parentId, { roots, nowMs: nowSec * 1000 });
    expect(activeInfo.activeCount).toBe(1);
    expect(activeInfo.activeTool).toBe('run_checks');

    // 5. Stale/abandoned subagent (>10m old) does NOT get stuck in working
    const staleInfo = detectActiveAgySubagents(parentId, {
      roots,
      nowMs: (nowSec + 15 * 60) * 1000,
    });
    expect(staleInfo.activeCount).toBe(0);

    // 6. Herdr enrichment fixes hijacked nativeSessionId -> parentId and upgrades done -> working
    const agents: HerdrAgentInfo[] = [
      {
        paneId: 'wT:p1',
        workspaceId: 'wT',
        tabId: 'wT:t1',
        agent: 'agy',
        agentStatus: 'done',
        cwd: '/workspace/vla',
        focused: false,
        nativeSessionId: childRunningId,
      },
      {
        paneId: 'wT:p2',
        workspaceId: 'wT',
        tabId: 'wT:t2',
        agent: 'agy',
        agentStatus: 'blocked',
        cwd: '/workspace/vla',
        focused: false,
        nativeSessionId: childRunningId,
      },
    ];
    const panes: HerdrPaneInfo[] = [
      {
        paneId: 'wT:p1',
        workspaceId: 'wT',
        tabId: 'wT:t1',
        cwd: '/workspace/vla',
        focused: false,
        agent: 'agy',
        agentStatus: 'done',
        nativeSessionId: childRunningId,
      },
    ];
    const workspaces: HerdrWorkspaceInfo[] = [
      {
        workspaceId: 'wT',
        label: 'realtime-vla-ood',
        number: 1,
        paneCount: 2,
        tabCount: 2,
        focused: false,
        agentStatus: 'done',
      },
    ];

    enrichHerdrSnapshotAgents(agents, panes, workspaces, { roots, nowMs: nowSec * 1000 });
    expect(agents[0]?.nativeSessionId).toBe(parentId);
    expect(agents[0]?.agentStatus).toBe('working');
    expect(agents[0]?.activeTool).toBe('子代理 · run_checks');
    expect(agents[0]?.lastPreview).toContain('Waiting on Core Builder');
    expect(panes[0]?.nativeSessionId).toBe(parentId);
    expect(panes[0]?.agentStatus).toBe('working');
    expect(workspaces[0]?.agentStatus).toBe('working');
    // Blocked agent keeps blocked status (never downgraded) while still resolving canonical parent ID
    expect(agents[1]?.nativeSessionId).toBe(parentId);
    expect(agents[1]?.agentStatus).toBe('blocked');

    // 7. Once childRunningId finishes its final reply, status stays done while canonical parentId still resolves
    writeAgyTranscript(
      childRunningId,
      [
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: `[Message] timestamp=2026-12-08T20:10:06Z sender=${parentId} content=Build CLI`,
        },
        { type: 'PLANNER_RESPONSE', status: 'DONE', content: 'All done!' },
      ],
      nowSec - 2,
    );
    const afterDoneAgents: HerdrAgentInfo[] = [
      {
        paneId: 'wT:p1',
        workspaceId: 'wT',
        tabId: 'wT:t1',
        agent: 'agy',
        agentStatus: 'done',
        cwd: '/workspace/vla',
        focused: false,
        nativeSessionId: childRunningId,
      },
    ];
    enrichHerdrSnapshotAgents(afterDoneAgents, [], [], { roots, nowMs: nowSec * 1000 });
    expect(afterDoneAgents[0]?.nativeSessionId).toBe(parentId);
    expect(afterDoneAgents[0]?.agentStatus).toBe('done');
    expect(afterDoneAgents[0]?.activeTool).toBeUndefined();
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

describe('Pi/OMP/OpenCode/ZCode transcripts & Claude/Codex subagents', () => {
  it('discovers and reads pi and omp JSONL transcripts including confined file paths', async () => {
    const root = makeTempDir('pd-pi-omp-');
    const piAgentDir = path.join(root, '.pi', 'agent');
    const ompAgentDir = path.join(root, '.omp', 'agent');
    const piSessionFile = path.join(
      piAgentDir,
      'sessions',
      '--workspace-demo--',
      '2026-12-15T07-00-00-000Z_pi-uuid-1111.jsonl',
    );
    const ompSessionFile = path.join(
      ompAgentDir,
      'sessions',
      '--workspace-demo--',
      '2026-12-15T07-05-00-000Z_omp-uuid-2222.jsonl',
    );
    fs.mkdirSync(path.dirname(piSessionFile), { recursive: true });
    fs.mkdirSync(path.dirname(ompSessionFile), { recursive: true });

    fs.writeFileSync(
      piSessionFile,
      [
        JSON.stringify({ type: 'session', version: 3, id: 'pi-uuid-1111', cwd: '/workspace/demo' }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-15T07:00:01Z',
          message: { role: 'user', content: 'Check package scripts' },
        }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-15T07:00:02Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'Inspecting package.json' },
              { type: 'toolCall', id: 'call_pi_1', name: 'read', arguments: { path: 'package.json' } },
            ],
          },
        }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-15T07:00:03Z',
          message: {
            role: 'toolResult',
            toolCallId: 'call_pi_1',
            toolName: 'read',
            content: [{ type: 'text', text: '{"name":"demo"}' }],
            isError: false,
          },
        }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-15T07:00:04Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done reading package.json.' }] },
        }),
      ].join('\n'),
      'utf8',
    );

    fs.writeFileSync(
      ompSessionFile,
      [
        JSON.stringify({ type: 'title', title: 'OMP Refactor Task' }),
        JSON.stringify({ type: 'session', version: 3, id: 'omp-uuid-2222', cwd: '/workspace/demo' }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-15T07:05:01Z',
          message: { role: 'user', content: 'Run tests' },
        }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-15T07:05:02Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'toolCall', id: 'call_omp_1', name: 'bash', arguments: { command: 'pnpm test' } },
            ],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const roots = {
      geminiDir: path.join(root, '.gemini'),
      claudeDirs: [],
      codexDirs: [],
      piDirs: [piAgentDir],
      ompDirs: [ompAgentDir],
      opencodeDbPaths: [],
      zcodeDbPaths: [],
    };

    const sessions = await discoverNativeSessions(20, roots);
    expect(sessions.find((s) => s.engine === 'pi')).toMatchObject({
      nativeSessionId: 'pi-uuid-1111',
      title: 'Check package scripts',
    });
    expect(sessions.find((s) => s.engine === 'omp')).toMatchObject({
      nativeSessionId: 'omp-uuid-2222',
      title: 'OMP Refactor Task',
    });

    // Supports both UUID and confined session file path (as reported by herdr-agent-state.ts)
    const piEvents = await readNativeTranscriptEvents('pi', piSessionFile, 0, roots);
    expect(piEvents.map((e) => e.payload.type)).toEqual([
      'user_message',
      'thinking_delta',
      'tool_start',
      'tool_result',
      'text_delta',
    ]);
    // Outside sessions dir must be rejected
    expect(await readNativeTranscriptEvents('pi', '/etc/passwd.jsonl', 0, roots)).toEqual([]);

    const ompPeek = peekNativeTranscriptSummary('omp', 'omp-uuid-2222', roots);
    expect(ompPeek.activeTool).toBe('bash');
  });

  it('discovers and reads opencode v2 and zcode SQLite transcripts via node:sqlite', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const root = makeTempDir('pd-sql-');
    const zcodeDb = path.join(root, 'zcode.sqlite');
    const opencodeDb = path.join(root, 'opencode.db');

    const zdb = new DatabaseSync(zcodeDb);
    zdb.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_deleted INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
      CREATE TABLE session_runtime_presence (session_id TEXT, owner_id TEXT, process_id INTEGER);
    `);
    zdb
      .prepare('INSERT INTO session VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, NULL)')
      .run('sess_z1', '/ws/z', '/ws/z', 'ZCode Fix', 1797310000000, 1797310005000);
    zdb.prepare('INSERT INTO session_runtime_presence VALUES (?, ?, ?)').run('sess_z1', '4242:owner', 4242);
    zdb
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
      .run('m1', 'sess_z1', 1797310001000, JSON.stringify({ role: 'user' }), 0);
    zdb
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('p1', 'm1', 'sess_z1', 1797310001000, JSON.stringify({ type: 'text', text: 'Fix bug' }), 0);
    zdb
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
      .run('m2', 'sess_z1', 1797310002000, JSON.stringify({ role: 'assistant' }), 1);
    zdb.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run(
      'p2',
      'm2',
      'sess_z1',
      1797310002000,
      JSON.stringify({
        type: 'tool',
        callID: 'zc_1',
        tool: 'Bash',
        state: { status: 'completed', input: { command: 'ls' }, output: 'ok' },
      }),
      0,
    );
    zdb
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('p3', 'm2', 'sess_z1', 1797310003000, JSON.stringify({ type: 'text', text: 'All good' }), 1);
    zdb.close();

    const odb = new DatabaseSync(opencodeDb);
    odb.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, data TEXT);
    `);
    odb
      .prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, ?, ?, ?, NULL)')
      .run('oc_s1', '/ws/oc', '/ws/oc', 'OpenCode Audit', 1797310010000, 1797310015000);
    odb
      .prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
      .run('om1', 'oc_s1', 'user', 0, 1797310011000, JSON.stringify({ role: 'user' }));
    odb
      .prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        'om1',
        'oc_s1',
        0,
        'text',
        null,
        1797310011000,
        JSON.stringify({ type: 'text', text: 'Audit repo' }),
      );
    odb
      .prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
      .run('om2', 'oc_s1', 'assistant', 1, 1797310012000, JSON.stringify({ role: 'assistant' }));
    odb
      .prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        'om2',
        'oc_s1',
        0,
        'text',
        null,
        1797310012000,
        JSON.stringify({ type: 'text', text: 'Audited.' }),
      );
    odb.close();

    expect(openSqliteReadOnly(path.join(root, 'missing.sqlite'))).toBeNull();

    const roots = {
      geminiDir: path.join(root, '.gemini'),
      claudeDirs: [],
      codexDirs: [],
      piDirs: [],
      ompDirs: [],
      opencodeDbPaths: [opencodeDb],
      zcodeDbPaths: [zcodeDb],
    };

    const sessions = await discoverNativeSessions(20, roots);
    expect(sessions.find((s) => s.engine === 'zcode')?.title).toBe('ZCode Fix');
    expect(sessions.find((s) => s.engine === 'opencode')?.title).toBe('OpenCode Audit');

    const zEvents = await readNativeTranscriptEvents('zcode', 'sess_z1', 0, roots);
    expect(zEvents.map((e) => e.payload.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'text_delta',
    ]);
    const ocEvents = await readNativeTranscriptEvents('opencode', 'oc_s1', 0, roots);
    expect(ocEvents.map((e) => e.payload.type)).toEqual(['user_message', 'text_delta']);
    expect(peekNativeTranscriptSummary('zcode', 'sess_z1', roots).lastPreview).toContain('All good');
    expect(resolveZcodeNativeSessionId({ pids: [9999, 4242], cwd: '/other' }, roots)).toBe('sess_z1');
    expect(resolveZcodeNativeSessionId({ pids: [], cwd: '/ws/z' }, roots)).toBe('sess_z1');
  });

  it('detects active Claude Code and Codex subagents and upgrades parent snapshot state', () => {
    const root = makeTempDir('pd-sub-');
    const claudeDir = path.join(root, '.claude');
    const codexDir = path.join(root, '.codex');
    const nowSec = 1765224600;

    // 1. Claude parent + active subagent
    const claudeParentId = 'claude-parent-1';
    const claudeParentFile = path.join(claudeDir, 'projects', '-ws-a', `${claudeParentId}.jsonl`);
    const claudeSubFile = path.join(
      claudeDir,
      'projects',
      '-ws-a',
      claudeParentId,
      'subagents',
      'agent-sub1.jsonl',
    );
    fs.mkdirSync(path.dirname(claudeSubFile), { recursive: true });
    fs.writeFileSync(
      claudeParentFile,
      JSON.stringify({ type: 'user', sessionId: claudeParentId, message: { role: 'user', content: 'hi' } }) +
        '\n',
      'utf8',
    );
    fs.writeFileSync(
      claudeSubFile,
      JSON.stringify({
        type: 'assistant',
        sessionId: claudeParentId,
        message: {
          role: 'assistant',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', name: 'Bash' }],
        },
      }) + '\n',
      'utf8',
    );
    fs.utimesSync(claudeSubFile, nowSec - 3, nowSec - 3);

    // 2. Codex parent + active subagent thread
    const codexParentId = 'codex-parent-1111';
    const codexSubFile = path.join(codexDir, 'sessions', '2026', '12', '15', 'rollout-sub.jsonl');
    fs.mkdirSync(path.dirname(codexSubFile), { recursive: true });
    fs.writeFileSync(
      codexSubFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: {
            id: 'codex-child-2222',
            source: { subagent: { thread_spawn: { parent_thread_id: codexParentId } } },
          },
        }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command' } }),
      ].join('\n'),
      'utf8',
    );
    fs.utimesSync(codexSubFile, nowSec - 2, nowSec - 2);

    const roots = {
      geminiDir: path.join(root, '.gemini'),
      claudeDirs: [claudeDir],
      codexDirs: [codexDir],
    };

    expect(detectActiveClaudeSubagents(claudeParentId, { roots, nowMs: nowSec * 1000 })).toMatchObject({
      activeCount: 1,
      activeTool: 'Bash',
    });
    expect(detectActiveCodexSubagents(codexParentId, { roots, nowMs: nowSec * 1000 })).toMatchObject({
      activeCount: 1,
      activeTool: 'exec_command',
    });

    const agents: HerdrAgentInfo[] = [
      {
        paneId: 'w1:p1',
        workspaceId: 'w1',
        tabId: 'w1:t1',
        agent: 'claude',
        agentStatus: 'idle',
        cwd: '/ws/a',
        focused: true,
        nativeSessionId: claudeParentId,
      },
      {
        paneId: 'w2:p1',
        workspaceId: 'w2',
        tabId: 'w2:t1',
        agent: 'codex',
        agentStatus: 'done',
        cwd: '/ws/b',
        focused: false,
        nativeSessionId: codexParentId,
      },
    ];
    enrichHerdrSnapshotAgents(agents, [], [], { roots, nowMs: nowSec * 1000 });
    expect(agents[0]?.agentStatus).toBe('working');
    expect(agents[0]?.activeTool).toBe('子代理 · Bash');
    expect(agents[1]?.agentStatus).toBe('working');
    expect(agents[1]?.activeTool).toBe('子代理 · exec_command');
  });

  it('supports Claude Code 2.1.x ai-title, system records, meta.json finished guard, and canonical subagent resolution', async () => {
    const root = makeTempDir('pd-claude21-');
    const claudeDir = path.join(root, '.claude');
    const projDir = path.join(claudeDir, 'projects', '-ws-claude');
    const parentId = 'claude-21-parent';
    const subActiveId = 'agent-active01';
    const subFinishedId = 'agent-finished02';
    const bigSessionId = 'claude-21-big';
    const parentFile = path.join(projDir, `${parentId}.jsonl`);
    const bigFile = path.join(projDir, `${bigSessionId}.jsonl`);
    const subActiveFile = path.join(projDir, parentId, 'subagents', `${subActiveId}.jsonl`);
    const subFinishedFile = path.join(projDir, parentId, 'subagents', `${subFinishedId}.jsonl`);
    const subFinishedMeta = path.join(projDir, parentId, 'subagents', `${subFinishedId}.meta.json`);
    const flatSubFile = path.join(projDir, 'subagents', 'agent-flat03.jsonl');

    fs.mkdirSync(path.dirname(subActiveFile), { recursive: true });
    fs.mkdirSync(path.dirname(flatSubFile), { recursive: true });

    const nowSec = Math.floor(Date.now() / 1000);
    fs.writeFileSync(
      parentFile,
      [
        JSON.stringify({ type: 'mode', mode: 'auto', sessionId: parentId }),
        JSON.stringify({ type: 'permission-mode', permissionMode: 'default', sessionId: parentId }),
        JSON.stringify({ type: 'attachment', attachment: { type: 'snapshot' }, sessionId: parentId }),
        JSON.stringify({ type: 'tools-used', tools: ['Read'], sessionId: parentId }),
        JSON.stringify({ type: 'cost-state', totalCostUSD: 0.12, sessionId: parentId }),
        JSON.stringify({
          type: 'user',
          sessionId: parentId,
          cwd: '/workspace/claude',
          message: { role: 'user', content: 'Long raw first prompt text' },
          timestamp: '2026-12-20T01:00:00Z',
        }),
        JSON.stringify({ type: 'ai-title', aiTitle: 'Auto Claude Title', sessionId: parentId }),
        JSON.stringify({
          type: 'assistant',
          sessionId: parentId,
          message: {
            id: 'msg_1',
            model: 'claude-test',
            content: [
              { type: 'thinking', thinking: 'Checking MCP tool' },
              { type: 'tool_use', id: 'tu_mcp', name: 'mcp__kb-ro__bm_search', input: { q: 'hi' } },
            ],
            usage: {
              input_tokens: 100,
              cache_read_input_tokens: 20,
              cache_creation_input_tokens: 10,
              output_tokens: 40,
            },
          },
          timestamp: '2026-12-20T01:00:01Z',
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: parentId,
          message: {
            id: 'msg_1',
            model: 'claude-test',
            content: [{ type: 'text', text: 'Found answer.' }],
            usage: {
              input_tokens: 100,
              cache_read_input_tokens: 20,
              cache_creation_input_tokens: 10,
              output_tokens: 55,
            },
          },
          timestamp: '2026-12-20T01:00:02Z',
        }),
        JSON.stringify({
          type: 'system',
          subtype: 'compact_boundary',
          compactMetadata: { preTokens: 120000 },
          timestamp: '2026-12-20T01:00:03Z',
        }),
        JSON.stringify({
          type: 'system',
          subtype: 'microcompact_boundary',
          content: 'trimmed old outputs',
          timestamp: '2026-12-20T01:00:04Z',
        }),
        JSON.stringify({
          type: 'system',
          subtype: 'local_command',
          content: 'ignored local cmd',
          timestamp: '2026-12-20T01:00:05Z',
        }),
        JSON.stringify({
          type: 'system',
          subtype: 'turn_duration',
          durationMs: 2500,
          timestamp: '2026-12-20T01:00:06Z',
        }),
      ].join('\n'),
    );

    // >512KB file where ai-title only appears in the tail
    const filler = JSON.stringify({ type: 'attachment', pad: 'x'.repeat(2000), sessionId: bigSessionId });
    const bigLines = [
      JSON.stringify({
        type: 'user',
        sessionId: bigSessionId,
        message: { role: 'user', content: 'Initial user prompt' },
      }),
      ...Array.from({ length: 280 }, () => filler),
      'not-json-line-with-"ai-title"',
      JSON.stringify({ type: 'ai-title', aiTitle: 'Tail AI Title', sessionId: bigSessionId }),
    ];
    fs.writeFileSync(bigFile, bigLines.join('\n'));

    fs.writeFileSync(
      subActiveFile,
      [
        JSON.stringify({
          type: 'assistant',
          agentId: subActiveId,
          message: {
            content: [{ type: 'tool_use', name: 'mcp__memory-rw__bm_search' }],
            stop_reason: 'tool_use',
          },
        }),
      ].join('\n'),
    );
    fs.utimesSync(subActiveFile, nowSec - 2, nowSec - 2);

    fs.writeFileSync(
      subFinishedFile,
      [
        JSON.stringify({
          type: 'assistant',
          sessionId: parentId,
          message: { content: [{ type: 'tool_use', name: 'Bash' }], stop_reason: 'tool_use' },
        }),
      ].join('\n'),
    );
    fs.writeFileSync(subFinishedMeta, JSON.stringify({ agentType: 'explore', finished: true }));
    fs.utimesSync(subFinishedFile, nowSec - 1, nowSec - 1);

    fs.writeFileSync(
      flatSubFile,
      JSON.stringify({
        type: 'user',
        sessionId: parentId,
        message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
      }),
    );
    fs.utimesSync(flatSubFile, nowSec - 3, nowSec - 3);

    const roots = { geminiDir: path.join(root, '.gemini'), claudeDirs: [claudeDir], codexDirs: [] };
    const sessions = await discoverNativeSessions(10, roots);
    expect(sessions.find((s) => s.nativeSessionId === parentId)?.title).toBe('Auto Claude Title');
    expect(sessions.find((s) => s.nativeSessionId === bigSessionId)?.title).toBe('Tail AI Title');

    const events = await readNativeTranscriptEvents('claude', parentId, 0, roots);
    expect(events.map((e) => e.payload.type)).toEqual([
      'user_message',
      'thinking_delta',
      'tool_start',
      'text_delta',
      'system_note',
      'system_note',
      'turn_end',
    ]);
    expect(events[4]?.payload).toMatchObject({
      type: 'system_note',
      level: 'info',
      text: '[上下文已压缩] 压缩前 120000 tokens',
    });
    expect(events[5]?.payload).toMatchObject({
      type: 'system_note',
      level: 'info',
      text: '[上下文已微压缩] trimmed old outputs',
    });
    expect(events[6]?.payload).toMatchObject({
      type: 'turn_end',
      status: 'completed',
      durationMs: 2500,
      usage: {
        inputTokens: 100,
        cacheReadTokens: 20,
        cacheWriteTokens: 10,
        outputTokens: 55,
        model: 'claude-test',
      },
    });

    // finished:true meta.json skips subFinishedId; subActiveId and flatSubFile stay active
    const active = detectActiveClaudeSubagents(parentId, { roots, nowMs: nowSec * 1000 });
    expect(active.activeCount).toBe(2);
    expect(active.activeTool).toBe('bm_search');

    // Canonical resolution for Claude subagents (nested & flat) + herdr enrichment
    expect(resolveCanonicalClaudeSession(subActiveId, roots)).toEqual({
      sessionId: parentId,
      wasSubagent: true,
      subagentIds: [subActiveId],
    });
    expect(resolveCanonicalClaudeSession('agent-flat03', roots)).toEqual({
      sessionId: parentId,
      wasSubagent: true,
      subagentIds: ['agent-flat03'],
    });
    expect(resolveCanonicalClaudeSession(parentId, roots)).toEqual({
      sessionId: parentId,
      wasSubagent: false,
      subagentIds: [],
    });

    const agents: HerdrAgentInfo[] = [
      {
        paneId: 'w1:p1',
        workspaceId: 'w1',
        tabId: 'w1:t1',
        agent: 'claude',
        agentStatus: 'done',
        cwd: '/workspace/claude',
        focused: false,
        nativeSessionId: subActiveId,
      },
    ];
    enrichHerdrSnapshotAgents(agents, [], [], { roots, nowMs: nowSec * 1000 });
    expect(agents[0]?.nativeSessionId).toBe(parentId);
    expect(agents[0]?.agentStatus).toBe('working');
    expect(agents[0]?.activeTool).toBe('子代理(2) · bm_search');
  });

  it('supports Codex 0.179.0 rollout records, subagent filtering, canonical resolution, and peek summaries', async () => {
    const root = makeTempDir('pd-codex179-');
    const codexDir = path.join(root, '.codex');
    const sessDir = path.join(codexDir, 'sessions', '2026', '12', '25');
    fs.mkdirSync(sessDir, { recursive: true });

    const parentId = 'codex-179-parent';
    const childId = 'codex-179-child';
    const eventOnlyId = 'codex-179-events';
    const nowSec = Math.floor(Date.now() / 1000);

    const parentFile = path.join(sessDir, `rollout-${parentId}.jsonl`);
    fs.writeFileSync(
      parentFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: parentId, cwd: '/workspace/codex', source: 'cli' },
        }),
        JSON.stringify({
          type: 'turn_context',
          payload: { model: 'gpt-5-codex', cwd: '/workspace/codex', approval_policy: 'on-request' },
        }),
        JSON.stringify({ type: 'world_state', payload: { full: true, state: {} } }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'sys' }] },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Refactor module' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: 'Planning patch' }, 'Verify tests'],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'custom_tool_call',
            call_id: 'ct_1',
            name: 'apply_patch',
            input: '*** Begin Patch',
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call_output', call_id: 'ct_1', output: 'Success.' },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'web_search_call',
            call_id: 'ws_1',
            status: 'completed',
            action: { type: 'search', query: 'pocket-deck codex' },
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'web_search_call',
            call_id: 'ws_2',
            status: 'failed',
            action: { type: 'search', queries: ['q1', 'q2'] },
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'web_search_call',
            call_id: 'ws_3',
            status: 'in_progress',
            action: { type: 'find_in_page', url: 'https://example.com', pattern: 'foo' },
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'tool_search_call',
            call_id: 'ts_1',
            arguments: { query: 'files' },
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'tool_search_output',
            call_id: 'ts_1',
            status: 'completed',
            tools: [{ name: 'read' }],
          },
        }),
        JSON.stringify({
          type: 'compacted',
          payload: { message: 'Earlier turns summarized' },
        }),
        JSON.stringify({
          type: 'token_usage_record',
          payload: {
            model: 'gpt-5-codex',
            usage: {
              input_tokens: 200,
              cached_input_tokens: 50,
              cache_write_input_tokens: 5,
              output_tokens: 80,
            },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'ContextCompaction', id: 'cc1' } },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'task_complete', duration_ms: 1500, last_agent_message: 'Done refactoring.' },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 4 },
            },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'turn_aborted', duration_ms: 300, reason: 'interrupted' },
        }),
      ].join('\n'),
    );
    fs.utimesSync(parentFile, nowSec - 10, nowSec - 10);

    const childFile = path.join(sessDir, `rollout-${childId}.jsonl`);
    fs.writeFileSync(
      childFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: {
            id: childId,
            parent_thread_id: parentId,
            source: { subagent: { thread_spawn: { parent_thread_id: parentId } } },
          },
        }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'web_search_call', status: 'in_progress' },
        }),
      ].join('\n'),
    );
    fs.utimesSync(childFile, nowSec - 2, nowSec - 2);

    const eventOnlyFile = path.join(sessDir, `rollout-${eventOnlyId}.jsonl`);
    fs.writeFileSync(
      eventOnlyFile,
      [
        JSON.stringify({ type: 'session_meta', payload: { id: eventOnlyId, cwd: '/ws/ev' } }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', content: [{ type: 'text', text: 'Event-only prompt' }] },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'Reasoning', summary_text: ['Thinking step'] },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'ce1',
              command: 'ls',
              status: 'completed',
              aggregated_output: 'a.ts',
              exit_code: 0,
            },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'McpToolCall',
              id: 'mt1',
              server: 'srv',
              tool: 'lookup',
              arguments: { k: 1 },
              status: 'completed',
              result: 'val',
            },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'FileChange',
              id: 'fc1',
              changes: [{ path: 'a.ts' }],
              status: 'failed',
              stderr: 'err',
            },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'WebSearch', id: 'ws1', action: { type: 'open_page', url: 'https://example.com' } },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'ContextCompaction', id: 'cc2' } },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'AgentMessage', content: [{ type: 'text', text: 'Event-only reply' }] },
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'task_complete', duration_ms: 800, error: { message: 'boom' } },
        }),
      ].join('\n'),
    );
    fs.utimesSync(eventOnlyFile, nowSec - 20, nowSec - 20);

    const roots = { geminiDir: path.join(root, '.gemini'), claudeDirs: [], codexDirs: [codexDir] };

    // Subagent rollout is excluded from discoverNativeSessions
    const sessions = await discoverNativeSessions(10, roots);
    expect(sessions.map((s) => s.nativeSessionId)).toEqual([parentId, eventOnlyId]);
    expect(sessions[1]?.title).toBe('Event-only prompt');

    // Canonical resolution + herdr enrichment
    expect(resolveCanonicalCodexSession(childId, roots)).toEqual({
      sessionId: parentId,
      wasSubagent: true,
      subagentIds: [childId],
    });
    const agents: HerdrAgentInfo[] = [
      {
        paneId: 'w2:p1',
        workspaceId: 'w2',
        tabId: 'w2:t1',
        agent: 'codex',
        agentStatus: 'done',
        cwd: '/workspace/codex',
        focused: false,
        nativeSessionId: childId,
      },
    ];
    enrichHerdrSnapshotAgents(agents, [], [], { roots, nowMs: nowSec * 1000 });
    expect(agents[0]?.nativeSessionId).toBe(parentId);
    expect(agents[0]?.agentStatus).toBe('working');
    expect(agents[0]?.activeTool).toBe('子代理 · web_search');
    expect(agents[0]?.lastPreview).toBe('Done refactoring.');

    const parentEvents = await readNativeTranscriptEvents('codex', parentId, 0, roots);
    expect(parentEvents.map((e) => e.payload.type)).toEqual([
      'user_message',
      'thinking_delta',
      'tool_start',
      'tool_result',
      'tool_start',
      'tool_result',
      'tool_start',
      'tool_result',
      'tool_start',
      'tool_start',
      'tool_result',
      'system_note',
      'turn_end',
      'turn_end',
    ]);
    expect(parentEvents[1]?.payload).toMatchObject({
      type: 'thinking_delta',
      text: 'Planning patch\nVerify tests',
    });
    expect(parentEvents[12]?.payload).toMatchObject({
      type: 'turn_end',
      status: 'completed',
      durationMs: 1500,
      usage: {
        inputTokens: 200,
        cacheReadTokens: 50,
        cacheWriteTokens: 5,
        outputTokens: 80,
        model: 'gpt-5-codex',
      },
    });
    expect(parentEvents[13]?.payload).toMatchObject({
      type: 'turn_end',
      status: 'aborted',
      durationMs: 300,
      error: 'interrupted',
      usage: { inputTokens: 10, cacheReadTokens: 2, outputTokens: 4, model: 'gpt-5-codex' },
    });

    const evOnlyEvents = await readNativeTranscriptEvents('codex', eventOnlyId, 0, roots);
    expect(evOnlyEvents.map((e) => e.payload.type)).toEqual([
      'user_message',
      'thinking_delta',
      'tool_start',
      'tool_result',
      'tool_start',
      'tool_result',
      'tool_start',
      'tool_result',
      'tool_start',
      'tool_result',
      'system_note',
      'text_delta',
      'turn_end',
    ]);
    expect(evOnlyEvents.at(-1)?.payload).toMatchObject({
      type: 'turn_end',
      status: 'error',
      exitCode: 1,
      error: 'boom',
    });
  });
});
