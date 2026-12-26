import type { AttachmentRef, ChatSession, HerdrAgentInfo } from '@pocket-deck/shared';
import { act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConversationListView,
  type ConversationListViewProps,
} from '../components/chat/ConversationListView';
import { HerdrChatView, type HerdrChatViewProps } from '../components/chat/HerdrChatView';
import { ManagedChatView, type ManagedChatViewProps } from '../components/chat/ManagedChatView';
import {
  detectModelFromTranscriptOrScreen,
  formatModelLabel,
  formatShortClock,
  getQuickModelSlugs,
  loadSelectedModels,
  MODE_OPTIONS,
  relativeTime,
  saveSelectedModels,
} from '../components/chat/types';
import type { AgentChoicePrompt } from '../lib/agent-choice';
import { CONVERSATION_GROUP_META, type ProjectGroupBucket } from '../lib/agent-groups';
import type { PocketDeckApi } from '../lib/api';
import type { TimelineItem } from '../lib/chat-reducer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  localStorage.clear();
  vi.restoreAllMocks();
});

function mount(node: React.ReactElement): {
  host: HTMLElement;
  rerender: (next: React.ReactElement) => void;
} {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return {
    host,
    rerender: (next) => {
      act(() => {
        root.render(next);
      });
    },
  };
}

function makeMockApi(): PocketDeckApi {
  return {
    getRawFileUrl: vi.fn(
      (dir: string, name: string) =>
        `https://127.0.0.1/raw?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}`,
    ),
    getCliPermissions: vi.fn(async () => ({
      engine: 'codex' as const,
      scope: 'global' as const,
      filePath: '~/.codex/rules/default.rules',
      allow: [],
      deny: [],
    })),
    addCliPermissionRule: vi.fn(async () => ({
      engine: 'codex' as const,
      scope: 'global' as const,
      filePath: '~/.codex/rules/default.rules',
      allow: [],
      deny: [],
      changed: true,
    })),
    removeCliPermissionRule: vi.fn(async () => ({
      engine: 'codex' as const,
      scope: 'global' as const,
      filePath: '~/.codex/rules/default.rules',
      allow: [],
      deny: [],
      changed: true,
    })),
  } as unknown as PocketDeckApi;
}

function makeAgent(overrides: Partial<HerdrAgentInfo> = {}): HerdrAgentInfo {
  return {
    paneId: 'w1:p1',
    workspaceId: 'w1',
    workspaceLabel: 'Codex Deck',
    tabId: 't1',
    agent: 'codex',
    agentStatus: 'idle',
    cwd: '/workspace/pocket-deck',
    focused: false,
    ...overrides,
  };
}

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 's1',
    title: 'Claude Refactor',
    engine: 'claude',
    cwd: '/workspace/pocket-deck',
    mode: 'accept-edits',
    model: 'sonnet',
    status: 'idle',
    createdAt: new Date(Date.now() - 120_000).toISOString(),
    updatedAt: new Date(Date.now() - 30_000).toISOString(),
    lastSeq: 1,
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function clickEl(el: Element | null | undefined): void {
  expect(el, 'expected element to exist before click').toBeTruthy();
  act(() => {
    (el as HTMLElement).click();
  });
}

describe('chat/types helpers', () => {
  it('exposes mode options, quick model slugs, clock formatting, and relativeTime buckets', () => {
    expect(MODE_OPTIONS.map((m) => m.id)).toEqual(['default', 'plan', 'accept-edits', 'auto']);

    expect(getQuickModelSlugs('agy')).toContain('gemini-4-neon-xhigh');
    expect(getQuickModelSlugs('claude')).toEqual(['sonnet', 'opus']);
    expect(getQuickModelSlugs('codex')).toEqual(['o3', 'gpt-5.4']);
    expect(getQuickModelSlugs('opencode')).toContain('opencode/big-pickle');
    expect(getQuickModelSlugs('pi')).toContain('openai/gpt-5.4');
    expect(getQuickModelSlugs('omp')).toContain('openai/gpt-5.4');
    expect(getQuickModelSlugs('zcode')).toContain('glm-5');
    expect(getQuickModelSlugs('shell')).toEqual([]);

    expect(formatShortClock(new Date(2026, 0, 1, 7, 5))).toBe('07:05');
    expect(formatShortClock()).toMatch(/^\d{2}:\d{2}$/);

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    expect(relativeTime('not-a-date')).toBe('');
    expect(relativeTime(new Date(now - 5_000).toISOString())).toBe('5s 前');
    expect(relativeTime(new Date(now - 5 * 60_000).toISOString())).toBe('5m 前');
    expect(relativeTime(new Date(now - 3 * 3600_000).toISOString())).toBe('3h 前');
    expect(relativeTime(new Date(now - 2 * 86400_000).toISOString())).toBe('2d 前');
  });

  it('loads and saves selected models safely across invalid JSON and storage errors', () => {
    expect(loadSelectedModels()).toEqual({});

    localStorage.setItem('pd_selected_models_v1', '[]');
    expect(loadSelectedModels()).toEqual({});

    localStorage.setItem('pd_selected_models_v1', 'null');
    expect(loadSelectedModels()).toEqual({});

    localStorage.setItem('pd_selected_models_v1', '{broken');
    expect(loadSelectedModels()).toEqual({});

    saveSelectedModels({ 'herdr:w1:p1': { id: 'gpt-5.4', label: 'GPT-5.4' } });
    expect(loadSelectedModels()).toEqual({ 'herdr:w1:p1': { id: 'gpt-5.4', label: 'GPT-5.4' } });

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    expect(() => saveSelectedModels({ a: { id: 'sonnet', label: 'Claude Sonnet' } })).not.toThrow();
  });

  it('formats preset and custom model labels and detects models from transcript or screen', () => {
    expect(formatModelLabel('sonnet', 'claude')).toBe('Claude Sonnet');
    expect(formatModelLabel('gpt-5.4', 'codex')).toBe('GPT-5.4');
    expect(formatModelLabel('gemini-4-neon-xhigh', 'agy')).toBe('Gemini 4 Neon (XHigh)');
    expect(formatModelLabel('custom-model-v9', 'codex')).toBe('custom-model-v9');

    const userOnly: TimelineItem[] = [
      { kind: 'user', seq: 1, timestamp: '2026-01-01T00:00:00Z', text: 'hi' },
    ];
    expect(detectModelFromTranscriptOrScreen(userOnly, '', 'codex')).toBeUndefined();

    const turnWithoutModel: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't0',
        startSeq: 1,
        timestamp: '2026-01-01T00:00:00Z',
        engine: 'claude',
        mode: 'default',
        steps: [],
        status: 'completed',
      },
    ];
    expect(detectModelFromTranscriptOrScreen(turnWithoutModel, 'no model here', 'claude')).toBeUndefined();

    const withUsageModel: TimelineItem[] = [
      ...userOnly,
      {
        kind: 'turn',
        turnId: 't1',
        startSeq: 2,
        timestamp: '2026-01-01T00:00:01Z',
        engine: 'claude',
        mode: 'default',
        steps: [],
        status: 'completed',
        model: 'opus',
        usage: { model: 'sonnet' },
      },
    ];
    expect(detectModelFromTranscriptOrScreen(withUsageModel, 'model: haiku', 'claude')).toEqual({
      id: 'sonnet',
      label: 'Claude Sonnet',
    });

    const withTurnModelOnly: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't2',
        startSeq: 3,
        timestamp: '2026-01-01T00:00:02Z',
        engine: 'codex',
        mode: 'default',
        steps: [],
        status: 'completed',
        model: 'gpt-5.4',
      },
    ];
    expect(detectModelFromTranscriptOrScreen(withTurnModelOnly, undefined, 'codex')).toEqual({
      id: 'gpt-5.4',
      label: 'GPT-5.4',
    });

    // Screen fallback with ANSI codes and box borders
    expect(
      detectModelFromTranscriptOrScreen([], '\x1B[32m│ model: gpt-5.3-codex │\x1B[0m\r\n', 'codex'),
    ).toEqual({
      id: 'gpt-5.3-codex',
      label: 'GPT-5.3 Codex',
    });
  });
});

describe('ConversationListView', () => {
  function baseProps(overrides: Partial<ConversationListViewProps> = {}): ConversationListViewProps {
    return {
      herdrStatus: {
        available: true,
        running: true,
        sessions: [],
        workspaces: [],
        panes: [],
        agents: [],
      },
      liveAgents: [],
      searchedLiveAgents: [],
      agentGroupCounts: [],
      effectiveAgentFilter: 'all',
      groupedLiveAgents: [],
      projectGroupedLiveAgents: [],
      agentGroupBy: 'status',
      agentSearchOpen: false,
      agentQuery: '',
      collapsedGroups: {},
      draftMap: {},
      viewedAtMap: {},
      sessions: [],
      sessionsLoading: false,
      filteredSessions: [],
      groupedManagedSessions: [],
      managedOpen: false,
      sessionQuery: '',
      confirmDeleteId: null,
      onMarkAgentRead: vi.fn(),
      onToggleAgentSearch: vi.fn(),
      onChangeAgentQuery: vi.fn(),
      onCloseAgentSearch: vi.fn(),
      onOpenQuickChat: vi.fn(),
      onOpenNew: vi.fn(),
      onChangeAgentGroupBy: vi.fn(),
      onChangeAgentGroupFilter: vi.fn(),
      onToggleGroupCollapsed: vi.fn(),
      onOpenHerdrAgent: vi.fn(),
      onToggleManagedOpen: vi.fn(),
      onChangeSessionQuery: vi.fn(),
      onOpenImportDrawer: vi.fn(),
      onOpenManagedSession: vi.fn(),
      onRequestDeleteSession: vi.fn(),
      onConfirmDeleteSession: vi.fn(),
      ...overrides,
    };
  }

  it('renders empty status and project views, toggles search/new/quick-chat/groupBy', () => {
    const onOpenQuickChat = vi.fn();
    const props = baseProps({ herdrStatus: null, onOpenQuickChat: undefined });
    const { host, rerender } = mount(createElement(ConversationListView, props));
    expect(host.textContent).toContain('暂无运行中的 Agent');

    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('新建')));
    expect(props.onOpenNew).toHaveBeenCalledTimes(1);

    // Search open with query and empty status result
    rerender(
      createElement(
        ConversationListView,
        baseProps({
          agentSearchOpen: true,
          agentQuery: 'nomatch',
          onOpenQuickChat,
          onChangeAgentQuery: props.onChangeAgentQuery,
          onCloseAgentSearch: props.onCloseAgentSearch,
        }),
      ),
    );
    expect(host.textContent).toContain('未找到匹配的 Agent');
    const searchInput = host.querySelector('input[type="search"]') as HTMLInputElement;
    act(() => {
      setInputValue(searchInput, 'codex');
    });
    expect(props.onChangeAgentQuery).toHaveBeenCalledWith('codex');
    clickEl(host.querySelector('button[aria-label="关闭筛选"]'));
    expect(props.onCloseAgentSearch).toHaveBeenCalledTimes(1);
    clickEl(host.querySelector('button[aria-label="随口聊聊"]'));
    expect(onOpenQuickChat).toHaveBeenCalledTimes(1);

    // Empty project mode with and without query
    rerender(createElement(ConversationListView, baseProps({ agentGroupBy: 'project' })));
    expect(host.textContent).toContain('暂无运行中的 Agent');
    rerender(createElement(ConversationListView, baseProps({ agentGroupBy: 'project', agentQuery: 'xyz' })));
    expect(host.textContent).toContain('未找到匹配的 Agent');
  });

  it('renders status-grouped live agents with filter chips, search icon, drafts, tools, and quick-review', () => {
    const nowIso = new Date().toISOString();
    const blockedWithTool = makeAgent({
      paneId: 'w1:p1',
      workspaceLabel: '',
      agent: 'claude',
      agentStatus: 'blocked',
      activeTool: 'Bash',
      lastActivityAt: nowIso,
    });
    const blockedNoTool = makeAgent({
      paneId: 'w1:p2',
      workspaceLabel: 'Blocked Two',
      agent: 'codex',
      agentStatus: 'blocked',
    });
    const workingKnownVerb = makeAgent({
      paneId: 'w1:p3',
      workspaceLabel: 'Working Edit',
      agent: 'codex',
      agentStatus: 'working',
      activeTool: 'run_command',
    });
    const workingRawVerb = makeAgent({
      paneId: 'w1:p4',
      workspaceLabel: 'Working Raw',
      agent: 'agy',
      agentStatus: 'working',
      activeTool: 'custom_mystery_tool',
    });
    const doneAgent = makeAgent({
      paneId: 'w1:p5',
      workspaceLabel: 'Done Claude',
      agent: 'claude',
      agentStatus: 'done',
      lastPreview: 'All tests passed',
      lastActivityAt: nowIso,
    });
    const idleAgent = makeAgent({
      paneId: 'w1:p6',
      workspaceLabel: 'Idle Fallback',
      agent: 'codex',
      agentStatus: 'idle',
    });
    const all = [blockedWithTool, blockedNoTool, workingKnownVerb, workingRawVerb, doneAgent, idleAgent];

    const onChangeAgentGroupBy = vi.fn();
    const onChangeAgentGroupFilter = vi.fn();
    const onToggleGroupCollapsed = vi.fn();
    const onMarkAgentRead = vi.fn();
    const onOpenHerdrAgent = vi.fn();
    const onToggleAgentSearch = vi.fn();

    const { host, rerender } = mount(
      createElement(
        ConversationListView,
        baseProps({
          liveAgents: all,
          searchedLiveAgents: all,
          agentGroupCounts: [
            { meta: CONVERSATION_GROUP_META.blocked, count: 2 },
            { meta: CONVERSATION_GROUP_META.working, count: 2 },
            { meta: CONVERSATION_GROUP_META.done, count: 1 },
            { meta: CONVERSATION_GROUP_META.idle, count: 1 },
          ],
          groupedLiveAgents: [
            { meta: CONVERSATION_GROUP_META.blocked, items: [blockedWithTool, blockedNoTool] },
            { meta: CONVERSATION_GROUP_META.working, items: [workingKnownVerb, workingRawVerb] },
            { meta: CONVERSATION_GROUP_META.done, items: [doneAgent] },
            { meta: CONVERSATION_GROUP_META.idle, items: [idleAgent] },
          ],
          draftMap: { 'herdr:w1:p5': 'follow up' },
          agentSearchOpen: true,
          collapsedGroups: { 'herdr:working': true },
          onChangeAgentGroupBy,
          onChangeAgentGroupFilter,
          onToggleGroupCollapsed,
          onMarkAgentRead,
          onOpenHerdrAgent,
          onToggleAgentSearch,
        }),
      ),
    );

    expect(host.textContent).toContain('等待审批');
    expect(host.textContent).toContain('草稿');
    expect(host.textContent).toContain('All tests passed');
    expect(host.textContent).toContain('w1:p1');
    expect(host.textContent).not.toContain('Working Edit'); // collapsed working group
    expect(host.textContent).not.toContain('Idle Fallback'); // default collapsed idle

    // Toggle search, groupBy, filter chips, collapse header, open agent, mark read
    clickEl(host.querySelector('button[aria-label="筛选 Agent"]'));
    expect(onToggleAgentSearch).toHaveBeenCalledTimes(1);

    const btns = Array.from(host.querySelectorAll('button'));
    clickEl(btns.find((b) => b.textContent?.trim() === '按状态'));
    clickEl(btns.find((b) => b.textContent?.trim() === '按项目'));
    expect(onChangeAgentGroupBy).toHaveBeenNthCalledWith(1, 'status');
    expect(onChangeAgentGroupBy).toHaveBeenNthCalledWith(2, 'project');

    clickEl(btns.find((b) => b.textContent?.startsWith('全部')));
    clickEl(btns.find((b) => b.textContent?.startsWith('待审批')));
    expect(onChangeAgentGroupFilter).toHaveBeenCalledWith('all');
    expect(onChangeAgentGroupFilter).toHaveBeenCalledWith('blocked');

    clickEl(btns.find((b) => b.textContent?.includes('正在工作')));
    expect(onToggleGroupCollapsed).toHaveBeenCalledWith('herdr:working');

    clickEl(btns.find((b) => b.textContent?.includes('Done Claude')));
    expect(onOpenHerdrAgent).toHaveBeenCalledWith('w1:p5');

    clickEl(host.querySelector('button[aria-label="将 Done Claude 标为已阅并移至待命"]'));
    expect(onMarkAgentRead).toHaveBeenCalledWith(doneAgent);

    // Re-render with working expanded, idle expanded, done fallback aria-label without workspaceLabel, and selected filter chip
    const doneNoLabel = makeAgent({
      paneId: 'w1:p7',
      workspaceLabel: '',
      agent: 'codex',
      agentStatus: 'done',
      lastActivityAt: nowIso,
    });
    rerender(
      createElement(
        ConversationListView,
        baseProps({
          liveAgents: [...all, doneNoLabel],
          searchedLiveAgents: [...all, doneNoLabel],
          effectiveAgentFilter: 'blocked',
          agentGroupCounts: [
            { meta: CONVERSATION_GROUP_META.blocked, count: 2 },
            { meta: CONVERSATION_GROUP_META.done, count: 2 },
          ],
          groupedLiveAgents: [
            { meta: CONVERSATION_GROUP_META.working, items: [workingKnownVerb, workingRawVerb] },
            { meta: CONVERSATION_GROUP_META.done, items: [doneNoLabel] },
            { meta: CONVERSATION_GROUP_META.idle, items: [idleAgent] },
          ],
          collapsedGroups: { 'herdr:working': false, 'herdr:idle': false },
          onChangeAgentGroupFilter,
        }),
      ),
    );
    expect(host.textContent).toContain('Working Edit');
    expect(host.textContent).toContain('run_command');
    expect(host.textContent).toContain('custom_mystery_tool');
    expect(host.textContent).toContain('w1:p6 · /workspace/pocket-deck');
    expect(host.querySelector('button[aria-label="将 w1:p7 标为已阅并移至待命"]')).toBeTruthy();

    // Clicking active filter toggles back to 'all'
    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.startsWith('待审批')));
    expect(onChangeAgentGroupFilter).toHaveBeenCalledWith('all');
  });

  it('renders project-grouped live agents across blocked, working, idle, collapsed, and unreadDone states', () => {
    const nowIso = new Date().toISOString();
    const blockedAgent = makeAgent({ paneId: 'p1', agent: 'claude', agentStatus: 'blocked' });
    const workingAgent = makeAgent({ paneId: 'p2', agent: 'codex', agentStatus: 'working' });
    const doneAgent = makeAgent({
      paneId: 'p3',
      agent: 'claude',
      agentStatus: 'done',
      lastActivityAt: nowIso,
    });
    const buckets: ProjectGroupBucket[] = [
      {
        projectKey: '/workspace/a',
        label: 'proj-a',
        shortPath: '/workspace/a',
        hasBlocked: true,
        hasWorking: false,
        items: [blockedAgent],
      },
      {
        projectKey: '/workspace/b',
        label: 'proj-b',
        shortPath: '/workspace/b',
        hasBlocked: false,
        hasWorking: true,
        items: [workingAgent],
      },
      {
        projectKey: '/workspace/c',
        label: 'proj-c',
        shortPath: '/workspace/c',
        hasBlocked: false,
        hasWorking: false,
        items: [doneAgent],
      },
    ];
    const onToggleGroupCollapsed = vi.fn();
    const { host, rerender } = mount(
      createElement(
        ConversationListView,
        baseProps({
          agentGroupBy: 'project',
          liveAgents: [blockedAgent, workingAgent, doneAgent],
          searchedLiveAgents: [blockedAgent, workingAgent, doneAgent],
          projectGroupedLiveAgents: buckets,
          collapsedGroups: { 'proj:/workspace/c': true },
          onToggleGroupCollapsed,
        }),
      ),
    );
    expect(host.textContent).toContain('proj-a');
    expect(host.textContent).toContain('proj-b');
    expect(host.textContent).toContain('proj-c');
    expect(host.textContent).not.toContain('新完成'); // proj-c collapsed

    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('proj-c')));
    expect(onToggleGroupCollapsed).toHaveBeenCalledWith('proj:/workspace/c');

    // Expanded project with working filter (non-collapsible header branch) + unreadDone badge
    rerender(
      createElement(
        ConversationListView,
        baseProps({
          agentGroupBy: 'project',
          effectiveAgentFilter: 'working',
          liveAgents: [blockedAgent, workingAgent, doneAgent],
          searchedLiveAgents: [blockedAgent, workingAgent, doneAgent],
          projectGroupedLiveAgents: buckets,
          collapsedGroups: {},
        }),
      ),
    );
    expect(host.textContent).toContain('新完成');
  });

  it('renders managed sessions drawer across loading, empty, search, grouping, draft, and delete confirm states', () => {
    const onToggleManagedOpen = vi.fn();
    const onChangeSessionQuery = vi.fn();
    const onOpenImportDrawer = vi.fn();
    const onOpenManagedSession = vi.fn();
    const onRequestDeleteSession = vi.fn();
    const onConfirmDeleteSession = vi.fn();
    const onToggleGroupCollapsed = vi.fn();

    const sRun = makeSession({
      id: 's-run',
      title: 'Running Codex',
      engine: 'codex',
      model: 'gpt-5.4',
      status: 'running',
    });
    const sDone = makeSession({
      id: 's-done',
      title: 'Done Shell',
      engine: 'shell',
      model: undefined,
      status: 'idle',
    });

    const { host, rerender } = mount(
      createElement(
        ConversationListView,
        baseProps({
          managedOpen: true,
          sessionsLoading: true,
          onToggleManagedOpen,
          onOpenImportDrawer,
        }),
      ),
    );
    expect(host.textContent).toContain('加载中…');
    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('历史会话')));
    expect(onToggleManagedOpen).toHaveBeenCalledTimes(1);
    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('导入历史')));
    expect(onOpenImportDrawer).toHaveBeenCalledTimes(1);

    // Empty with no sessions
    rerender(createElement(ConversationListView, baseProps({ managedOpen: true })));
    expect(host.textContent).toContain('暂无历史会话');

    // Empty filtered with sessions
    rerender(
      createElement(
        ConversationListView,
        baseProps({
          managedOpen: true,
          sessions: [sRun],
          filteredSessions: [],
          sessionQuery: 'nope',
          onChangeSessionQuery,
        }),
      ),
    );
    expect(host.textContent).toContain('未找到匹配的会话');
    act(() => {
      setInputValue(host.querySelector('input[type="search"]') as HTMLInputElement, 'codex');
    });
    expect(onChangeSessionQuery).toHaveBeenCalledWith('codex');

    // Multiple groups with model pill, draft badge, collapsed and expanded, delete trigger
    rerender(
      createElement(
        ConversationListView,
        baseProps({
          managedOpen: true,
          sessions: [sRun, sDone],
          filteredSessions: [sRun, sDone],
          groupedManagedSessions: [
            { meta: CONVERSATION_GROUP_META.working, items: [sRun] },
            { meta: CONVERSATION_GROUP_META.done, items: [sDone] },
          ],
          draftMap: { 'session:s-run': 'next step' },
          collapsedGroups: { 'managed:done': true },
          onToggleGroupCollapsed,
          onOpenManagedSession,
          onRequestDeleteSession,
        }),
      ),
    );
    expect(host.textContent).toContain('Running Codex');
    expect(host.textContent).toContain('gpt-5.4');
    expect(host.textContent).toContain('草稿');
    expect(host.textContent).not.toContain('Done Shell');

    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('正在工作')));
    expect(onToggleGroupCollapsed).toHaveBeenCalledWith('managed:working');
    clickEl(
      Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Running Codex')),
    );
    expect(onOpenManagedSession).toHaveBeenCalledWith('s-run');
    clickEl(host.querySelector('button[aria-label="删除对话"]'));
    expect(onRequestDeleteSession).toHaveBeenCalledWith('s-run');

    // Single done group (no header), confirmDeleteId active -> confirm & cancel buttons
    rerender(
      createElement(
        ConversationListView,
        baseProps({
          managedOpen: true,
          sessions: [sDone],
          filteredSessions: [sDone],
          groupedManagedSessions: [{ meta: CONVERSATION_GROUP_META.done, items: [sDone] }],
          confirmDeleteId: 's-done',
          onConfirmDeleteSession,
          onRequestDeleteSession,
        }),
      ),
    );
    expect(host.textContent).toContain('Done Shell');
    const delBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '删除');
    clickEl(delBtn);
    expect(onConfirmDeleteSession).toHaveBeenCalledWith('s-done');
    const cancelBtn = delBtn?.nextElementSibling as HTMLButtonElement | null;
    clickEl(cancelBtn);
    expect(onRequestDeleteSession).toHaveBeenCalledWith(null);
  });
});

describe('ManagedChatView', () => {
  function baseProps(overrides: Partial<ManagedChatViewProps> = {}): ManagedChatViewProps {
    return {
      api: makeMockApi(),
      session: makeSession(),
      wsState: 'connected',
      timelineItems: [],
      notices: [],
      onDismissNotice: vi.fn(),
      scrollContainerRef: createRef<HTMLDivElement>(),
      stickToBottom: true,
      onScroll: vi.fn(),
      onTouchStart: vi.fn(),
      onTouchMove: vi.fn(),
      onTouchEnd: vi.fn(),
      onWheel: vi.fn(),
      onScrollToBottom: vi.fn(),
      promptText: '',
      setPromptText: vi.fn(),
      attachments: [],
      attachmentPreviews: {},
      removeAttachment: vi.fn(),
      uploadingCount: 0,
      sending: false,
      composerError: null,
      textareaRef: createRef<HTMLTextAreaElement>(),
      fileInputRef: createRef<HTMLInputElement>(),
      onFileChange: vi.fn(),
      onUploadFiles: vi.fn(),
      onSelectSlashCommand: vi.fn(),
      onSend: vi.fn(),
      onAbort: vi.fn(),
      toolsSheetOpen: false,
      toolsSheetView: 'main',
      onOpenTools: vi.fn(),
      onCloseTools: vi.fn(),
      onRunClear: vi.fn(),
      onSwitchManagedMode: vi.fn(),
      onToast: vi.fn(),
      sessionSettingsOpen: false,
      editSessionMode: 'accept-edits',
      editSessionModel: 'sonnet',
      savingSessionSettings: false,
      onOpenSettings: vi.fn(),
      onChangeEditSessionMode: vi.fn(),
      onChangeEditSessionModel: vi.fn(),
      onSaveSessionSettings: vi.fn(),
      onCloseSessionSettings: vi.fn(),
      onBack: vi.fn(),
      onHandoffTmux: vi.fn(),
      onOpenFileRef: vi.fn(),
      ...overrides,
    };
  }

  it('renders loading, connected, running, shell, and image resolution branches', async () => {
    const api = makeMockApi();
    const { host, rerender } = mount(
      createElement(
        ManagedChatView,
        baseProps({
          api,
          session: null,
          wsState: 'connecting',
          timelineItems: [],
        }),
      ),
    );
    expect(host.textContent).toContain('会话加载中…');
    expect(host.textContent).toContain('加载对话中…');

    const codexSession = makeSession({
      engine: 'codex',
      model: undefined,
      mode: 'plan',
      status: 'running',
    });
    const onOpenSettings = vi.fn();
    const onOpenTools = vi.fn();
    const onHandoffTmux = vi.fn();
    const onBack = vi.fn();
    const fileInputRef = createRef<HTMLInputElement>();

    const imgItems: TimelineItem[] = [
      {
        kind: 'user',
        seq: 1,
        timestamp: '2026-01-01T00:00:00Z',
        text: 'look',
        attachments: [
          { name: 'a.png', path: '/workspace/a.png', mimeType: 'image/png', sizeBytes: 12 },
          { name: 'rel.png', path: 'relative.png', mimeType: 'image/png', sizeBytes: 12 },
          { name: 'root.png', path: '/root.png', mimeType: 'image/png', sizeBytes: 12 },
        ],
      },
    ];

    await act(async () => {
      rerender(
        createElement(
          ManagedChatView,
          baseProps({
            api,
            session: codexSession,
            wsState: 'connected',
            timelineItems: imgItems,
            stickToBottom: false,
            toolsSheetOpen: true,
            fileInputRef,
            onOpenSettings,
            onOpenTools,
            onHandoffTmux,
            onBack,
          }),
        ),
      );
      await Promise.resolve();
    });

    expect(api.getRawFileUrl).toHaveBeenCalledWith('/workspace', 'a.png');
    expect(host.textContent).toContain('codex');
    expect(host.textContent).toContain('plan');

    clickEl(host.querySelector('button[aria-label="返回列表"]'));
    expect(onBack).toHaveBeenCalledTimes(1);
    clickEl(host.querySelector('button[title="点击切换模型或权限模式"]'));
    expect(onOpenSettings).toHaveBeenCalledWith(codexSession);
    clickEl(host.querySelector('button[title="点击切换执行模式"]'));
    expect(onOpenTools).toHaveBeenCalledWith('main');
    clickEl(host.querySelector('button[title="切换到终端视图"]'));
    expect(onHandoffTmux).toHaveBeenCalledTimes(1);

    // Trigger file picker callback through ComposerBar button
    const inputSpy = vi.spyOn(fileInputRef.current!, 'click').mockImplementation(() => {});
    clickEl(host.querySelector('button[aria-label="上传图片或文件"]'));
    expect(inputSpy).toHaveBeenCalledTimes(1);

    // Also exercise tools sheet "switch model" callback and shell session hiding model/mode badges
    const switchModelCard = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('切换模型'),
    );
    clickEl(switchModelCard);
    expect(onOpenSettings).toHaveBeenCalledTimes(2);

    // Connected & idle session (ok dot) + ComposerBar tools trigger
    rerender(
      createElement(
        ManagedChatView,
        baseProps({
          api,
          session: makeSession({ engine: 'claude', model: 'sonnet', status: 'idle' }),
          wsState: 'connected',
          timelineItems: [],
          onOpenTools,
        }),
      ),
    );
    clickEl(host.querySelector('button[aria-label="快捷工具"]'));
    expect(onOpenTools).toHaveBeenCalledWith('main');

    rerender(
      createElement(
        ManagedChatView,
        baseProps({
          api,
          session: makeSession({ engine: 'shell', model: undefined, status: 'idle' }),
          wsState: 'reconnecting',
          timelineItems: [],
        }),
      ),
    );
    expect(host.querySelector('button[title="点击切换模型或权限模式"]')).toBeNull();
  });
});

describe('HerdrChatView', () => {
  function baseProps(overrides: Partial<HerdrChatViewProps> = {}): HerdrChatViewProps {
    return {
      api: makeMockApi(),
      target: 'w1:p1',
      agent: makeAgent(),
      items: [],
      loading: false,
      notices: [],
      onDismissNotice: vi.fn(),
      activeCwdDirtyCount: null,
      scrollContainerRef: createRef<HTMLDivElement>(),
      stickToBottom: true,
      onScroll: vi.fn(),
      onTouchStart: vi.fn(),
      onTouchMove: vi.fn(),
      onTouchEnd: vi.fn(),
      onWheel: vi.fn(),
      onScrollToBottom: vi.fn(),
      promptText: '',
      setPromptText: vi.fn(),
      attachments: [],
      attachmentPreviews: {},
      removeAttachment: vi.fn(),
      uploadingCount: 0,
      sending: false,
      composerError: null,
      textareaRef: createRef<HTMLTextAreaElement>(),
      fileInputRef: createRef<HTMLInputElement>(),
      onFileChange: vi.fn(),
      onUploadFiles: vi.fn(),
      onSelectSlashCommand: vi.fn(),
      onSend: vi.fn(),
      onInterrupt: vi.fn(),
      toolsSheetOpen: false,
      toolsSheetView: 'main',
      onOpenTools: vi.fn(),
      onCloseTools: vi.fn(),
      onRunCompact: vi.fn(),
      onRunClear: vi.fn(),
      onToast: vi.fn(),
      modelPickerOpen: false,
      switchingModelId: null,
      customModelInput: '',
      onOpenModelPicker: vi.fn(),
      onChangeCustomModelInput: vi.fn(),
      onSelectModel: vi.fn(),
      onCloseModelPicker: vi.fn(),
      activeChoicePrompt: null,
      choiceModalOpen: false,
      choiceSubmitting: false,
      interactiveMenuActive: false,
      onReopenChoiceModal: vi.fn(),
      onChoiceSelectKeys: vi.fn(async () => {}),
      onChoiceStepKey: vi.fn(async () => {}),
      onRefreshChoiceScreen: vi.fn(async () => {}),
      onChoiceSubmitCustomText: vi.fn(async () => {}),
      onChoiceCancel: vi.fn(async () => {}),
      onChoiceDismiss: vi.fn(),
      onChoiceOpenTerminal: vi.fn(),
      onBack: vi.fn(),
      onQuickKeys: vi.fn(),
      onOpenWorkspace: vi.fn(),
      onOpenFileRef: vi.fn(),
      onOpenTerminal: vi.fn(),
      ...overrides,
    };
  }

  it('renders loading, empty, timeline items, dirty badge, screen preview, and quick keys', () => {
    const api = makeMockApi();
    const onOpenWorkspace = vi.fn();
    const onQuickKeys = vi.fn();
    const onOpenTools = vi.fn();
    const fileInputRef = createRef<HTMLInputElement>();

    const { host, rerender } = mount(
      createElement(HerdrChatView, baseProps({ api, agent: undefined, loading: true })),
    );
    expect(host.textContent).toContain('加载对话中…');
    expect(host.textContent).toContain('agent');

    // Empty idle without queued messages
    rerender(createElement(HerdrChatView, baseProps({ api, agent: makeAgent({ agentStatus: 'idle' }) })));
    expect(host.textContent).toContain('暂无记录');

    // Formatted terminal screen preview (ANSI, wide leading padding, box lines, long borders, >40 lines)
    const manyLines = [
      '\x1B[31m╭────────────────────╮\x1B[0m',
      '               │ wide line          │',
      '   ',
      '───────────',
      '████████',
      ...Array.from({ length: 45 }, (_, i) => `line ${i}`),
      '',
      '╰────────────────────╯',
    ].join('\n');
    rerender(
      createElement(
        HerdrChatView,
        baseProps({
          api,
          agent: makeAgent({ agentStatus: 'blocked', workspaceLabel: '' }),
          currentSelectedModel: { id: 'gpt-5.4', label: 'GPT-5.4' },
          activeCwdDirtyCount: 3,
          screenText: manyLines,
          fileInputRef,
          onOpenWorkspace,
          onQuickKeys,
          onOpenTools,
        }),
      ),
    );
    expect(host.textContent).toContain('GPT-5.4');
    expect(host.textContent).toContain('3');
    expect(host.textContent).toContain('line 44');
    expect(host.textContent).not.toContain('line 0\n');
    expect(host.textContent).toContain('实时终端输出 · codex');

    clickEl(host.querySelector('button[aria-label="查看 Git Diff"]'));
    expect(onOpenWorkspace).toHaveBeenCalledWith('/workspace/pocket-deck');
    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Ctrl+C'));
    expect(onQuickKeys).toHaveBeenCalledWith(['ctrl+c']);
    clickEl(host.querySelector('button[aria-label="快捷工具"]'));
    expect(onOpenTools).toHaveBeenCalledWith('main');
    const spy = vi.spyOn(fileInputRef.current!, 'click').mockImplementation(() => {});
    clickEl(host.querySelector('button[aria-label="上传图片或文件"]'));
    expect(spy).toHaveBeenCalledTimes(1);

    // Working state with timeline items, no quickKeys screen, no dirty count badge
    rerender(
      createElement(
        HerdrChatView,
        baseProps({
          api,
          agent: makeAgent({ agentStatus: 'working', agent: 'claude' }),
          activeCwdDirtyCount: 0,
          items: [
            {
              kind: 'user',
              seq: 1,
              timestamp: '2026-01-01T00:00:00Z',
              text: 'hello claude',
              attachments: [
                { name: 'ok.png', path: '/workspace/ok.png', mimeType: 'image/png', sizeBytes: 10 },
                { name: 'rel.png', path: 'rel.png', mimeType: 'image/png', sizeBytes: 10 },
                { name: 'root.png', path: '/root.png', mimeType: 'image/png', sizeBytes: 10 },
              ],
            },
          ],
          onQuickKeys: undefined,
        }),
      ),
    );
    expect(host.textContent).toContain('hello claude');
    expect(host.textContent).toContain('正在执行…');

    // Screen preview fallback when agent is undefined and onQuickKeys omitted
    rerender(
      createElement(
        HerdrChatView,
        baseProps({
          api,
          agent: undefined,
          screenText: 'Output line',
          onQuickKeys: undefined,
        }),
      ),
    );
    expect(host.textContent).toContain('实时终端输出 · agent');
    expect(host.querySelector('pre')?.textContent).toBe('Output line');
  });

  it('renders queued bubbles (sending/queued/failed, image/file attachments, error fallback) and choice reopen bars', () => {
    const api = makeMockApi();
    const onRetry = vi.fn();
    const onRemove = vi.fn();
    const onRecall = vi.fn();
    const onOpenFileRef = vi.fn();
    const onReopenChoiceModal = vi.fn();

    const imgWithUrl: AttachmentRef = {
      name: 'shot.png',
      path: '/workspace/shot.png',
      mimeType: 'image/png',
      sizeBytes: 100,
    };
    const imgNoUrl: AttachmentRef = {
      name: 'bad.jpg',
      path: '',
      mimeType: 'application/octet-stream',
      sizeBytes: 100,
    };
    const docWithName: AttachmentRef = {
      name: 'notes.md',
      path: '/workspace/notes.md',
      mimeType: 'text/markdown',
      sizeBytes: 50,
    };
    const docNoName: AttachmentRef = {
      name: '',
      path: '',
      mimeType: 'text/plain',
      sizeBytes: 10,
    };

    const choicePrompt: AgentChoicePrompt = {
      signature: 'sig-1',
      source: 'screen',
      kind: 'approval',
      title: 'Approve command?',
      contextLines: [],
      options: [
        { id: 'o1', index: 0, label: 'Yes', keys: ['enter'] },
        { id: 'o2', index: 1, label: 'No', keys: ['esc'] },
      ],
      multiSelect: false,
      cursorIndex: 0,
    };

    const { host, rerender } = mount(
      createElement(
        HerdrChatView,
        baseProps({
          api,
          queuedMessages: [
            {
              id: 'q1',
              paneId: 'w1:p1',
              text: 'queued text',
              attachments: [imgWithUrl, imgNoUrl, docWithName, docNoName],
              createdAt: 1,
              baseUserSeq: 0,
              status: 'queued',
            },
            {
              id: 'q2',
              paneId: 'w1:p1',
              text: '   ',
              attachments: [imgWithUrl],
              createdAt: 2,
              baseUserSeq: 0,
              status: 'sending',
            },
            {
              id: 'q3',
              paneId: 'w1:p1',
              text: '',
              attachments: [docNoName],
              createdAt: 3,
              baseUserSeq: 0,
              status: 'failed',
            },
            {
              id: 'q4',
              paneId: 'w1:p1',
              text: 'err text',
              createdAt: 4,
              baseUserSeq: 0,
              status: 'failed',
              error: 'pane closed',
            },
          ],
          activeChoicePrompt: choicePrompt,
          choiceModalOpen: false,
          agent: makeAgent({ agentStatus: 'blocked' }),
          onRetryQueuedMessage: onRetry,
          onRemoveQueuedMessage: onRemove,
          onRecallQueuedMessage: onRecall,
          onOpenFileRef,
          onReopenChoiceModal,
        }),
      ),
    );

    expect(host.textContent).toContain('queued text');
    expect(host.textContent).toContain('发送中…');
    expect(host.textContent).toContain('已排队');
    expect(host.textContent).toContain('发送失败');
    expect(host.textContent).toContain('pane closed');
    expect(host.textContent).toContain('notes.md');
    expect(host.textContent).toContain('文件');
    expect(host.querySelector('span[aria-label="bad.jpg"]')).toBeTruthy();

    // Open image button calls onOpenFileRef; image onError falls back to placeholder icon
    const imgBtn = host.querySelector('button[aria-label="shot.png"]');
    clickEl(imgBtn);
    expect(onOpenFileRef).toHaveBeenCalledWith('/workspace/shot.png');
    const imgEl = host.querySelector('img');
    expect(imgEl).toBeTruthy();
    act(() => {
      imgEl!.dispatchEvent(new Event('error'));
    });
    expect(host.querySelector('span[aria-label="shot.png"]')).toBeTruthy();

    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '撤回编辑'));
    expect(onRecall).toHaveBeenCalledWith('q1');
    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '重试'));
    expect(onRetry).toHaveBeenCalledWith('q3');
    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '移除'));
    expect(onRemove).toHaveBeenCalledWith('q3');

    // Choice reopen bar (blocked)
    clickEl(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '去选择'));
    expect(onReopenChoiceModal).toHaveBeenCalledTimes(1);

    // Non-blocked choice reopen bar + image attachment without onOpenFileRef + nameless image attachment with URL
    const namelessImg: AttachmentRef = {
      name: '',
      path: '/workspace/unnamed.png',
      mimeType: 'image/png',
      sizeBytes: 10,
    };
    const namelessNoPathImg: AttachmentRef = {
      name: '',
      path: '',
      mimeType: 'image/png',
      sizeBytes: 10,
    };
    rerender(
      createElement(
        HerdrChatView,
        baseProps({
          api,
          agent: makeAgent({ agentStatus: 'idle' }),
          queuedMessages: [
            {
              id: 'q5',
              paneId: 'w1:p1',
              text: '',
              attachments: [namelessImg, namelessNoPathImg],
              createdAt: 5,
              baseUserSeq: 0,
              status: 'queued',
            },
          ],
          activeChoicePrompt: choicePrompt,
          choiceModalOpen: false,
          onOpenFileRef: undefined,
          onRecallQueuedMessage: undefined,
          onRetryQueuedMessage: undefined,
          onRemoveQueuedMessage: undefined,
        }),
      ),
    );
    expect(host.querySelector('img')).toBeTruthy();
    expect(host.querySelector('button[aria-label="查看附件"]')).toBeNull();

    // Nameless image WITH onOpenFileRef uses fallback aria-label '查看附件'
    rerender(
      createElement(
        HerdrChatView,
        baseProps({
          api,
          agent: makeAgent({ agentStatus: 'idle' }),
          queuedMessages: [
            {
              id: 'q6',
              paneId: 'w1:p1',
              text: '',
              attachments: [namelessImg],
              createdAt: 6,
              baseUserSeq: 0,
              status: 'queued',
            },
          ],
          onOpenFileRef,
        }),
      ),
    );
    expect(host.querySelector('button[aria-label="查看附件"]')).toBeTruthy();
    expect(api.getRawFileUrl).toHaveBeenCalledWith('/workspace', 'unnamed.png');
  });
});
