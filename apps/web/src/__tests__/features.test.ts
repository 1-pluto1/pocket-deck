import type { ChatSession, HerdrAgentInfo } from '@pocket-deck/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyHerdrAgentGroup,
  classifyHerdrStatus,
  classifySessionStatus,
  computeViewedTimestamp,
  countHerdrAgentGroups,
  countUnreadDoneAgents,
  groupHerdrAgents,
  groupHerdrAgentsByProject,
  groupManagedSessions,
  isAgentReviewedDone,
  isAgentUnreadDone,
  isGroupCollapsedByDefault,
  sortHerdrAgentsByPriority,
} from '../lib/agent-groups';
import { ApiError } from '../lib/api';
import { buildExportFilename, filterTimelineItems, formatTimelineAsMarkdown } from '../lib/chat-export';
import type { AssistantStep, TimelineItem } from '../lib/chat-reducer';
import {
  isTimelineOverflowing,
  resolveScrollStickState,
  resolveTouchEndStickState,
} from '../lib/chat-scroll';
import { diagnoseConnectionError } from '../lib/connection-help';
import {
  buildConversationDraftKey,
  loadAgentGroupBy,
  loadCollapsedGroups,
  loadDraftMap,
  loadViewedAtMap,
  markConversationViewed,
  markManyConversationsViewed,
  saveAgentGroupBy,
  saveCollapsedGroups,
  saveConversationDraft,
} from '../lib/drafts';
import { renderMarkdownToHtml } from '../lib/markdown';
import { notifyAgentEvent } from '../lib/notifications';
import {
  evaluateHerdrNotificationEvents,
  evaluateSystemHealthAlerts,
  formatExternalNotifyEvent,
  formatStructuredNotification,
  type TrackedAgentSnapshot,
} from '../lib/notify-rules';
import {
  buildTurnBlocks,
  describeToolCall,
  formatToolVerb,
  formatUsageCompact,
  groupAssistantSteps,
  sanitizeDisplayText,
  summarizeActivityBlock,
} from '../lib/timeline-groups';
import {
  buildWorkspaceSuggestions,
  buildWorkspaceTree,
  collectWorkspaceBranchPaths,
  computeRelativeBrowsePath,
  filterWorkspaceTree,
  getDefaultExpandedTreePaths,
  getParentDisplayPath,
  getPathBasename,
  getPinnedWorkspaceSuggestions,
  joinBrowsePath,
  loadRecentWorkspaces,
  recordRecentWorkspace,
  shortenPathForDisplay,
} from '../lib/workspace-picker';

const SAMPLE_ITEMS: TimelineItem[] = [
  {
    kind: 'user',
    seq: 1,
    timestamp: '2026-12-04T08:00:00Z',
    text: 'Check the authentication rate limiter',
    attachments: [
      {
        name: 'trace.log',
        path: '/ws/.pocket-deck-uploads/trace.log',
        mimeType: 'text/plain',
        sizeBytes: 120,
      },
    ],
  },
  {
    kind: 'turn',
    turnId: 't1',
    startSeq: 2,
    timestamp: '2026-12-04T08:00:01Z',
    engine: 'claude',
    mode: 'plan',
    model: 'sonnet',
    status: 'completed',
    durationMs: 2400,
    usage: { inputTokens: 320, outputTokens: 85, costUsd: 0.0042 },
    steps: [
      { kind: 'thinking', id: 'th1', text: 'Inspecting AuthRateLimiter in server.ts' },
      {
        kind: 'tool',
        id: 'tool1',
        tool: {
          toolId: 'c1',
          toolName: 'Read',
          input: '{"path":"server.ts"}',
          output: 'export class AuthRateLimiter {}',
          status: 'done',
        },
      },
      { kind: 'text', id: 'tx1', text: 'The LRU eviction preserves active bans cleanly.' },
    ],
  },
  {
    kind: 'system',
    seq: 9,
    timestamp: '2026-12-04T08:00:05Z',
    level: 'info',
    text: 'Reconnected to stream',
  },
];

describe('chat-export: local search & Markdown export', () => {
  it('returns original array when query is blank and filters across user, thinking, tool, text, and system items', () => {
    expect(filterTimelineItems(SAMPLE_ITEMS, '   ')).toBe(SAMPLE_ITEMS);

    expect(filterTimelineItems(SAMPLE_ITEMS, 'trace.log')).toHaveLength(1);
    expect(filterTimelineItems(SAMPLE_ITEMS, 'trace.log')[0]!.kind).toBe('user');

    expect(filterTimelineItems(SAMPLE_ITEMS, 'authratelimiter')).toHaveLength(1);
    expect(filterTimelineItems(SAMPLE_ITEMS, 'authratelimiter')[0]!.kind).toBe('turn');

    expect(filterTimelineItems(SAMPLE_ITEMS, 'lru eviction')).toHaveLength(1);
    expect(filterTimelineItems(SAMPLE_ITEMS, 'reconnected')).toHaveLength(1);
    expect(filterTimelineItems(SAMPLE_ITEMS, 'nonexistent-needle')).toEqual([]);
  });

  it('exports conversation timeline to clean GitHub-Flavored Markdown with safe code fences', () => {
    const md = formatTimelineAsMarkdown(SAMPLE_ITEMS, {
      title: 'Auth Audit',
      engine: 'claude',
      cwd: '/workspace/pocket-deck',
      exportedAt: '2026-12-04T08:10:00Z',
    });

    expect(md).toContain('# Auth Audit');
    expect(md).toContain('> **Engine**: `claude`');
    expect(md).toContain('> **Workspace**: `/workspace/pocket-deck`');
    expect(md).toContain('## User');
    expect(md).toContain('`trace.log` (text/plain)');
    expect(md).toContain('## Assistant (claude · sonnet)');
    expect(md).toContain('<summary>Thinking (');
    expect(md).toContain('<summary>Tool: <code>Read</code> (done)</summary>');
    expect(md).toContain('The LRU eviction preserves active bans cleanly.');
    expect(md).toContain('2.4s · tokens: 320 in / 85 out · $0.0042');
    expect(md).toContain('> **[INFO]** Reconnected to stream');

    // Handles backticks inside tool output and HTML characters in tool names safely
    const nestedMd = formatTimelineAsMarkdown(
      [
        {
          kind: 'turn',
          turnId: 't2',
          startSeq: 1,
          timestamp: 't',
          engine: 'agy',
          mode: 'default',
          status: 'completed',
          steps: [
            { kind: 'thinking', id: 'th', text: 'Use ```ts\nconst a = 1;\n```' },
            {
              kind: 'tool',
              id: 'tl',
              tool: {
                toolId: 'c2',
                toolName: 'run<script>&cmd',
                input: 'echo ok',
                status: 'done',
              },
            },
          ],
        },
      ],
      { title: 'Fence Test', exportedAt: '2026-12-04T08:10:00Z' },
    );
    expect(nestedMd).toContain('````\nUse ```ts');
    expect(nestedMd).toContain('<code>run&lt;script&gt;&amp;cmd</code>');
  });

  it('generates safe export filenames across ASCII, CJK, and path traversal characters', () => {
    const d = new Date('2026-12-04T00:00:00Z');
    expect(buildExportFilename('Auth Audit / Prod', d)).toBe('pocketdeck-auth-audit-prod-20261204.md');
    expect(buildExportFilename('对话记录: 测试', d)).toBe('pocketdeck-对话记录-测试-20261204.md');
    expect(buildExportFilename('///', d)).toBe('pocketdeck-transcript-20261204.md');
  });
});

describe('connection-help: actionable offline & auth diagnostics', () => {
  it('classifies 401, 429, 408, 5xx, and network errors cleanly', () => {
    expect(diagnoseConnectionError(new ApiError('Unauthorized', 401, '/api/info'), 'ProdBox')).toMatchObject({
      kind: 'auth',
      action: 'reauth',
    });
    expect(
      diagnoseConnectionError(new ApiError('Locked for 15 minutes', 429, '/api/info'), 'ProdBox'),
    ).toMatchObject({
      kind: 'rate_limit',
      action: 'retry',
    });
    expect(diagnoseConnectionError(new ApiError('Timeout', 408, '/api/info'), 'ProdBox')).toMatchObject({
      kind: 'timeout',
      action: 'retry',
    });
    expect(diagnoseConnectionError(new ApiError('Bad Gateway', 502, '/api/info'), 'ProdBox')).toMatchObject({
      kind: 'server',
      action: 'retry',
    });
    expect(diagnoseConnectionError(new TypeError('Failed to fetch'), 'ProdBox')).toMatchObject({
      kind: 'network',
      action: 'retry',
    });
  });
});

describe('agent-groups: status-based conversation triage grouping', () => {
  const mkAgent = (
    paneId: string,
    agentStatus: HerdrAgentInfo['agentStatus'],
    lastActivityAt?: string,
    focused = false,
  ): HerdrAgentInfo => ({
    paneId,
    workspaceId: 'w1',
    tabId: 't1',
    agent: 'agy',
    agentStatus,
    cwd: '/workspace/demo',
    focused,
    lastActivityAt,
  });

  const mkSession = (id: string, status: ChatSession['status'], updatedAt: string): ChatSession => ({
    id,
    title: id,
    engine: 'claude',
    cwd: '/workspace/demo',
    mode: 'accept-edits',
    status,
    createdAt: updatedAt,
    updatedAt,
    lastSeq: 1,
  });

  it('orders Herdr agent groups by priority (blocked -> working -> done -> idle) and sorts within each group', () => {
    const agents: HerdrAgentInfo[] = [
      mkAgent('w1:p1', 'idle', '2026-12-04T07:00:00Z'),
      mkAgent('w1:p2', 'done', '2026-12-04T07:05:00Z'),
      mkAgent('w1:p3', 'working', '2026-12-04T07:01:00Z'),
      mkAgent('w1:p4', 'working', '2026-12-04T07:10:00Z'),
      mkAgent('w1:p5', 'blocked', '2026-12-04T07:08:00Z'),
      mkAgent('w1:p6', 'unknown'),
    ];

    const grouped = groupHerdrAgents(agents);
    expect(grouped.map((g) => g.meta.id)).toEqual(['blocked', 'working', 'done', 'idle']);
    // Working group sorted by most recent lastActivityAt desc
    expect(grouped[1]!.items.map((a) => a.paneId)).toEqual(['w1:p4', 'w1:p3']);
    // Idle group merges idle + unknown
    expect(grouped[3]!.items.map((a) => a.paneId)).toEqual(['w1:p1', 'w1:p6']);

    const counts = countHerdrAgentGroups(agents);
    expect(counts.map((c) => `${c.meta.id}:${c.count}`)).toEqual([
      'blocked:1',
      'working:2',
      'done:1',
      'idle:2',
    ]);

    // Single-group filter returns only matching bucket
    const onlyBlocked = groupHerdrAgents(agents, 'blocked');
    expect(onlyBlocked).toHaveLength(1);
    expect(onlyBlocked[0]!.items.map((a) => a.paneId)).toEqual(['w1:p5']);

    // Priority flat list puts blocked -> working (newest first) -> done -> idle
    expect(sortHerdrAgentsByPriority(agents).map((a) => a.paneId)).toEqual([
      'w1:p5',
      'w1:p4',
      'w1:p3',
      'w1:p2',
      'w1:p1',
      'w1:p6',
    ]);
  });

  it('groups managed sessions by error -> working -> done and omits empty buckets', () => {
    const sessions: ChatSession[] = [
      mkSession('s-done-old', 'idle', '2026-12-04T06:00:00Z'),
      mkSession('s-err', 'error', '2026-12-04T07:00:00Z'),
      mkSession('s-run', 'running', '2026-12-04T07:05:00Z'),
      mkSession('s-done-new', 'idle', '2026-12-04T07:10:00Z'),
      mkSession('s-done-invalid', 'idle', 'not-a-date'),
    ];

    const grouped = groupManagedSessions(sessions);
    expect(grouped.map((g) => g.meta.id)).toEqual(['error', 'working', 'done']);
    expect(grouped[2]!.items.map((s) => s.id)).toEqual(['s-done-new', 's-done-old', 's-done-invalid']);

    expect(classifyHerdrStatus('blocked')).toBe('blocked');
    expect(classifySessionStatus('running')).toBe('working');
    expect(classifySessionStatus('error')).toBe('error');
  });

  it('groups agents by project directory with blocked/working repos prioritized and tracks unread done state', () => {
    const agents: HerdrAgentInfo[] = [
      { ...mkAgent('w1:p1', 'done', '2026-12-04T08:00:00Z'), cwd: '/workspace/alpha' },
      { ...mkAgent('w1:p2', 'working', '2026-12-04T08:05:00Z'), cwd: '/workspace/beta' },
      { ...mkAgent('w1:p3', 'blocked', '2026-12-04T08:02:00Z'), cwd: '/workspace/alpha' },
      { ...mkAgent('w1:p4', 'done', '2026-12-04T08:10:00Z'), cwd: '/workspace/gamma' },
    ];

    const byProject = groupHerdrAgentsByProject(agents);
    // alpha has a blocked agent -> first; beta has working -> second; gamma has done -> third
    expect(byProject.map((b) => b.label)).toEqual(['alpha', 'beta', 'gamma']);
    // Inside alpha, blocked comes before done
    expect(byProject[0]!.items.map((a) => a.paneId)).toEqual(['w1:p3', 'w1:p1']);

    // Unread-done tracking (including 24h cap for never-viewed stale sessions)
    const nowMs = Date.parse('2026-12-04T09:00:00Z');
    const viewed = {
      'herdr:w1:p1': Date.parse('2026-12-04T08:05:00Z'), // newer than activity -> read
      'herdr:w1:p4': Date.parse('2026-12-04T07:00:00Z'), // older than activity -> unread
    };
    const staleDone = mkAgent('w1:p9', 'done', '2026-11-20T08:00:00Z');
    expect(isAgentUnreadDone(agents[0]!, viewed['herdr:w1:p1'], nowMs)).toBe(false);
    expect(isAgentUnreadDone(agents[3]!, viewed['herdr:w1:p4'], nowMs)).toBe(true);
    expect(isAgentUnreadDone(agents[1]!, undefined, nowMs)).toBe(false); // working != done
    expect(isAgentUnreadDone(staleDone, undefined, nowMs)).toBe(false); // >24h stale never-viewed
    expect(countUnreadDoneAgents([...agents, staleDone], viewed, nowMs)).toBe(1);
  });

  it('merges viewed done agents into the default-collapsed idle group and auto-resurfaces on new activity', () => {
    const agents: HerdrAgentInfo[] = [
      { ...mkAgent('w1:p1', 'done', '2026-12-04T08:00:00Z'), cwd: '/workspace/alpha' },
      { ...mkAgent('w1:p2', 'done', '2026-12-04T08:10:00Z'), cwd: '/workspace/alpha' },
      { ...mkAgent('w1:p3', 'working', '2026-12-04T08:12:00Z'), cwd: '/workspace/beta' },
      { ...mkAgent('w1:p4', 'idle', '2026-12-04T07:00:00Z'), cwd: '/workspace/beta' },
    ];

    const viewed: Record<string, number> = {
      'herdr:w1:p1': Date.parse('2026-12-04T08:01:00Z'), // seen after activity -> merges into idle (待命)
      'herdr:w1:p2': Date.parse('2026-12-04T08:05:00Z'), // newer activity arrived -> stays done
      'herdr:w1:p3': Date.parse('2026-12-04T08:20:00Z'), // working never becomes idle
    };

    expect(isAgentReviewedDone(agents[0]!, viewed['herdr:w1:p1'])).toBe(true);
    expect(isAgentReviewedDone(agents[1]!, viewed['herdr:w1:p2'])).toBe(false);
    expect(isAgentReviewedDone(agents[2]!, viewed['herdr:w1:p3'])).toBe(false);
    expect(classifyHerdrAgentGroup(agents[0]!, viewed['herdr:w1:p1'])).toBe('idle');
    expect(classifyHerdrAgentGroup(agents[1]!, viewed['herdr:w1:p2'])).toBe('done');
    expect(classifyHerdrAgentGroup(agents[2]!, viewed['herdr:w1:p3'])).toBe('working');

    const grouped = groupHerdrAgents(agents, 'all', viewed);
    expect(grouped.map((g) => g.meta.id)).toEqual(['working', 'done', 'idle']);
    expect(grouped[1]!.items.map((a) => a.paneId)).toEqual(['w1:p2']);
    // Idle group merges reviewed done (w1:p1, newer) + truly idle (w1:p4)
    expect(grouped[2]!.items.map((a) => a.paneId)).toEqual(['w1:p1', 'w1:p4']);

    const counts = countHerdrAgentGroups(agents, viewed);
    expect(counts.map((c) => `${c.meta.id}:${c.count}`)).toEqual(['working:1', 'done:1', 'idle:2']);

    // Project grouping sorts unreviewed done ahead of reviewed/idle inside the same repo
    const byProject = groupHerdrAgentsByProject(agents, 'all', viewed);
    const alpha = byProject.find((b) => b.label === 'alpha');
    expect(alpha?.items.map((a) => a.paneId)).toEqual(['w1:p2', 'w1:p1']);
    const onlyIdleByProject = groupHerdrAgentsByProject(agents, 'idle', viewed);
    expect(onlyIdleByProject.map((b) => b.items.map((a) => a.paneId))).toEqual([['w1:p1'], ['w1:p4']]);

    // Clock-skew safe timestamp ensures lagging client clock still marks done agent as reviewed
    const laggingClientNow = Date.parse('2026-12-04T07:59:00Z');
    const safeTs = computeViewedTimestamp(agents[0], laggingClientNow);
    expect(safeTs).toBe(Date.parse('2026-12-04T08:00:00Z'));
    expect(isAgentReviewedDone(agents[0]!, safeTs)).toBe(true);

    // Idle (待命) group defaults to collapsed; active groups default to expanded
    expect(isGroupCollapsedByDefault('herdr:idle')).toBe(true);
    expect(isGroupCollapsedByDefault('herdr:done')).toBe(false);
    expect(isGroupCollapsedByDefault('herdr:working')).toBe(false);
  });
});

describe('drafts & persisted triage state', () => {
  it('isolates per-conversation drafts and persists viewed timestamps & group settings', () => {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    };
    try {
      const kA = buildConversationDraftKey('herdr', 'w1:p1');
      const kB = buildConversationDraftKey('herdr', 'w1:p2');
      let drafts = loadDraftMap();
      drafts = saveConversationDraft(drafts, kA, 'Refactor auth middleware');
      drafts = saveConversationDraft(drafts, kB, 'Run integration tests');
      expect(loadDraftMap()).toEqual({
        [kA]: 'Refactor auth middleware',
        [kB]: 'Run integration tests',
      });

      // Clearing draft A leaves draft B untouched
      drafts = saveConversationDraft(drafts, kA, '   ');
      expect(loadDraftMap()).toEqual({ [kB]: 'Run integration tests' });

      let viewed = markConversationViewed({}, kA, 1700000000000);
      viewed = markManyConversationsViewed(viewed, [kB], 1700000005000);
      expect(loadViewedAtMap()).toEqual({ [kA]: 1700000000000, [kB]: 1700000005000 });

      saveCollapsedGroups({ 'herdr:done': true });
      expect(loadCollapsedGroups()).toEqual({ 'herdr:done': true });

      saveAgentGroupBy('project');
      expect(loadAgentGroupBy()).toBe('project');
    } finally {
      (globalThis as { window?: unknown }).window = prevStorage;
    }
  });
});

describe('timeline-groups: consecutive tool run collapsing & display sanitization', () => {
  it('collapses 2+ consecutive done tools into a single tool_run while preserving running/error tools', () => {
    const steps: AssistantStep[] = [
      { kind: 'thinking', id: 'th1', text: 'Plan' },
      {
        kind: 'tool',
        id: 't1',
        tool: { toolId: '1', toolName: 'read_file', input: '{}', status: 'done' },
      },
      {
        kind: 'tool',
        id: 't2',
        tool: { toolId: '2', toolName: 'edit_file', input: '{}', status: 'done' },
      },
      {
        kind: 'tool',
        id: 't3',
        tool: { toolId: '3', toolName: 'run_command', input: '{}', status: 'error', isError: true },
      },
      {
        kind: 'tool',
        id: 't4',
        tool: { toolId: '4', toolName: 'read_file', input: '{}', status: 'done' },
      },
      { kind: 'text', id: 'tx1', text: 'All done' },
    ];

    const grouped = groupAssistantSteps(steps);
    expect(grouped).toHaveLength(5);
    expect(grouped[0]).toMatchObject({ kind: 'step', step: { kind: 'thinking' } });
    expect(grouped[1]).toMatchObject({ kind: 'tool_run', tools: [{ toolId: '1' }, { toolId: '2' }] });
    expect(grouped[2]).toMatchObject({
      kind: 'step',
      step: { kind: 'tool', tool: { toolId: '3', status: 'error' } },
    });
    // Single isolated done tool stays as a normal step
    expect(grouped[3]).toMatchObject({
      kind: 'step',
      step: { kind: 'tool', tool: { toolId: '4', status: 'done' } },
    });
    expect(grouped[4]).toMatchObject({ kind: 'step', step: { kind: 'text' } });
  });

  it('sanitizes ANSI escapes and truncated N bytes> fragments and formats compact token usage', () => {
    const cleaned = sanitizeDisplayText('\x1b[31mError:\x1b[0m foo\ntruncated 2790 bytes>\nbar');
    expect(cleaned).toBe('Error: foo\n…（已省略 2790 字节）…\nbar');
    expect(formatUsageCompact({ inputTokens: 12450, outputTokens: 890, costUsd: 0.0042 })).toBe(
      '12.4k/890 tok · $0.0042',
    );
    expect(formatUsageCompact(undefined)).toBe('');
  });

  it('merges interleaved thinking + tool steps into unified Moshi-style activity traces with mini-diffs', () => {
    const steps: AssistantStep[] = [
      { kind: 'thinking', id: 'th1', text: 'Inspecting TimelineView first' },
      {
        kind: 'tool',
        id: 'tl1',
        tool: {
          toolId: 'c1',
          toolName: 'default_api:read_file',
          input: JSON.stringify({
            Path: '/workspace/apps/web/src/TimelineView.tsx',
            StartLine: 1,
            EndLine: 120,
          }),
          status: 'done',
        },
      },
      { kind: 'thinking', id: 'th2', text: 'Now patching TimelineView and index.css' },
      {
        kind: 'tool',
        id: 'tl2',
        tool: {
          toolId: 'c2',
          toolName: 'mcp_agy-fast_fast_apply_edits',
          input: JSON.stringify({
            edits: [
              {
                path: 'apps/web/src/TimelineView.tsx',
                hunks: [
                  {
                    target: 'const a = 1;\nconst oldLine = true;\nconst z = 9;',
                    replacement: 'const a = 1;\nconst newLine = false;\nconst extra = 2;\nconst z = 9;',
                  },
                ],
              },
              {
                path: 'apps/web/src/index.css',
                hunks: [{ target: '.old {}', replacement: '.new {}' }],
              },
            ],
          }),
          status: 'done',
        },
      },
      { kind: 'thinking', id: 'th3', text: 'Verify tests pass' },
      {
        kind: 'tool',
        id: 'tl3',
        tool: {
          toolId: 'c3',
          toolName: 'Bash',
          input: JSON.stringify({ command: 'pnpm test' }),
          output: 'All tests passed',
          status: 'done',
        },
      },
      { kind: 'text', id: 'tx1', text: '已完成对话界面精简重构。' },
    ];

    const blocks = buildTurnBlocks(steps);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.kind).toBe('activity');
    expect(blocks[1]).toMatchObject({ kind: 'text', text: '已完成对话界面精简重构。' });

    if (blocks[0]!.kind === 'activity') {
      expect(blocks[0]!.items).toHaveLength(6);
      const summary = summarizeActivityBlock(blocks[0]!.items);
      expect(summary.headline).toBe('读取 1 · 修改 1 · 终端 1');
      // Prioritizes modified files & shell commands ahead of read-only targets
      expect(summary.targetsPreview).toBe('TimelineView.tsx 等 2 个文件, pnpm test');
      expect(summary.hasError).toBe(false);
    }

    // Verify human-friendly verb & mini-diff extraction
    const readDesc = describeToolCall((steps[1] as Extract<AssistantStep, { kind: 'tool' }>).tool);
    expect(readDesc).toMatchObject({ verb: '读取', target: 'TimelineView.tsx:1-120' });

    const editDesc = describeToolCall((steps[3] as Extract<AssistantStep, { kind: 'tool' }>).tool);
    expect(editDesc.verb).toBe('修改');
    expect(editDesc.target).toBe('TimelineView.tsx 等 2 个文件');
    expect(editDesc.diffStats).toEqual({ added: 3, removed: 2 });
    expect(editDesc.diffHunks?.[0]).toMatchObject({
      file: 'TimelineView.tsx',
      removed: ['const oldLine = true;'],
      added: ['const newLine = false;', 'const extra = 2;'],
    });

    const bashDesc = describeToolCall((steps[5] as Extract<AssistantStep, { kind: 'tool' }>).tool);
    expect(bashDesc).toMatchObject({ verb: '终端', target: 'pnpm test', command: 'pnpm test' });
    expect(formatToolVerb('update_steps')).toBe('进度');
  });
});

describe('workspace-picker: path helpers, suggestion ranking, and recents', () => {
  it('formats paths cleanly across Linux/macOS home dirs and computes relative browse paths', () => {
    expect(shortenPathForDisplay('/workspace/code/pocket-deck/')).toBe('/workspace/code/pocket-deck');
    expect(getPathBasename('/workspace/code/pocket-deck/')).toBe('pocket-deck');
    expect(getParentDisplayPath('/workspace/code/pocket-deck')).toBe('/workspace/code');
    expect(computeRelativeBrowsePath('/workspace/code', '/workspace/code/a/b')).toBe('a/b');
    expect(computeRelativeBrowsePath('/workspace/code', '/other/dir')).toBe('');
    expect(joinBrowsePath('/workspace/code/', 'a/b')).toBe('/workspace/code/a/b');
    expect(joinBrowsePath('/workspace/code', '')).toBe('/workspace/code');
  });

  it('deduplicates and ranks workspace suggestions (current -> live agents -> recent -> rest) and persists recents', () => {
    const store = new Map<string, string>();
    const prevWin = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    };
    try {
      recordRecentWorkspace('/workspace/recent-proj/');
      recordRecentWorkspace('/workspace/recent-top');
      expect(loadRecentWorkspaces()).toEqual(['/workspace/recent-top', '/workspace/recent-proj']);

      const ranked = buildWorkspaceSuggestions({
        activeCwd: '/workspace/current-proj/',
        defaultCwd: '/workspace',
        workspaces: ['/workspace/zeta', '/workspace/current-proj', '/workspace/alpha-live'],
        agentCwds: ['/workspace/alpha-live', '/workspace/alpha-live'],
        recentCwds: loadRecentWorkspaces(),
      });

      expect(ranked[0]).toMatchObject({ path: '/workspace/current-proj', isCurrent: true });
      expect(ranked[1]).toMatchObject({ path: '/workspace/alpha-live', activeAgents: 2 });
      expect(ranked.slice(2, 4).map((r) => r.name)).toEqual(['recent-proj', 'recent-top']);
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
    }
  });

  it('builds a hierarchical workspace tree, picks pinned items, auto-expands active branch, and filters nested matches', () => {
    const suggestions = buildWorkspaceSuggestions({
      activeCwd: '/home/u/code/oss/pocket-deck',
      defaultCwd: '/home/u/code',
      workspaces: [
        '/home/u/code',
        '/home/u/code/oss',
        '/home/u/code/oss/pocket-deck',
        '/home/u/code/oss/herdr',
        '/home/u/code/research',
        '/home/u/code/research/vla-exp',
        '/home/u/code/standalone',
      ],
      agentCwds: ['/home/u/code/oss/pocket-deck'],
      recentCwds: ['/home/u/code/research/vla-exp', '/home/u/code/standalone'],
    });

    const pinned = getPinnedWorkspaceSuggestions(suggestions, 2);
    expect(pinned.map((item) => item.path)).toEqual([
      '/home/u/code/oss/pocket-deck',
      '/home/u/code/standalone',
    ]);

    const tree = buildWorkspaceTree(suggestions);
    expect(tree).toHaveLength(1);
    const root = tree[0]!;
    expect(root.item.path).toBe('/home/u/code');
    expect(root.descendantCount).toBe(6);
    // Branch folders first (oss, research), then leaf projects (standalone)
    expect(root.children.map((c) => c.label)).toEqual(['oss', 'research', 'standalone']);
    expect(root.children[0]!.children.map((c) => c.label)).toEqual(['herdr', 'pocket-deck']);
    expect(root.children[1]!.children.map((c) => c.label)).toEqual(['vla-exp']);

    expect(collectWorkspaceBranchPaths(tree, 1)).toEqual(['/home/u/code/oss', '/home/u/code/research']);

    const expanded = getDefaultExpandedTreePaths(tree, '/home/u/code/oss/pocket-deck');
    expect(expanded.has('/home/u/code')).toBe(true);
    expect(expanded.has('/home/u/code/oss')).toBe(true);
    expect(expanded.has('/home/u/code/research')).toBe(false);

    const filtered = filterWorkspaceTree(tree, 'vla');
    expect(filtered.nodes).toHaveLength(1);
    expect(filtered.nodes[0]!.children.map((c) => c.label)).toEqual(['research']);
    expect(filtered.nodes[0]!.children[0]!.children.map((c) => c.label)).toEqual(['vla-exp']);
    expect(filtered.autoExpandPaths.has('/home/u/code')).toBe(true);
    expect(filtered.autoExpandPaths.has('/home/u/code/research')).toBe(true);
  });
});

describe('markdown tables: horizontal scroll wrapper, alignment, and pipes inside code', () => {
  it('wraps tables in .pd-table-wrap, preserves alignment, and ignores pipes inside backticks or escaped pipes', () => {
    const md = [
      '| 状态 | 类型签名 | 耗时 |',
      '| :--- | :---: | ---: |',
      '| 正常 | `blocked | working` | 12ms |',
      '| 转义 | foo \\| bar | 34ms |',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    expect(html).toContain('class="pd-table-card"');
    expect(html).toContain('表格 · 3 列 × 2 行');
    expect(html).toContain('data-pd-table-expand="1"');
    expect(html).toContain('<div class="pd-table-wrap"><table>');
    expect(html).toContain('<th style="text-align:left">状态</th>');
    expect(html).toContain('<th style="text-align:center">类型签名</th>');
    expect(html).toContain('<th style="text-align:right">耗时</th>');
    expect(html).toContain(
      '<div class="pd-cell"><code class="pd-inline-code">blocked | working</code></div>',
    );
    expect(html).toContain('<div class="pd-cell">foo | bar</div>');
    expect(html).toContain('<td style="text-align:right"><div class="pd-cell">12ms</div></td>');
  });

  it('renders file:// references as safe chips, preserves intraword underscores, and formats artifact chip rows cleanly', () => {
    const fileRow = renderMarkdownToHtml(
      '**一手结果**：[`overnight_phase4_mcnemar_ALL4.json`](file:///workspace/overnight_phase4_mcnemar_ALL4.json) · [P041_v17](file:///workspace/P041_v17) · [P046_v1](file:///workspace/P046_v1)',
    );
    expect(fileRow).toContain('class="pd-chip-line"');
    expect(fileRow).toContain('class="pd-chip-prefix"><strong>一手结果</strong>：</span>');
    expect(fileRow).toContain('class="pd-chip-row"');
    expect(fileRow).toContain('class="pd-file-ref"');
    expect(fileRow).toContain('>overnight_phase4_mcnemar_ALL4.json</span>');
    expect(fileRow).toContain('data-pd-file-path="/workspace/overnight_phase4_mcnemar_ALL4.json"');
    expect(fileRow).not.toContain('href="file://');

    const plainRow = renderMarkdownToHtml(
      '一手结果：overnight_phase4_mcnemar_ALL4.json · P041_v17 · P046_v1 · P046_v2 · P046_v3',
    );
    expect(plainRow).toContain('class="pd-chip-line"');
    expect(plainRow).toContain(
      'class="pd-inline-code pd-inline-token">overnight_phase4_mcnemar_ALL4.json</code>',
    );
    expect(plainRow).toContain('class="pd-inline-code pd-inline-token">P046_v3</code>');

    // Ordinary prose with middots is NOT converted to a chip row, and intraword __ stays intact
    const prose = renderMarkdownToHtml('状态：运行中 · 正常，模块 foo__bar__baz 与 __bold__');
    expect(prose).not.toContain('pd-chip-row');
    expect(prose).toContain('foo__bar__baz');
    expect(prose).toContain('<strong>bold</strong>');
  });
});

describe('chat-scroll: stick-to-bottom pill hysteresis and touch-end re-stick', () => {
  it('hides scroll-to-bottom pill when non-overflowing, on slow finger drag to bottom, and on sub-pixel momentum stop', () => {
    // Non-overflowing short chat never shows pill
    const shortMetrics = { scrollTop: 0, scrollHeight: 420, clientHeight: 400 };
    expect(isTimelineOverflowing(shortMetrics)).toBe(false);
    expect(resolveScrollStickState({ metrics: shortMetrics, prevScrollTop: 0, userDragging: false })).toBe(
      true,
    );

    // Deliberately scrolling up past 48px unsticks -> shows pill
    const scrolledUp = { scrollTop: 1200, scrollHeight: 2000, clientHeight: 600 }; // dist = 200
    expect(resolveScrollStickState({ metrics: scrolledUp, prevScrollTop: 1280, userDragging: false })).toBe(
      false,
    );

    // Slow finger drag all the way to bottom + finger lift -> immediately re-sticks (hides pill)
    const atBottom = { scrollTop: 1396, scrollHeight: 2000, clientHeight: 600 }; // dist = 4
    expect(resolveScrollStickState({ metrics: atBottom, prevScrollTop: 1395, userDragging: true })).toBe(
      true,
    );
    expect(resolveTouchEndStickState({ metrics: atBottom, currentStickRef: false })).toBe(true);

    // Sub-pixel deceleration frame (< 2px delta) arriving within 28px of bottom -> re-sticks!
    const nearBottomSubPixel = { scrollTop: 1384.6, scrollHeight: 2000, clientHeight: 600 }; // dist = 15.4
    expect(
      resolveScrollStickState({
        metrics: nearBottomSubPixel,
        prevScrollTop: 1383.8,
        userDragging: false,
      }),
    ).toBe(true);

    // Pulling upward while starting from bottom (dist = 12, userDragging + scrollingUp) does NOT falsely re-stick
    const startingPullUp = { scrollTop: 1388, scrollHeight: 2000, clientHeight: 600 };
    expect(
      resolveScrollStickState({
        metrics: startingPullUp,
        prevScrollTop: 1400,
        userDragging: true,
      }),
    ).toBeNull();
  });
});

describe('notifications: Android Edge PWA ServiceWorkerRegistration.showNotification', () => {
  it('uses ServiceWorkerRegistration.showNotification with PNG icon and agentTarget deep-link data', async () => {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const prevWin = (globalThis as { window?: unknown }).window;
    const prevDoc = (globalThis as { document?: unknown }).document;
    const prevNotif = (globalThis as { Notification?: unknown }).Notification;
    const prevNav = (globalThis as { navigator?: unknown }).navigator;

    const fakeNotif = Object.assign(vi.fn(), { permission: 'granted' as NotificationPermission });
    (globalThis as { window: unknown }).window = {
      Notification: fakeNotif,
      localStorage: { getItem: () => null, setItem: () => {} },
    };
    (globalThis as { Notification: unknown }).Notification = fakeNotif;
    (globalThis as { document: unknown }).document = { hidden: true };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn().mockResolvedValue({ showNotification }),
          ready: Promise.resolve({ showNotification }),
        },
      },
    });

    try {
      await notifyAgentEvent({
        title: '等待审批 · pocket-deck',
        body: '需要确认命令',
        kind: 'blocked',
        agentTarget: 'w1:p1',
      });

      expect(showNotification).toHaveBeenCalledTimes(1);
      expect(showNotification).toHaveBeenCalledWith(
        '等待审批 · pocket-deck',
        expect.objectContaining({
          body: '需要确认命令',
          icon: '/icon-192.png',
          requireInteraction: true,
          data: { url: '/?agent=w1%3Ap1', agentTarget: 'w1:p1' },
        }),
      );
      expect(fakeNotif).not.toHaveBeenCalled();
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
      (globalThis as { document?: unknown }).document = prevDoc;
      (globalThis as { Notification?: unknown }).Notification = prevNotif;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
  });

  it('derives distinct non-general tags for concurrent alerts without agentTarget, awaits active SW, and wires desktop onclick', async () => {
    const inactiveShow = vi.fn().mockRejectedValue(new TypeError('No active Service Worker'));
    const readyShow = vi.fn().mockResolvedValue(undefined);
    const prevWin = (globalThis as { window?: unknown }).window;
    const prevDoc = (globalThis as { document?: unknown }).document;
    const prevNotif = (globalThis as { Notification?: unknown }).Notification;
    const prevNav = (globalThis as { navigator?: unknown }).navigator;

    const focusSpy = vi.fn();
    const dispatchEventSpy = vi.fn();
    const createdNotifs: Array<{ onclick?: (() => void) | null; close: ReturnType<typeof vi.fn> }> = [];
    const FakeNotifCtor = Object.assign(
      vi.fn(function (this: { onclick?: (() => void) | null; close: ReturnType<typeof vi.fn> }) {
        this.onclick = null;
        this.close = vi.fn();
        createdNotifs.push(this);
        return this;
      }),
      { permission: 'granted' as NotificationPermission },
    );

    (globalThis as { window: unknown }).window = {
      Notification: FakeNotifCtor,
      focus: focusSpy,
      dispatchEvent: dispatchEventSpy,
      localStorage: { getItem: () => null, setItem: () => {} },
    };
    (globalThis as { Notification: unknown }).Notification = FakeNotifCtor;
    (globalThis as { document: unknown }).document = { hidden: true };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          // Registration without an active worker must fall back to serviceWorker.ready
          getRegistration: vi.fn().mockResolvedValue({ active: null, showNotification: inactiveShow }),
          ready: Promise.resolve({ active: {}, showNotification: readyShow }),
        },
      },
    });

    try {
      await notifyAgentEvent({
        title: '[节点 · GCP_Tokyo] 磁盘告急',
        body: '磁盘使用率 96%',
        kind: 'error',
      });
      await notifyAgentEvent({
        title: '[节点 · GCP_Tokyo] 内存告急',
        body: '内存使用率 97%',
        kind: 'error',
      });

      expect(inactiveShow).not.toHaveBeenCalled();
      expect(readyShow).toHaveBeenCalledTimes(2);
      const tag1 = (readyShow.mock.calls[0]?.[1] as { tag?: string } | undefined)?.tag;
      const tag2 = (readyShow.mock.calls[1]?.[1] as { tag?: string } | undefined)?.tag;
      expect(tag1).toBeTruthy();
      expect(tag2).toBeTruthy();
      expect(tag1).not.toBe('pocketdeck-error-general');
      expect(tag2).not.toBe('pocketdeck-error-general');
      expect(tag1).not.toBe(tag2);

      // Desktop fallback (no serviceWorker): attaches onclick that focuses & dispatches open-agent
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {},
      });
      await notifyAgentEvent({
        title: '[AGY · demo] 需要审批',
        body: '确认执行',
        kind: 'blocked',
        agentTarget: 'w2:p1',
      });

      expect(createdNotifs).toHaveLength(1);
      expect(typeof createdNotifs[0]!.onclick).toBe('function');
      createdNotifs[0]!.onclick!();
      expect(focusSpy).toHaveBeenCalledTimes(1);
      expect(dispatchEventSpy).toHaveBeenCalledTimes(1);
      expect(createdNotifs[0]!.close).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
      (globalThis as { document?: unknown }).document = prevDoc;
      (globalThis as { Notification?: unknown }).Notification = prevNotif;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
  });

  it('emits high-signal alerts for blocked, done, fast background reply, crashed pane, and critical disk/RAM', () => {
    const prevMap = new Map<string, TrackedAgentSnapshot>();
    const mk = (
      paneId: string,
      agentStatus: HerdrAgentInfo['agentStatus'],
      lastActivityAt?: string,
      lastPreview?: string,
    ): HerdrAgentInfo => ({
      paneId,
      workspaceId: 'w1',
      workspaceLabel: paneId === 'w1:p1' ? 'pocket-deck' : 'vla-ood',
      tabId: 't1',
      agent: 'agy',
      agentStatus,
      cwd: '/workspace/demo',
      focused: false,
      lastActivityAt,
      lastPreview,
    });

    // Initial seed emits nothing
    expect(
      evaluateHerdrNotificationEvents({
        prevMap,
        nextAgents: [
          mk('w1:p1', 'working', '2026-12-08T10:00:00Z'),
          mk('w1:p2', 'done', '2026-12-08T10:00:00Z'),
        ],
        initialized: false,
        documentHidden: false,
        activeChatPaneId: 'w1:p1',
      }),
    ).toEqual([]);

    // 1. w1:p1 finishes while user IS staring at w1:p1 -> forceWhenVisible = false
    //    w1:p3 newly appears blocked -> alerts immediately with forceWhenVisible = true
    const ev1 = evaluateHerdrNotificationEvents({
      prevMap,
      nextAgents: [
        mk('w1:p1', 'done', '2026-12-08T10:01:00Z', 'All tests pass'),
        mk('w1:p2', 'done', '2026-12-08T10:00:00Z'),
        mk('w1:p3', 'blocked', '2026-12-08T10:01:05Z', 'Approve command?'),
      ],
      initialized: true,
      documentHidden: false,
      activeChatPaneId: 'w1:p1',
    });
    expect(ev1).toHaveLength(2);
    expect(ev1[0]).toMatchObject({
      kind: 'done',
      title: '[AGY · pocket-deck] 任务完成',
      body: 'All tests pass',
      agentTarget: 'w1:p1',
      forceWhenVisible: false,
    });
    expect(ev1[1]).toMatchObject({
      kind: 'blocked',
      title: '[AGY · vla-ood] 需要审批',
      body: 'Approve command?',
      agentTarget: 'w1:p3',
      forceWhenVisible: true,
    });

    // 2. While backgrounded: w1:p2 completes a fast turn (done->done + newer mtime) AND blocked w1:p3 crashes/disappears
    const ev2 = evaluateHerdrNotificationEvents({
      prevMap,
      nextAgents: [
        mk('w1:p1', 'done', '2026-12-08T10:01:00Z'),
        mk('w1:p2', 'done', '2026-12-08T10:02:00Z', 'New reply ready'),
      ],
      initialized: true,
      documentHidden: true,
      activeChatPaneId: 'w1:p1',
    });
    expect(ev2.map((e) => `${e.kind}:${e.title}`)).toEqual([
      'done:[AGY · vla-ood] 有新回复',
      'error:[AGY · vla-ood] 异常退出',
    ]);

    // 2b. External tool structured formatting (`[source · target] reason` + cleaned summary)
    expect(
      formatExternalNotifyEvent({
        id: 7,
        timestamp: '2026-12-08T10:03:00Z',
        source: 'gpu-pool',
        title: 'P072_v12',
        reason: '任务失败',
        summary: '```bash\nOOM\n``` GPU 1 **exit 137**',
        body: '',
        level: 'error',
      }),
    ).toMatchObject({
      title: '[gpu-pool · P072_v12] 任务失败',
      body: '[代码] GPU 1 exit 137',
      kind: 'error',
      forceWhenVisible: true,
    });
    expect(
      formatStructuredNotification({
        source: 'claude',
        targetLabel: 'demo',
        reason: '需要审批',
        summary: '检查 [server.ts](file:///ws/server.ts) 改动',
      }),
    ).toEqual({
      title: '[Claude · demo] 需要审批',
      body: '检查 server.ts 改动',
    });

    // 3. Host disk/RAM critical alerts (>=95%) fire once and respect cooldown
    const cooldowns = new Map<string, number>();
    const serverInfo = {
      version: '0.3.1',
      hostname: 'box',
      platform: 'linux',
      arch: 'x64',
      defaultCwd: '/workspace',
      allowedRoot: '/workspace',
      workspaces: [],
      engines: [],
      sshHosts: [],
      tailscale: { available: false, online: false, peers: [] },
      herdr: { available: true, running: true, sessions: [], workspaces: [], agents: [], panes: [] },
      system: {
        cpuCount: 8,
        loadAvg: [1, 1, 1] as [number, number, number],
        memTotalBytes: 100,
        memUsedBytes: 96,
        diskTotalBytes: 100,
        diskUsedBytes: 97,
        uptimeSec: 1000,
        gpus: [],
        tmuxSessions: [],
      },
    };
    const a1 = evaluateSystemHealthAlerts({
      serverInfo,
      nodeLabel: 'GCP_Tokyo',
      cooldownMap: cooldowns,
      nowMs: 1_000_000,
    });
    expect(a1.map((a) => a.title)).toEqual(['[节点 · GCP_Tokyo] 磁盘告急', '[节点 · GCP_Tokyo] 内存告急']);
    // Within cooldown -> suppressed
    expect(
      evaluateSystemHealthAlerts({
        serverInfo,
        nodeLabel: 'GCP_Tokyo',
        cooldownMap: cooldowns,
        nowMs: 1_060_000,
      }),
    ).toEqual([]);
  });
});
