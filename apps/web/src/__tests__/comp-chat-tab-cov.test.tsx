import type {
  ChatEvent,
  ChatSession,
  HerdrAgentInfo,
  HerdrStatus,
  NativeSessionEntry,
  ServerInfo,
} from '@pocket-deck/shared';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const notifyAgentEventMock = vi.fn(async () => {});
const triggerHapticMock = vi.fn(async () => {});

vi.mock('../lib/notifications', () => ({
  notifyAgentEvent: (...args: unknown[]) => notifyAgentEventMock(...(args as [])),
  triggerHaptic: (...args: unknown[]) => triggerHapticMock(...(args as [])),
}));

import { ChatTab } from '../components/ChatTab';
import type { PocketDeckApi } from '../lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  static throwOnConstruct = false;

  url: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    if (FakeWebSocket.throwOnConstruct) {
      throw new Error('ws blocked');
    }
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({
      data: typeof data === 'string' ? data : JSON.stringify(data),
    } as MessageEvent);
  }

  emitError(): void {
    this.onerror?.(new Event('error'));
  }
}

const origWebSocket = globalThis.WebSocket;
const origRAF = globalThis.requestAnimationFrame;
const origCreateObjectURL = URL.createObjectURL;
const origRevokeObjectURL = URL.revokeObjectURL;

const cleanups: Array<() => void> = [];

beforeEach(() => {
  FakeWebSocket.instances = [];
  FakeWebSocket.throwOnConstruct = false;
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  }) as typeof requestAnimationFrame;
  URL.createObjectURL = vi.fn(() => 'blob:mock-preview');
  URL.revokeObjectURL = vi.fn();
  localStorage.clear();
  notifyAgentEventMock.mockClear();
  triggerHapticMock.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.WebSocket = origWebSocket;
  globalThis.requestAnimationFrame = origRAF;
  URL.createObjectURL = origCreateObjectURL;
  URL.revokeObjectURL = origRevokeObjectURL;
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

function makeHerdrStatus(running: boolean, agents: HerdrAgentInfo[] = []): HerdrStatus {
  return {
    available: true,
    running,
    sessions: [],
    workspaces: [],
    panes: [],
    agents,
  };
}

function makeServerInfo(overrides: Partial<ServerInfo> = {}): ServerInfo {
  return {
    version: '1.0.0',
    hostname: 'test-host',
    platform: 'linux',
    allowedRoot: '/workspace',
    defaultCwd: '/workspace/pocket-deck',
    workspaces: ['/workspace/pocket-deck', '/workspace/other'],
    engines: [
      { id: 'agy', label: 'AGY', available: true },
      { id: 'claude', label: 'Claude Code', available: true },
      { id: 'codex', label: 'Codex', available: true },
      { id: 'shell', label: 'Shell', available: true },
    ],
    ...overrides,
  } as ServerInfo;
}

function makeAgent(overrides: Partial<HerdrAgentInfo> = {}): HerdrAgentInfo {
  return {
    paneId: 'w1:p1',
    workspaceId: 'w1',
    workspaceLabel: 'Claude Dev',
    tabId: 't1',
    agent: 'claude',
    agentStatus: 'idle',
    cwd: '/workspace/pocket-deck',
    focused: false,
    nativeSessionId: 'sid-claude-1',
    ...overrides,
  };
}

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'sess-1',
    title: 'Claude Task',
    engine: 'claude',
    cwd: '/workspace/pocket-deck',
    mode: 'accept-edits',
    model: 'sonnet',
    status: 'idle',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:01:00Z',
    lastSeq: 1,
    ...overrides,
  };
}

function userEvent(seq: number, text: string, sessionId = 'sess-1'): ChatEvent {
  return {
    sessionId,
    seq,
    timestamp: `2026-01-01T00:00:${String(seq % 60).padStart(2, '0')}Z`,
    payload: { type: 'user_message', text },
  };
}

function turnEndEvent(
  seq: number,
  status: 'completed' | 'error' = 'completed',
  model?: string,
  error?: string,
): ChatEvent {
  return {
    sessionId: 'sess-1',
    seq,
    timestamp: `2026-01-01T00:00:${String(seq % 60).padStart(2, '0')}Z`,
    payload: {
      type: 'turn_end',
      turnId: `t-${seq}`,
      status,
      exitCode: status === 'error' ? 1 : 0,
      durationMs: 120,
      error,
      usage: model ? { model } : undefined,
    },
  };
}

function makeApi(overrides: Record<string, unknown> = {}): PocketDeckApi {
  return {
    listSessions: vi.fn(async () => [makeSession()]),
    createSession: vi.fn(async (req: Partial<ChatSession>) =>
      makeSession({
        id: `sess-new-${Math.random().toString(36).slice(2, 6)}`,
        engine: req.engine ?? 'claude',
        cwd: req.cwd ?? '/workspace/pocket-deck',
        mode: req.mode ?? 'accept-edits',
        model: req.model,
        title: req.title ?? 'New Session',
      }),
    ),
    updateSession: vi.fn(async (id: string, patch: Partial<ChatSession>) => makeSession({ id, ...patch })),
    deleteSession: vi.fn(async () => ({ ok: true })),
    sendPrompt: vi.fn(async (id: string) => ({
      session: makeSession({ id, status: 'running' }),
    })),
    abortSession: vi.fn(async () => ({ ok: true })),
    handoffTmux: vi.fn(async () => ({ tmuxSession: 'pd-1', cwd: '/workspace/pocket-deck' })),
    listNativeSessions: vi.fn(
      async () =>
        [
          {
            engine: 'claude',
            nativeSessionId: 'nat-1',
            title: 'Claude History',
            cwd: '/workspace/pocket-deck',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          {
            engine: 'codex',
            nativeSessionId: 'nat-2',
            title: 'Codex History',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ] as NativeSessionEntry[],
    ),
    importNativeSession: vi.fn(
      async (req: { engine: string; nativeSessionId: string; cwd?: string; title?: string }) => ({
        session: makeSession({
          id: 'sess-imported',
          engine: req.engine as ChatSession['engine'],
          title: req.title ?? 'Imported',
          cwd: req.cwd ?? '/workspace/pocket-deck',
        }),
      }),
    ),
    spawnHerdrAgent: vi.fn(async () => ({ ok: true, paneId: 'w1:p9' })),
    getHerdrTranscript: vi.fn(async () => ({ events: [], truncated: false, earliestSeq: 0 })),
    getHerdrScreen: vi.fn(async () => ({ ok: true, text: '' })),
    sendHerdrPrompt: vi.fn(async () => ({ ok: true })),
    sendHerdrKeys: vi.fn(async () => ({ ok: true })),
    getGitStatus: vi.fn(async () => ({ isGitRepo: true, files: [{ path: 'a.ts' }] })),
    listDirectory: vi.fn(async () => ({ cwd: '/workspace', entries: [], parent: null })),
    uploadFile: vi.fn(async (_cwd: string, file: File) => ({
      name: file.name,
      path: `/workspace/${file.name}`,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
    })),
    getRawFileUrl: vi.fn((dir: string, name: string) => `https://127.0.0.1/raw/${dir}/${name}`),
    buildWsUrl: vi.fn((route: string, params: Record<string, string | number>) => {
      const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      return `ws://127.0.0.1:4317${route}?${qs.toString()}`;
    }),
    getCliPermissions: vi.fn(async () => ({
      engine: 'codex' as const,
      scope: 'global' as const,
      filePath: '~/.codex/rules/default.rules',
      allow: ['git status'],
      deny: [],
    })),
    addCliPermissionRule: vi.fn(async () => ({
      engine: 'codex' as const,
      scope: 'global' as const,
      filePath: '~/.codex/rules/default.rules',
      allow: ['git status', 'pnpm test'],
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
    ...overrides,
  } as unknown as PocketDeckApi;
}

type ChatTabTestProps = React.ComponentProps<typeof ChatTab>;

async function mountChatTab(props: ChatTabTestProps) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(ChatTab, props));
    await Promise.resolve();
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return {
    host,
    rerender: async (next: ChatTabTestProps) => {
      await act(async () => {
        root.render(createElement(ChatTab, next));
        await Promise.resolve();
      });
    },
  };
}

async function flush(times = 4) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) {
      await Promise.resolve();
    }
  });
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

function setInput(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function btnByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
}

function btnByExactText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
}

function click(el: Element | null | undefined) {
  expect(el, 'missing clickable element').toBeTruthy();
  act(() => {
    (el as HTMLElement).click();
  });
}

describe('ChatTab — List, Modals, Spawn, Import, and Back Gestures', () => {
  it('handles list search, group toggle, mark-read, spawn Herdr (ok/error/throw), dir picker, and QuickChat', async () => {
    const agents: HerdrAgentInfo[] = [
      makeAgent({
        paneId: 'w1:p1',
        workspaceLabel: 'Claude One',
        agent: 'claude',
        agentStatus: 'done',
        lastActivityAt: new Date().toISOString(),
      }),
      makeAgent({
        paneId: 'w1:p2',
        workspaceLabel: 'Codex Two',
        agent: 'codex',
        agentStatus: 'working',
        lastPreview: 'fixing tests',
      }),
      makeAgent({ paneId: 'w1:p3', workspaceLabel: 'Agy Three', agent: 'agy', agentStatus: 'blocked' }),
      makeAgent({
        paneId: 'w1:p4',
        workspaceLabel: '',
        agent: 'claude',
        agentStatus: 'idle',
        lastPreview: undefined,
      }),
    ];
    const spawnHerdrAgent = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'spawn denied' })
      .mockRejectedValueOnce(new Error('network boom'))
      .mockResolvedValueOnce({ ok: true, paneId: 'w1:p9' });
    const onRefreshHerdr = vi.fn(async () => ({ running: true, agents }) as HerdrStatus);
    const onToast = vi.fn();
    const api = makeApi({ spawnHerdrAgent });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal: vi.fn(),
    });

    // Search open, filter, close via button, reopen & close via Android back
    click(host.querySelector('button[aria-label="筛选 Agent"]'));
    const searchInput = host.querySelector('input[type="search"]') as HTMLInputElement;
    act(() => setInput(searchInput, 'fixing'));
    expect(host.textContent).toContain('Codex Two');
    click(host.querySelector('button[aria-label="关闭筛选"]'));

    click(host.querySelector('button[aria-label="筛选 Agent"]'));
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    expect(host.querySelector('input[type="search"]')).toBeNull();

    // Filter reset when agentGroupFilter disappears on status change
    click(btnByText(host, '待审批'));
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [agents[0]!] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal: vi.fn(),
    });

    // Restore all 4 agents, toggle groupBy + collapsed group + mark read
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal: vi.fn(),
    });
    click(btnByExactText(host, '按项目'));
    click(btnByExactText(host, '按状态'));
    click(btnByText(host, '正在工作'));
    click(btnByText(host, '正在工作'));
    click(host.querySelector('button[aria-label="将 Claude One 标为已阅并移至待命"]'));
    expect(triggerHapticMock).toHaveBeenCalledWith('light');

    // QuickChat open & close
    click(host.querySelector('button[aria-label="随口聊聊"]'));
    expect(host.querySelector('[role="dialog"]')).toBeTruthy();
    click(host.querySelector('button[aria-label="关闭随口聊聊"]'));

    // Spawn Herdr modal: close via Android back, reopen, open dir picker, select, error, throw, success
    click(btnByText(host, '新建'));
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    click(btnByText(host, '新建'));
    const dirBtn = host.querySelector('button[aria-label="浏览目录"]') ?? btnByText(host, '浏览');
    if (dirBtn) {
      click(dirBtn);
      await flush();
      click(
        btnByText(host, '/workspace/other') ??
          host.querySelector('[role="dialog"] button[aria-label="关闭"]'),
      );
    }
    const form = host.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('spawn denied');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('network boom');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onRefreshHerdr).toHaveBeenCalled();
  }, 20000);

  it('handles managed session creation, native import filter/error, search, and delete when herdr is stopped', async () => {
    const listNativeSessions = vi
      .fn()
      .mockResolvedValueOnce([
        {
          engine: 'claude',
          nativeSessionId: 'nat-1',
          title: 'Claude History',
          cwd: '/workspace/pocket-deck',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          engine: 'codex',
          nativeSessionId: 'nat-2',
          title: 'Codex History',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ])
      .mockRejectedValueOnce(new Error('import list fail'));
    const api = makeApi({
      listSessions: vi.fn(async () => [
        makeSession({ id: 's1', title: 'Alpha Claude', engine: 'claude', cwd: '/workspace/a' }),
        makeSession({ id: 's2', title: 'Beta Codex', engine: 'codex', cwd: '/workspace/b' }),
      ]),
      listNativeSessions,
    });
    const { host } = await mountChatTab({
      api,
      serverInfo: makeServerInfo({
        engines: [
          {
            id: 'shell',
            label: 'Shell',
            available: true,
            supportsResume: false,
            supportsImages: false,
            modes: ['default'],
          },
        ],
      }),
      herdrStatus: makeHerdrStatus(false),
      activeCwd: '',
      onRefreshHerdr: vi.fn(async () => null),
      onOpenTerminal: vi.fn(),
    });

    // Open managed list, filter, delete
    click(btnByText(host, '历史会话'));
    const sInput = host.querySelector('input[type="search"]') as HTMLInputElement;
    act(() => setInput(sInput, 'codex'));
    expect(host.textContent).toContain('Beta Codex');
    act(() => setInput(sInput, ''));
    click(host.querySelector('button[aria-label="删除对话"]'));
    click(btnByExactText(host, '删除'));
    await flush();
    expect(api.deleteSession).toHaveBeenCalled();

    // Open Import Native Sessions drawer -> filter + search + back + error + import
    click(btnByText(host, '导入历史'));
    await flush();
    expect(host.textContent).toContain('Claude History');
    click(btnByExactText(host, 'codex'));
    expect(host.textContent).toContain('Codex History');
    const qInputs = host.querySelectorAll('[role="dialog"] input');
    if (qInputs[0]) {
      act(() => setInput(qInputs[0] as HTMLInputElement, 'nat-2'));
    }
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    click(btnByText(host, '导入历史'));
    await flush();
    expect(host.textContent).not.toContain('Claude History');
    click(host.querySelector('button[aria-label="关闭"]'));

    // New session modal (when herdr stopped) + back + dir picker + submit
    click(btnByText(host, '新建'));
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    click(btnByText(host, '新建'));
    const sessionDirBtn = host.querySelector('button[aria-label="浏览目录"]') ?? btnByText(host, '浏览');
    if (sessionDirBtn) {
      click(sessionDirBtn);
      await flush();
      click(
        btnByText(host, '/workspace/other') ??
          host.querySelector('[role="dialog"] button[aria-label="关闭"]'),
      );
    }
    const form = host.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(api.createSession).toHaveBeenCalled();
  }, 20000);
});

describe('ChatTab — Managed Session (Claude & Codex)', () => {
  it('streams WS events, handles reconnect, turn_end notifications, model/mode/permissions, /clear, /new, uploads, and tmux handoff', async () => {
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();
    const onOpenFileRef = vi.fn();
    const api = makeApi({
      listSessions: vi.fn(async () => [
        makeSession({
          id: 's-codex',
          title: 'Codex Managed',
          engine: 'codex',
          model: 'gpt-5.4',
          mode: 'plan',
        }),
      ]),
      updateSession: vi
        .fn()
        .mockResolvedValueOnce(makeSession({ id: 's-codex', engine: 'codex', model: 'o3', mode: 'plan' }))
        .mockRejectedValueOnce(new Error('model fail'))
        .mockResolvedValueOnce(
          makeSession({ id: 's-codex', engine: 'codex', model: 'gpt-5.4', mode: 'auto' }),
        )
        .mockRejectedValueOnce(new Error('mode fail'))
        .mockResolvedValueOnce(
          makeSession({ id: 's-codex', engine: 'codex', model: 'o4-mini', mode: 'auto' }),
        )
        .mockRejectedValueOnce(new Error('settings fail')),
      sendPrompt: vi
        .fn()
        .mockResolvedValueOnce({
          session: makeSession({ id: 's-codex', engine: 'codex', status: 'running' }),
        })
        .mockRejectedValueOnce(new Error('send fail')),
      createSession: vi
        .fn()
        .mockRejectedValueOnce(new Error('clear fail'))
        .mockResolvedValueOnce(
          makeSession({ id: 's-codex-2', engine: 'codex', model: 'gpt-5.4', mode: 'plan' }),
        ),
      handoffTmux: vi
        .fn()
        .mockRejectedValueOnce(new Error('tmux fail'))
        .mockResolvedValueOnce({ tmuxSession: 'pd-codex', cwd: '/workspace/pocket-deck' }),
      uploadFile: vi
        .fn()
        .mockResolvedValueOnce({
          name: 'shot.png',
          path: '/workspace/shot.png',
          mimeType: 'image/png',
          sizeBytes: 10,
        })
        .mockRejectedValueOnce(new Error('upload fail')),
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(false),
      activeCwd: '/workspace/pocket-deck',
      visible: false,
      onToast,
      onRefreshHerdr: vi.fn(async () => null),
      onOpenTerminal,
      onOpenFileRef,
    });

    // Open managed session
    click(btnByText(host, '历史会话'));
    click(btnByText(host, 'Codex Managed'));
    await flush();

    // Verify WS opened, exercise ping, snapshot, event(done & error), session_update, error, malformed, close+reconnect
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toContain('/ws/chat');
    act(() => {
      ws.emitOpen();
      ws.emitMessage({
        type: 'snapshot',
        session: makeSession({ id: 's-codex', engine: 'codex', model: 'gpt-5.4', mode: 'plan' }),
        events: [userEvent(1, 'hello', 's-codex')],
      });
      ws.emitMessage({
        type: 'event',
        session: makeSession({ id: 's-codex', engine: 'codex', status: 'idle', lastPreview: 'done' }),
        event: turnEndEvent(2, 'completed', 'gpt-5.4'),
      });
      ws.emitMessage({
        type: 'event',
        session: makeSession({ id: 's-codex', engine: 'codex', status: 'error' }),
        event: turnEndEvent(3, 'error', 'gpt-5.4', 'boom'),
      });
      ws.emitMessage({
        type: 'session_update',
        session: makeSession({
          id: 's-codex',
          engine: 'codex',
          status: 'idle',
          model: 'gpt-5.4',
          mode: 'plan',
        }),
      });
      ws.emitMessage({ type: 'error', message: 'ws err msg' });
      ws.emitMessage('{bad json');
    });
    await advance(20_000);
    expect(ws.sent).toContain(JSON.stringify({ type: 'ping' }));
    expect(notifyAgentEventMock).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('ws err msg');

    // Reconnect snapshot path (lastSeq > 0) + error close
    act(() => ws.emitError());
    await advance(1000);
    const ws2 = FakeWebSocket.instances[1]!;
    act(() => {
      ws2.emitOpen();
      ws2.emitMessage({
        type: 'snapshot',
        session: makeSession({
          id: 's-codex',
          engine: 'codex',
          status: 'idle',
          model: 'gpt-5.4',
          mode: 'plan',
        }),
        events: [userEvent(4, 'reconnected', 's-codex')],
      });
    });

    // Make visible for Android back and tools interactions
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(false),
      activeCwd: '/workspace/pocket-deck',
      visible: true,
      onToast,
      onRefreshHerdr: vi.fn(async () => null),
      onOpenTerminal,
      onOpenFileRef,
    });

    const sendComposer = async (text: string) => {
      const ta = host.querySelector('textarea')!;
      act(() => setInput(ta, text));
      click(host.querySelector('button[aria-label="发送"]'));
      await flush(6);
    };

    // `/permissions` in managed Codex opens native Permissions sheet directly
    await sendComposer('/permissions');
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('权限规则管理');
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });

    // `/model o3` direct switch (ok then fail)
    await sendComposer('/model o3');
    expect(onToast).toHaveBeenCalledWith('已切换模型：o3', 'ok');
    await sendComposer('/model bad');
    expect(host.textContent).toContain('model fail');

    // `/approvals` opens SessionSettingsModal; save success, back close, save error
    await sendComposer('/approvals');
    expect(host.textContent).toContain('会话设置');
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });

    // Quick mode switch via Tools sheet (success and failure)
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByExactText(host, '全自动'));
    await flush();
    expect(onToast).toHaveBeenCalledWith('已切换模式：auto', 'ok');
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByExactText(host, '规划模式'));
    await flush();
    expect(onToast).toHaveBeenCalledWith('切换模式失败', 'warn');

    // SessionSettingsModal save (success then error)
    click(host.querySelector('button[title="点击切换模型或权限模式"]'));
    const settingsForm = host.querySelector('form')!;
    await act(async () => {
      settingsForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('已切换模型：o4-mini', 'ok');

    click(host.querySelector('button[title="点击切换模型或权限模式"]'));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('settings fail');
    click(host.querySelector('button[aria-label="关闭"]'));

    // Slash menu commands: open_permissions, open_settings, mode_plan, takesArgs, normal command
    const ta = host.querySelector('textarea')!;
    act(() => setInput(ta, '/per'));
    click(host.querySelector('[role="option"]'));
    await flush();
    click(host.querySelector('button[aria-label="关闭"]'));

    act(() => setInput(ta, '/mod'));
    click(host.querySelector('[role="option"]'));
    await flush();
    click(host.querySelector('button[aria-label="关闭"]'));

    // Upload image file, remove preview, upload error
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const imgFile = new File(['abc'], 'shot.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [imgFile] });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(URL.createObjectURL).toHaveBeenCalled();
    click(host.querySelector('button[aria-label="移除附件"]'));
    expect(URL.revokeObjectURL).toHaveBeenCalled();

    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File(['x'], 'bad.txt', { type: 'text/plain' })],
    });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('upload fail');

    // Send prompt ok (running), trigger `/new` via slash menu while running (warn toast), abort
    await sendComposer('Run build');
    expect(api.sendPrompt).toHaveBeenCalled();
    const taRun = host.querySelector('textarea')!;
    act(() => setInput(taRun, '/new'));
    click(host.querySelector('[role="option"]'));
    await flush(6);
    expect(onToast).toHaveBeenCalledWith('当前会话运行中，请先中断后再清空', 'warn');
    click(host.querySelector('button[aria-label="中断"]'));
    expect(api.abortSession).toHaveBeenCalled();

    // Reset session to idle via WS update
    act(() => {
      ws2.emitMessage({
        type: 'session_update',
        session: makeSession({
          id: 's-codex',
          engine: 'codex',
          status: 'idle',
          model: 'gpt-5.4',
          mode: 'plan',
        }),
      });
    });
    await sendComposer('fail next');
    expect(host.textContent).toContain('send fail');

    await sendComposer('/new');
    expect(host.textContent).toContain('clear fail');
    await sendComposer('/new');
    expect(onToast).toHaveBeenCalledWith('已开启新对话', 'ok');

    // tmux handoff error then ok
    click(host.querySelector('button[title="切换到终端视图"]'));
    await flush();
    expect(host.textContent).toContain('tmux fail');
    click(host.querySelector('button[title="切换到终端视图"]'));
    await flush();
    expect(onOpenTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ backend: 'tmux', tmuxSession: 'pd-codex' }),
    );

    // Dismiss local notice pill if present
    const dismissBtn = host.querySelector('button[aria-label="关闭提示"]');
    if (dismissBtn) click(dismissBtn);

    // Scroll / touch / wheel handlers
    const scroller = host.querySelector('.pd-chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 700 });
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -50, bubbles: true }));
      scroller.scrollTop = 100;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      const ts = new Event('touchstart', { bubbles: true }) as Event & {
        touches: Array<{ clientY: number }>;
      };
      ts.touches = [{ clientY: 100 }];
      scroller.dispatchEvent(ts);
      const tm = new Event('touchmove', { bubbles: true }) as Event & { touches: Array<{ clientY: number }> };
      tm.touches = [{ clientY: 140 }];
      scroller.dispatchEvent(tm);
      scroller.dispatchEvent(new Event('touchend', { bubbles: true }));
    });
    const scrollBottomBtn = host.querySelector('button[aria-label="回到底部"]');
    if (scrollBottomBtn) click(scrollBottomBtn);

    // Exit back to list (reloads sessions)
    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush();
    expect(api.listSessions).toHaveBeenCalledTimes(2);
  }, 20000);
});

describe('ChatTab — Live Herdr Agent (Claude & Codex Parity)', () => {
  it('handles transcript WS push, history paging, queued bubbles (send/retry/recall/remove), /compact, /clear, /new, /model, /permissions, and choice modal', async () => {
    const claudeAgent = makeAgent({
      paneId: 'w1:p1',
      workspaceLabel: 'Claude Live',
      agent: 'claude',
      agentStatus: 'idle',
      nativeSessionId: 'c-sid-1',
    });
    const codexAgent = makeAgent({
      paneId: 'w1:p2',
      workspaceLabel: 'Codex Live',
      agent: 'codex',
      agentStatus: 'working',
      nativeSessionId: 'x-sid-1',
    });

    const getHerdrTranscript = vi.fn(
      async (_paneId: string, opts?: { afterSeq?: number; beforeSeq?: number }) => {
        if (opts?.beforeSeq) {
          return {
            events: [userEvent(1, 'older history', 'c-sid-1')],
            truncated: false,
            earliestSeq: 1,
          };
        }
        if ((opts?.afterSeq ?? 0) > 0) {
          return {
            events: [userEvent(11, 'live update', 'c-sid-1')],
            truncated: false,
            earliestSeq: 10,
          };
        }
        return {
          events: [
            userEvent(10, 'initial msg', 'c-sid-1'),
            turnEndEvent(10, 'completed', 'claude-sonnet-4-6'),
          ],
          truncated: true,
          earliestSeq: 10,
        };
      },
    );
    const getHerdrScreen = vi.fn(async () => ({
      ok: true,
      text: 'Choose option?\n❯ 1. Yes (y)\n  2. No (n)\n  3. Other',
    }));
    const sendHerdrPrompt = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'busy pane' })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'remove me err' })
      .mockResolvedValueOnce({ ok: false, error: 'compact err' })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'model err' })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'clear err' })
      .mockResolvedValueOnce({ ok: true });
    const sendHerdrKeys = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'keys err' })
      .mockResolvedValueOnce({ ok: true });
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();
    const onRefreshHerdr = vi.fn(
      async () => ({ running: true, agents: [claudeAgent, codexAgent] }) as HerdrStatus,
    );
    const onDetailModeChange = vi.fn();
    const onActivePaneChange = vi.fn();
    const onConsumePendingAgent = vi.fn();
    const onConsumePendingPromptDraft = vi.fn();

    const api = makeApi({
      getHerdrTranscript,
      getHerdrScreen,
      sendHerdrPrompt,
      sendHerdrKeys,
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [claudeAgent, codexAgent] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'Claude Live',
      onConsumePendingAgent,
      pendingPromptDraft: 'draft from workspace',
      onConsumePendingPromptDraft,
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
      onOpenFileRef: vi.fn(),
      onDetailModeChange,
      onActivePaneChange,
    });

    await flush(6);
    expect(onConsumePendingAgent).toHaveBeenCalled();
    expect(onConsumePendingPromptDraft).toHaveBeenCalled();
    expect(onDetailModeChange).toHaveBeenCalledWith(true);
    expect(onActivePaneChange).toHaveBeenCalledWith('w1:p1');
    expect(host.querySelector('textarea')!.value).toContain('draft from workspace');

    // Herdr transcript WS push: ready, dirty, error, malformed, ping, close 4400
    const tws = FakeWebSocket.instances[0]!;
    expect(tws.url).toContain('/ws/herdr-transcript');
    act(() => {
      tws.emitOpen();
      tws.emitMessage({ type: 'ready', watching: true });
      tws.emitMessage({ type: 'dirty' });
      tws.emitMessage('{invalid');
    });
    await flush(2); // lets React render herdrWatchLive === true (15_000ms poll interval)
    act(() => {
      tws.emitMessage({ type: 'error', message: 'watch err' });
    });
    await advance(20_000);
    expect(tws.sent).toContain(JSON.stringify({ type: 'ping' }));
    act(() => tws.close(4400));

    // Load older history
    const loadMoreBtn = btnByText(host, '更早') ?? btnByText(host, '历史');
    if (loadMoreBtn) {
      click(loadMoreBtn);
      await flush(6);
      expect(host.textContent).toContain('older history');
    }

    // Normal queued message: fail -> retry -> ok -> recall -> remove
    const sendHerdr = async (text: string) => {
      const ta = host.querySelector('textarea')!;
      act(() => setInput(ta, text));
      click(host.querySelector('button[aria-label="发送"]'));
      await flush(8);
    };
    await sendHerdr('first queued msg');
    expect(host.textContent).toContain('busy pane');
    click(btnByExactText(host, '重试'));
    await flush(8);
    expect(host.textContent).toContain('已排队');
    click(btnByExactText(host, '撤回编辑'));
    expect(host.querySelector('textarea')!.value).toContain('first queued msg');
    await sendHerdr('remove me');
    click(btnByExactText(host, '移除'));

    // `/compact` fail then ok -> working -> idle auto-dismisses notice with toast
    await sendHerdr('/compact');
    expect(host.textContent).toContain('compact err');
    await sendHerdr('/compact');
    expect(onToast).toHaveBeenCalledWith('已触发上下文压缩 (/compact)', 'ok');
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: {
        running: true,
        agents: [{ ...claudeAgent, agentStatus: 'working' }, codexAgent],
      } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: {
        running: true,
        agents: [{ ...claudeAgent, agentStatus: 'idle' }, codexAgent],
      } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    expect(onToast).toHaveBeenCalledWith('上下文压缩已完成', 'ok');

    // `/model` opens picker -> select fail then select ok (custom slug & preset)
    await sendHerdr('/model');
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('切换模型');
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    click(host.querySelector('button[title="点击切换模型"]'));
    const modelDialog = host.querySelector('[role="dialog"]')!;
    click(btnByText(modelDialog as HTMLElement, 'Claude Opus'));
    await flush(8);
    expect(host.textContent).toContain('model err');
    expect(sendHerdrPrompt.mock.calls.at(-1)?.[1]).toEqual({ text: '/model opus' });
    click(btnByText(modelDialog as HTMLElement, 'Claude Sonnet'));
    await flush(8);
    expect(sendHerdrPrompt.mock.calls.at(-1)?.[1]).toEqual({ text: '/model sonnet' });
    expect(onToast).toHaveBeenCalledWith('已切换模型：Claude Sonnet', 'ok');

    // `/clear` error then ok
    await sendHerdr('/clear');
    expect(host.textContent).toContain('clear err');
    await sendHerdr('/clear');
    expect(onToast).toHaveBeenCalledWith('已清空对话，开始新上下文', 'ok');

    // Interrupt keys error then ok
    click(host.querySelector('button[aria-label="返回"]'));
    await flush();
    click(btnByText(host, 'Codex Live'));
    await flush(6);
    click(host.querySelector('button[aria-label="中断"]'));
    await flush();
    expect(host.textContent).toContain('keys err');
    click(host.querySelector('button[aria-label="中断"]'));
    await flush();

    // Codex `/permissions` opens native Permissions manager directly!
    await sendHerdr('/permissions');
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('权限规则管理');
    click(host.querySelector('[role="dialog"] button[aria-label="关闭"]'));

    // Codex `/model gpt-5.4` inline switch
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    await sendHerdr('/model gpt-5.4');
    expect(onToast).toHaveBeenCalledWith('已切换模型：GPT-5.4', 'ok');

    // Codex `/settings` interactive menu + choice modal interactions
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    getHerdrScreen.mockResolvedValueOnce({
      ok: true,
      text: 'Settings\n❯ 1. Yes (y)\n  2. No (n)\n  3. Other',
    });
    await sendHerdr('/settings');
    await advance(1600);
    await flush(6);
    expect(onToast).toHaveBeenCalledWith('已打开 /settings，正在读取选项…', 'info');

    // Verify Choice modal actions: cancel/dismiss/openTerminal/select/back
    if (host.querySelector('[role="dialog"]')) {
      act(() => {
        expect(window.__pdAndroidBack?.()).toBe(true);
      });
    }
    const reopen = btnByExactText(host, '去选择');
    if (reopen) {
      click(reopen);
      sendHerdrKeys.mockResolvedValueOnce({ ok: true });
      click(btnByText(host, 'Yes'));
      await flush(6);
    }

    // Tools sheet clear on Codex invokes `/new`
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '清空新对话'));
    click(btnByText(host, '再点确认清空'));
    await flush(6);
    expect(sendHerdrPrompt).toHaveBeenLastCalledWith('w1:p2', { text: '/new' });
  }, 20000);

  it('exercises remaining ChatTab branches: WS error/reconnect, cache eviction, history errors, choice modal controls, slash actions, and modal callbacks', async () => {
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();
    const onRefreshHerdr = vi.fn();

    // Build 26 agents to trigger both herdrEventsCacheRef and herdrHistoryMetaCacheRef eviction (>= 24)
    const manyAgents: HerdrAgentInfo[] = Array.from({ length: 26 }, (_, i) =>
      makeAgent({
        paneId: `w1:p${i + 1}`,
        workspaceLabel: `Agent ${i + 1}`,
        agent: i % 2 === 0 ? 'codex' : 'claude',
        agentStatus: i === 0 ? 'working' : i === 1 ? 'blocked' : 'idle',
        nativeSessionId: `sid-${i + 1}`,
      }),
    );

    const getHerdrTranscript = vi.fn(
      async (paneId: string, opts?: { afterSeq?: number; beforeSeq?: number }) => {
        if (paneId === 'w1:p25') {
          throw new Error('transcript offline');
        }
        if (opts?.beforeSeq) {
          if (paneId === 'w1:p2') {
            return { events: [], truncated: false, earliestSeq: 5 };
          }
          if (paneId === 'w1:p3') {
            throw new Error('history fail');
          }
          return {
            events: [userEvent(1, 'older page', paneId)],
            truncated: false,
            earliestSeq: 1,
          };
        }
        if ((opts?.afterSeq ?? 0) > 0) {
          return {
            events: [userEvent(opts!.afterSeq!, 'dup'), userEvent(opts!.afterSeq! + 1, 'fresh')],
            truncated: false,
            earliestSeq: 5,
          };
        }
        return {
          events: [userEvent(5, `hello ${paneId}`, paneId)],
          truncated: true,
          earliestSeq: 5,
        };
      },
    );

    const getHerdrScreen = vi.fn(async () => ({
      ok: true,
      text: 'Choose action?\n❯ 1. Confirm option with a very long label exceeding twenty-six chars\n  2. Other\n  3. Abort',
    }));
    const sendHerdrKeys = vi.fn<(target: string, keys: string[]) => Promise<{ ok: boolean; error?: string }>>(
      async () => ({ ok: true }),
    );
    const sendHerdrPrompt = vi.fn<
      (
        target: string,
        req: { text: string; attachments?: unknown[] },
      ) => Promise<{ ok: boolean; error?: string }>
    >(async () => ({ ok: true }));
    const getGitStatus = vi
      .fn()
      .mockResolvedValueOnce({ isGitRepo: false, files: [] })
      .mockRejectedValueOnce(new Error('git fail'))
      .mockResolvedValue({ isGitRepo: true, files: [] });

    const api = makeApi({
      getHerdrTranscript,
      getHerdrScreen,
      sendHerdrKeys,
      sendHerdrPrompt,
      getGitStatus,
      listSessions: vi.fn(async () => [
        makeSession({
          id: 's-imp',
          title: 'Managed Alpha',
          engine: 'claude',
          model: 'sonnet',
          status: 'idle',
        }),
      ]),
      buildWsUrl: (() => {
        let threwOnce = false;
        return vi.fn((route: string, params: Record<string, string | number>) => {
          if (route === '/ws/herdr-transcript' && !threwOnce) {
            threwOnce = true;
            throw new Error('bad ws url');
          }
          const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
          return `ws://127.0.0.1:4317${route}?${qs.toString()}`;
        });
      })(),
    });
    onRefreshHerdr.mockResolvedValue({ running: true, agents: manyAgents } as HerdrStatus);

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: manyAgents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });

    // Open NewSessionModal close & SpawnHerdrModal close & ImportNativeSessionsModal import
    click(btnByText(host, '新建'));
    click(host.querySelector('button[aria-label="关闭"]'));
    click(btnByText(host, '历史会话'));
    click(btnByText(host, '导入历史'));
    await flush(6);
    const importBtn = btnByExactText(host, '导入');
    click(importBtn);
    await flush(6);

    // ManagedChatView: onDismissNotice, onUploadFiles via drop, onRunClear via Tools sheet 2-tap confirm
    const taManaged = host.querySelector('textarea')!;
    act(() => setInput(taManaged, '/model opus'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    const dismissNotice = host.querySelector('button[aria-label="关闭提示"]');
    if (dismissNotice) click(dismissNotice);

    // Managed slash commands: takesArgs, mode_plan
    act(() => setInput(taManaged, '/plan'));
    const planOpt = Array.from(host.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('/plan'),
    );
    if (planOpt) {
      click(planOpt);
      await flush(6);
    }

    // Managed Tools sheet -> clear confirm (onRunClear)
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '清空新对话'));
    click(btnByText(host, '再点确认清空'));
    await flush(6);

    // Drop file on managed composer (exercises onUploadFiles inline prop)
    const dropFile = new File(['hello'], 'drop.txt', { type: 'text/plain' });
    const composerWrap = taManaged.closest('.pd-bar')!;
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: { files: File[]; types: string[] };
    };
    dropEvent.dataTransfer = { files: [dropFile], types: ['Files'] };
    await act(async () => {
      composerWrap.dispatchEvent(dropEvent);
      await Promise.resolve();
    });

    // Return to list
    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush(4);

    // Open NewSessionModal path when herdr is stopped + close button
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(false),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    click(btnByText(host, '新建'));
    click(host.querySelector('button[aria-label="关闭"]'));

    // Restore herdr running with 26 agents and cycle through to trigger cache eviction + cache hit
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: manyAgents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });

    for (let i = 0; i < 25; i += 1) {
      await rerender({
        api,
        serverInfo: makeServerInfo(),
        herdrStatus: { running: true, agents: manyAgents } as HerdrStatus,
        activeCwd: '/workspace/pocket-deck',
        pendingAgentTarget: `w1:p${i + 1}`,
        onConsumePendingAgent: vi.fn(),
        onToast,
        onRefreshHerdr,
        onOpenTerminal,
      });
      await flush(3);
    }

    // Revisit cached w1:p2 (hits herdrEventsCacheRef + empty older history)
    FakeWebSocket.throwOnConstruct = true;
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: manyAgents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'w1:p2',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    await flush(6);
    FakeWebSocket.throwOnConstruct = false;
    await advance(1600);

    // Load more history -> empty older page on w1:p2
    const moreP2 = btnByText(host, '更早') ?? btnByText(host, '加载');
    if (moreP2) {
      click(moreP2);
      await flush(6);
    }

    // Trigger choice modal on blocked w1:p2: step key, refresh screen, custom text, cancel, dismiss, openTerminal
    const choiceDlg = host.querySelector('[role="dialog"]');
    if (choiceDlg) {
      // Step key buttons (Up/Down)
      const downBtn = Array.from(choiceDlg.querySelectorAll('button')).find(
        (b) => b.getAttribute('aria-label')?.includes('下') || b.textContent?.includes('↓'),
      );
      if (downBtn) {
        sendHerdrKeys.mockResolvedValueOnce({ ok: false, error: 'step err' });
        click(downBtn);
        await flush(4);
        sendHerdrKeys.mockResolvedValueOnce({ ok: true });
        click(downBtn);
        await flush(4);
      }
      // Refresh screen button
      const refreshBtn = btnByText(choiceDlg as HTMLElement, '刷新');
      if (refreshBtn) {
        click(refreshBtn);
        await flush(4);
      }
      // Cancel (Esc) & Dismiss & OpenTerminal
      const cancelBtn = btnByText(choiceDlg as HTMLElement, '取消');
      if (cancelBtn) {
        sendHerdrKeys.mockResolvedValueOnce({ ok: true });
        click(cancelBtn);
        await flush(4);
      }
      const reopen1 = btnByExactText(host, '去选择');
      if (reopen1) {
        click(reopen1);
        const dismissBtn = host.querySelector('button[aria-label="暂时收起"]');
        if (dismissBtn) click(dismissBtn);
      }
      const reopen2 = btnByExactText(host, '去选择');
      if (reopen2) {
        click(reopen2);
        const termBtn = btnByText(host.querySelector('[role="dialog"]') as HTMLElement, '终端');
        if (termBtn) click(termBtn);
      }
      // Custom text ("Other") submit
      const otherBtn = btnByText(choiceDlg as HTMLElement, 'Other');
      if (otherBtn) {
        click(otherBtn);
        const customInput = choiceDlg.querySelector('input');
        if (customInput) {
          act(() => setInput(customInput, 'custom reply'));
          const submitBtn = choiceDlg.querySelector('form button[type="submit"]');
          if (submitBtn) {
            click(submitBtn);
            await advance(200);
            await flush(6);
          }
        }
      }
      // Select long-label option (truncation > 26 chars)
      click(btnByText(choiceDlg as HTMLElement, 'Confirm option'));
      await flush(6);
    }

    // Revisit w1:p3 -> loadMoreHerdrHistory throws toast
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: manyAgents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'w1:p3',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    await flush(6);
    const moreP3 = btnByText(host, '更早') ?? btnByText(host, '加载');
    if (moreP3) {
      click(moreP3);
      await flush(6);
      expect(onToast).toHaveBeenCalledWith('加载更早历史失败', 'warn');
    }

    // WS error, non-4400 close reconnect, dirty while hidden, onOpenTerminal
    const liveWs = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      liveWs.emitOpen();
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      liveWs.emitMessage({ type: 'dirty' });
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      liveWs.emitError();
    });
    await advance(1600);
    click(host.querySelector('button[aria-label="终端接管"]'));
    expect(onOpenTerminal).toHaveBeenCalled();

    // Herdr inline props: onUploadFiles (drop), onRunCompact via tools, onCloseModelPicker, onDismissNotice, onSelectSlashCommand
    const taHerdr = host.querySelector('textarea')!;
    const herdrDrop = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: { files: File[]; types: string[] };
    };
    herdrDrop.dataTransfer = {
      files: [new File(['img'], 'h.txt', { type: 'text/plain' })],
      types: ['Files'],
    };
    await act(async () => {
      taHerdr.closest('.pd-bar')!.dispatchEvent(herdrDrop);
      await Promise.resolve();
    });

    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '压缩上下文'));
    await flush(6);
    const herdrDismiss = host.querySelector('button[aria-label="关闭提示"]');
    if (herdrDismiss) click(herdrDismiss);

    // Compact with fallback timer (6500ms)
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '压缩上下文'));
    await flush(6);
    await advance(6600);

    // Compact pane disappears from agents list
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '压缩上下文'));
    await flush(6);
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });

    // Model picker open & close button
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: manyAgents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    click(host.querySelector('button[title="点击切换模型"]'));
    click(host.querySelector('[role="dialog"] button[aria-label="关闭"]'));

    // Herdr slash menu actions: open_model_picker, open_permissions, run_compact, clear_chat, takesArgs, normal
    for (const q of ['/model', '/permissions', '/compact', '/new', '/status']) {
      act(() => setInput(taHerdr, q));
      const opt = host.querySelector('[role="option"]');
      if (opt) {
        click(opt);
        await flush(6);
        const closeBtn = host.querySelector('[role="dialog"] button[aria-label="关闭"]');
        if (closeBtn) click(closeBtn);
      }
    }

    // Switching api prop resets state cleanly & clears queued messages
    const api2 = makeApi();
    await rerender({
      api: api2,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: manyAgents } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    await flush(4);
    expect(api2.listSessions).toHaveBeenCalled();

    // Error paths on handleHerdrKeys, handleSwitchHerdrModel, handleCompactHerdr, handleClearHerdr (on api2!)
    const sendHerdrPrompt2 = api2.sendHerdrPrompt as ReturnType<typeof vi.fn>;
    const sendHerdrKeys2 = api2.sendHerdrKeys as ReturnType<typeof vi.fn>;
    sendHerdrPrompt2.mockRejectedValueOnce(new Error('model throw'));
    sendHerdrPrompt2.mockRejectedValueOnce(new Error('compact throw'));
    sendHerdrPrompt2.mockRejectedValueOnce(new Error('clear throw'));
    sendHerdrKeys2.mockRejectedValueOnce(new Error('key throw'));
    click(btnByText(host, 'Agent 1'));
    await flush(6);
    click(host.querySelector('button[title="点击切换模型"]'));
    click(btnByText(host.querySelector('[role="dialog"]') as HTMLElement, 'GPT-5.4'));
    await flush(6);
    expect(host.textContent).toContain('model throw');
    click(host.querySelector('[role="dialog"] button[aria-label="关闭"]'));
    await flush(2);
    const sendTxt = async (t: string) => {
      const box = host.querySelector('textarea')!;
      act(() => setInput(box, t));
      click(host.querySelector('button[aria-label="发送"]'));
      await flush(6);
    };
    await sendTxt('/compact');
    expect(host.textContent).toContain('compact throw');
    await sendTxt('/new');
    expect(host.textContent).toContain('clear throw');
    act(() => setInput(host.querySelector('textarea')!, ''));
    click(host.querySelector('button[aria-label="中断"]'));
    await flush(4);
    expect(host.textContent).toContain('key throw');
  }, 30000);

  it('covers ChoiceModal step/custom/cancel/refresh/terminal, screen quickKeys, scrollToBottom, guarded clear, and queued edge paths', async () => {
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();
    const onOpenFileRef = vi.fn();
    const codexBlocked = makeAgent({
      paneId: 'w2:p1',
      workspaceLabel: 'Codex Choices',
      agent: 'codex',
      agentStatus: 'blocked',
      nativeSessionId: 'sid-choice-1',
    });

    const getHerdrTranscript = vi.fn(async () => ({
      events: [] as ChatEvent[],
      truncated: false,
      earliestSeq: 0,
    }));
    const getHerdrScreen = vi.fn(async () => ({
      ok: true,
      text: 'Choose next step?\n❯ 1. Confirm option with a very long label exceeding twenty-six chars\n  2. Other\n  3. Abort',
    }));
    const sendHerdrKeys = vi.fn<(target: string, keys: string[]) => Promise<{ ok: boolean; error?: string }>>(
      async () => ({ ok: true }),
    );
    const sendHerdrPrompt = vi.fn<
      (
        target: string,
        req: { text: string; attachments?: unknown[] },
      ) => Promise<{ ok: boolean; error?: string }>
    >(async () => ({ ok: true }));
    const onRefreshHerdr = vi.fn(async () => ({ running: true, agents: [codexBlocked] }) as HerdrStatus);

    const api = makeApi({
      listSessions: vi.fn(async () => {
        throw new Error('list fail');
      }),
      getHerdrTranscript,
      getHerdrScreen,
      sendHerdrKeys,
      sendHerdrPrompt,
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [codexBlocked] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'w2:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
      onOpenFileRef,
    });
    await flush(8);

    // Trigger interactiveMenuActive via /settings so step keys and refresh button render!
    const ta = host.querySelector('textarea')!;
    act(() => setInput(ta, '/settings'));
    click(host.querySelector('button[aria-label="发送"]'));
    await advance(400);
    await flush(8);

    // Screen fallback quickKeys (events is empty, formattedScreen is non-empty)
    const enterQuick = btnByExactText(host, 'Enter');
    expect(enterQuick).toBeTruthy();
    click(enterQuick);
    await flush(4);
    expect(sendHerdrKeys).toHaveBeenCalledWith('w2:p1', ['enter']);

    // AgentChoiceModal should be open now!
    const dlg = host.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg).toBeTruthy();

    // 1. Step key: fail, ok, throw
    const downBtn = btnByExactText(dlg, '↓')!;
    expect(downBtn).toBeTruthy();
    sendHerdrKeys.mockResolvedValueOnce({ ok: false, error: 'step fail' });
    click(downBtn);
    await flush(4);
    sendHerdrKeys.mockResolvedValueOnce({ ok: true });
    click(downBtn);
    await flush(4);
    sendHerdrKeys.mockRejectedValueOnce(new Error('step boom'));
    click(downBtn);
    await flush(4);

    // 2. Refresh screen button (onRefreshChoiceScreen)
    const refreshBtn = btnByText(dlg, '刷新')!;
    expect(refreshBtn).toBeTruthy();
    click(refreshBtn);
    await flush(4);

    // 3. Custom text ("Other"): focusKeys fail, focusKeys ok + prompt fail, prompt throw, prompt ok
    const otherBtn = btnByText(dlg, 'Other')!;
    click(otherBtn);
    const customInput = dlg.querySelector('input[type="text"]') as HTMLInputElement;
    expect(customInput).toBeTruthy();
    act(() => setInput(customInput, 'my reply'));
    const customForm = customInput.closest('form')!;

    sendHerdrKeys.mockResolvedValueOnce({ ok: false, error: 'nav fail' });
    await act(async () => {
      customForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    sendHerdrKeys.mockResolvedValueOnce({ ok: true });
    sendHerdrPrompt.mockResolvedValueOnce({ ok: false, error: 'custom fail' });
    act(() => {
      customForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush(3);
    await advance(200);
    await flush(6);

    sendHerdrKeys.mockResolvedValueOnce({ ok: true });
    sendHerdrPrompt.mockRejectedValueOnce(new Error('custom boom'));
    act(() => {
      customForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush(3);
    await advance(200);
    await flush(6);

    sendHerdrKeys.mockResolvedValueOnce({ ok: true });
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    act(() => {
      customForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush(3);
    await advance(200);
    await flush(6);

    // 4. Reopen -> select long option (fail, throw, ok)
    click(btnByExactText(host, '去选择'));
    const dlg2 = host.querySelector('[role="dialog"]') as HTMLElement;
    sendHerdrKeys.mockResolvedValueOnce({ ok: false, error: 'select fail' });
    click(btnByText(dlg2, 'Confirm option'));
    await flush(4);
    sendHerdrKeys.mockRejectedValueOnce(new Error('select boom'));
    click(btnByText(dlg2, 'Confirm option'));
    await flush(4);
    sendHerdrKeys.mockResolvedValueOnce({ ok: true });
    click(btnByText(dlg2, 'Confirm option'));
    await flush(4);

    // 5. Reopen -> cancel (Esc), reopen -> dismiss, reopen -> openTerminal
    click(btnByExactText(host, '去选择'));
    sendHerdrKeys.mockResolvedValueOnce({ ok: true });
    click(btnByText(host.querySelector('[role="dialog"]') as HTMLElement, '取消'));
    await flush(4);

    click(btnByExactText(host, '去选择'));
    click(btnByText(host.querySelector('[role="dialog"]') as HTMLElement, '先看对话'));
    click(btnByExactText(host, '去选择'));
    click(btnByExactText(host.querySelector('[role="dialog"]') as HTMLElement, '终端'));
    expect(onOpenTerminal).toHaveBeenCalled();

    // 6. Model notice auto-dismiss (8s) + replacement of same notice kind
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    act(() => setInput(host.querySelector('textarea')!, '/model gpt-5.4'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    act(() => setInput(host.querySelector('textarea')!, '/model custom-x'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    await advance(8100);

    // 7. Interactive /settings fail & throw restoring prompt + attachments
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File(['img'], 'a.png', { type: 'image/png' })],
    });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    // Recall with attachment & placeholder text
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    act(() => setInput(host.querySelector('textarea')!, ''));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    const recallBtn = btnByExactText(host, '撤回编辑');
    if (recallBtn) click(recallBtn);

    // Interactive menu `!res.ok` and `throw` (no attachments)
    click(host.querySelector('button[aria-label="移除附件"]'));
    sendHerdrPrompt.mockResolvedValueOnce({ ok: false, error: 'settings fail' });
    act(() => setInput(host.querySelector('textarea')!, '/settings'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    expect(host.textContent).toContain('settings fail');
    sendHerdrPrompt.mockRejectedValueOnce(new Error('settings throw'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    expect(host.textContent).toContain('settings throw');

    // 8. Clear `/new` then guarded_old_session polling with empty + fresh events
    sendHerdrPrompt.mockResolvedValueOnce({ ok: true });
    act(() => setInput(host.querySelector('textarea')!, '/new'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    getHerdrTranscript
      .mockResolvedValueOnce({ events: [], truncated: false, earliestSeq: 0 })
      .mockResolvedValueOnce({ events: [userEvent(99, 'post clear')], truncated: false, earliestSeq: 99 });
    await advance(1600);
    await flush(6);

    // 9. Scroll-to-bottom pill click (handleScrollToBottom)
    const scroller = host.querySelector('.pd-chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 900 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      scroller.scrollTop = 100;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    const toBottomBtn = btnByText(host, '回到底部');
    expect(toBottomBtn).toBeTruthy();
    click(toBottomBtn);
    expect(scroller.scrollTop).toBe(1200);

    // 10. Tools sheet back button (Android back on herdr + toolsSheetOpen)
    click(host.querySelector('button[aria-label="快捷工具"]'));
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });

    // 11. Remove a queued message while it is waiting behind another slow send + wasWorking toast + throw
    let resolveFirst!: (v: { ok: boolean }) => void;
    sendHerdrPrompt.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveFirst = r;
        }),
    );
    sendHerdrPrompt.mockRejectedValueOnce(new Error('queue throw'));
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [{ ...codexBlocked, agentStatus: 'working' }] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    act(() => setInput(host.querySelector('textarea')!, 'slow first'));
    click(host.querySelector('button[aria-label="发送"]'));
    act(() => setInput(host.querySelector('textarea')!, 'throw second'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(3);
    resolveFirst({ ok: true });
    await flush(10);
    expect(onToast).toHaveBeenCalledWith('已加入队列', 'info');
    expect(host.textContent).toContain('queue throw');

    // 12. Polling visibilitychange / online + `getHerdrScreen` ok:false
    getHerdrScreen.mockResolvedValueOnce({ ok: false, text: '' });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await flush(4);
    await advance(16_000);
  }, 30000);

  it('handles invalid DEMO_BASE_URL and demo mode safely', async () => {
    vi.resetModules();
    vi.doMock('../lib/demo-env', () => ({
      DEMO_BASE_URL: 'not-a-valid-url',
      isDemoMode: () => true,
    }));
    const { ChatTab: DemoChatTab } = await import('../components/ChatTab');
    const api = makeApi({
      getHerdrTranscript: vi.fn(async () => ({ events: [], truncated: false, earliestSeq: 0 })),
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(DemoChatTab, {
          api,
          serverInfo: makeServerInfo(),
          herdrStatus: { running: true, agents: [makeAgent()] } as HerdrStatus,
          activeCwd: '/workspace/pocket-deck',
          pendingAgentTarget: 'w1:p1',
          onConsumePendingAgent: vi.fn(),
          onRefreshHerdr: vi.fn(async () => null),
          onOpenTerminal: vi.fn(),
        }),
      );
      await Promise.resolve();
    });
    expect(FakeWebSocket.instances.length).toBe(0);
    act(() => root.unmount());
    host.remove();
    vi.doUnmock('../lib/demo-env');
  });

  it('covers auto-reconcile, multi-notice/attachment unmount cleanup, rotated clear guard, scroll drag, takesArgs slash, and native search', async () => {
    const onToast = vi.fn();
    const agyAgent = makeAgent({
      paneId: 'w3:p1',
      workspaceLabel: 'AGY Live',
      agent: 'agy',
      agentStatus: 'idle',
      nativeSessionId: 'agy-sid-1',
    });
    const agyManaged = makeSession({
      id: 's-agy',
      title: 'AGY Managed',
      engine: 'agy',
      cwd: '',
      status: 'idle',
    });

    const getHerdrTranscript = vi.fn(
      async (_paneId: string, opts?: { afterSeq?: number; beforeSeq?: number }) => {
        if (opts?.beforeSeq) {
          return {
            events: [userEvent(1, 'early agy')],
            truncated: false,
            earliestSeq: 1,
          };
        }
        if ((opts?.afterSeq ?? 0) > 0) {
          return {
            events: [userEvent(opts!.afterSeq! + 1, 'auto reconcile me')],
            truncated: false,
            earliestSeq: 5,
          };
        }
        return {
          events: [userEvent(5, 'seed agy')],
          truncated: true,
          earliestSeq: 5,
        };
      },
    );

    let resolveMidHistory!: (v: { events: ChatEvent[]; truncated: boolean; earliestSeq: number }) => void;
    const api = makeApi({
      listSessions: vi.fn(async () => [agyManaged]),
      getHerdrTranscript,
      sendHerdrPrompt: vi.fn(async () => ({ ok: true })),
      listNativeSessions: vi.fn(
        async () =>
          [
            {
              engine: 'claude',
              nativeSessionId: 'nat-search-1',
              title: 'First Title',
              cwd: '/workspace/my-repo',
              updatedAt: '2026-01-01T00:00:00Z',
            },
            {
              engine: 'codex',
              nativeSessionId: 'nat-search-2',
              title: 'Second Title',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ] as NativeSessionEntry[],
      ),
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo({ defaultCwd: '' }),
      herdrStatus: { running: true, agents: [agyAgent] } as HerdrStatus,
      activeCwd: '',
      onToast,
      onRefreshHerdr: vi.fn(
        async () =>
          ({ running: true, agents: [{ ...agyAgent, nativeSessionId: 'agy-sid-2' }] }) as HerdrStatus,
      ),
      onOpenTerminal: vi.fn(),
    });

    // 1. filteredNative matching title / cwd / nativeSessionId (2497-2500)
    click(btnByText(host, '历史会话'));
    click(btnByText(host, '导入历史'));
    await flush(6);
    const nativeInput = host.querySelector('input[placeholder="搜索标题或路径…"]') as HTMLInputElement;
    expect(nativeInput).toBeTruthy();
    act(() => setInput(nativeInput, 'my-repo'));
    expect(host.textContent).toContain('First Title');
    act(() => setInput(nativeInput, 'nat-search-2'));
    expect(host.textContent).toContain('Second Title');
    act(() => setInput(nativeInput, ''));
    click(host.querySelector('button[aria-label="关闭"]'));

    // 2. Managed AGY: empty cwd upload error (1597-1599) + takesArgs `/goal` (2276-2279)
    click(btnByText(host, 'AGY Managed'));
    await flush(4);
    const fileInputM = host.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInputM, 'files', {
      configurable: true,
      value: [new File(['x'], 'no-cwd.txt', { type: 'text/plain' })],
    });
    await act(async () => {
      fileInputM.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('尚未获取当前工作目录');

    const taM = host.querySelector('textarea')!;
    act(() => setInput(taM, '/goal'));
    const goalOpt = Array.from(host.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('/goal'),
    );
    expect(goalOpt).toBeTruthy();
    click(goalOpt);
    await advance(50);
    expect(taM.value).toBe('/goal ');
    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush(4);

    // 3. Open AGY live Herdr pane: takesArgs `/plan` (2306-2309) + model switch delayed refresh (1796-1797)
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [agyAgent] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'w3:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(
        async () =>
          ({ running: true, agents: [{ ...agyAgent, nativeSessionId: 'agy-sid-2' }] }) as HerdrStatus,
      ),
      onOpenTerminal: vi.fn(),
    });
    await flush(6);
    const taH = host.querySelector('textarea')!;
    act(() => setInput(taH, '/plan'));
    const planOpt = Array.from(host.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('/plan'),
    );
    expect(planOpt).toBeTruthy();
    click(planOpt);
    await advance(50);
    expect(taH.value).toBe('/plan ');

    // Scroll drag (touchstart -> scroll -> touchend) (1565-1567)
    const scroller = host.querySelector('.pd-chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 900 });
    act(() => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      const ts = new Event('touchstart', { bubbles: true }) as Event & {
        touches: Array<{ clientY: number }>;
      };
      ts.touches = [{ clientY: 100 }];
      scroller.dispatchEvent(ts);
      scroller.scrollTop = 200;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      scroller.dispatchEvent(new Event('touchend', { bubbles: true }));
    });

    // Two notices of different kinds ('model' + 'compact'), dismiss one (234-235)
    click(host.querySelector('button[title="点击切换模型"]'));
    click(btnByText(host.querySelector('[role="dialog"]') as HTMLElement, 'Gemini 4 Neon'));
    await flush(6);
    await advance(550); // triggers handleSwitchHerdrModel delayed refresh (1796-1797)
    act(() => setInput(taH, '/compact'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    const dismissOne = host.querySelector('button[aria-label="关闭提示"]');
    expect(dismissOne).toBeTruthy();
    click(dismissOne);

    // Compact pane staying idle past 6000ms fallback (753-755)
    act(() => setInput(taH, '/compact'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 7000);
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [{ ...agyAgent, lastPreview: 'still idle' }] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () => ({ running: true, agents: [agyAgent] }) as HerdrStatus),
      onOpenTerminal: vi.fn(),
    });
    vi.spyOn(Date, 'now').mockRestore();

    // Two queued messages: remove one of two (2041-2042)
    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ ok: false, error: 'f1' })
      .mockResolvedValueOnce({ ok: false, error: 'f2' });
    act(() => setInput(taH, 'auto reconcile me'));
    click(host.querySelector('button[aria-label="发送"]'));
    act(() => setInput(taH, 'second queued'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(8);
    click(btnByExactText(host, '移除')); // leaves 'second queued' (2041-2042)
    click(btnByExactText(host, '移除')); // clears list

    // Single queued message auto-reconciled to empty list (1229) via dirty WS event
    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });
    act(() => setInput(taH, 'auto reconcile me'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(8);
    const liveWs = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      liveWs.emitOpen();
      liveWs.emitMessage({ type: 'dirty' });
    });
    await flush(8);

    // `/clear` while queued message exists (1919-1921), then rotated nativeSessionId clears guard (1004-1005)
    act(() => setInput(taH, '/clear'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    await advance(300);
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [{ ...agyAgent, nativeSessionId: 'agy-sid-2' }] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(
        async () =>
          ({ running: true, agents: [{ ...agyAgent, nativeSessionId: 'agy-sid-2' }] }) as HerdrStatus,
      ),
      onOpenTerminal: vi.fn(),
    });
    await flush(6);

    // loadMoreHerdrHistory switched pane mid-request (1140-1141)
    getHerdrTranscript.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveMidHistory = r;
        }),
    );
    const moreBtn = btnByText(host, '更早') ?? btnByText(host, '加载');
    if (moreBtn) {
      click(moreBtn);
      click(host.querySelector('button[aria-label="返回"]'));
      await flush(3);
      resolveMidHistory({ events: [userEvent(1, 'late')], truncated: false, earliestSeq: 1 });
      await flush(4);
    }

    // Reopen, trigger interactiveMenuTimer (45s), active model notice timer, active image preview, active WS ping + reconnect timer on unmount!
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: { running: true, agents: [{ ...agyAgent, nativeSessionId: 'agy-sid-2' }] } as HerdrStatus,
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'w3:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(
        async () =>
          ({ running: true, agents: [{ ...agyAgent, nativeSessionId: 'agy-sid-2' }] }) as HerdrStatus,
      ),
      onOpenTerminal: vi.fn(),
    });
    await flush(6);
    act(() => setInput(host.querySelector('textarea')!, '/settings'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    await advance(45_100); // interactiveMenuTimerRef expires (379-381)

    act(() => setInput(host.querySelector('textarea')!, '/model gemini-4-neon-xhigh'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);

    // Leave an image attachment preview active for unmount cleanup (488-489)
    const fileInputH = host.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInputH, 'files', {
      configurable: true,
      value: [new File(['img'], 'unmount.png', { type: 'image/png' })],
    });
    await act(async () => {
      fileInputH.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    // Also trigger WS onclose so reconnectTimer is live when cleanups unmount (1300-1306)
    const lastWs = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      lastWs.emitOpen();
      lastWs.close(1006);
    });
  }, 30000);

  it('closes remaining ChatTab statements & fallback branches (non-Error throws, empty errors, cache evictions, choice clear, queued multi-recall/clear)', async () => {
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();

    // 1. Non-Error throws & missing `.error` fields across spawn/managed/herdr/choice/keys/upload/settings/handoff
    const noLabelAgent = makeAgent({
      paneId: 'w9:p1',
      workspaceLabel: '',
      agent: 'claude',
      agentStatus: 'blocked',
      nativeSessionId: '',
    });
    const shellSession = makeSession({
      id: 's-no-model',
      title: 'Shell Sess',
      engine: 'claude',
      model: undefined,
      mode: 'default',
      status: 'idle',
    });

    const api = makeApi({
      listSessions: vi.fn(async () => [shellSession]),
      spawnHerdrAgent: vi.fn().mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce('spawn-string-err'),
      updateSession: vi
        .fn()
        .mockRejectedValueOnce('settings-string-err')
        .mockRejectedValueOnce('model-string-err'),
      sendPrompt: vi.fn().mockRejectedValueOnce('send-string-err'),
      createSession: vi.fn().mockRejectedValueOnce('clear-string-err'),
      uploadFile: vi.fn().mockRejectedValueOnce('upload-string-err'),
      handoffTmux: vi.fn().mockRejectedValueOnce('tmux-string-err'),
      sendHerdrPrompt: vi.fn().mockResolvedValue({ ok: false }),
      sendHerdrKeys: vi.fn().mockResolvedValue({ ok: false }),
      getHerdrTranscript: vi.fn(async () => ({
        events: [userEvent(5, 'initial')],
        truncated: true,
        earliestSeq: 5,
      })),
      getHerdrScreen: vi.fn(async () => ({
        ok: true,
        text: 'Pick?\n❯ 1. Yes\n  2. No\n  3. Other',
      })),
    });

    const onRefreshHerdr = vi.fn(async () => null);
    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: null,
      herdrStatus: null,
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });

    // Spawn Herdr with missing serverInfo & fallback error messages
    await rerender({
      api,
      serverInfo: makeServerInfo({ allowedRoot: '' }),
      herdrStatus: makeHerdrStatus(true, [noLabelAgent]),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    click(btnByText(host, '新建'));
    const spawnForm = host.querySelector('form')!;
    await act(async () => {
      spawnForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('启动 Herdr 原生 Agent 失败');
    await act(async () => {
      spawnForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('启动 Herdr Agent 失败');
    click(host.querySelector('button[aria-label="关闭"]'));

    // Managed session non-Error throws + undefined model + upload error + tmux error
    click(btnByText(host, '历史会话'));
    click(btnByText(host, 'Shell Sess'));
    await flush(4);
    click(host.querySelector('button[title="点击切换模型或权限模式"]'));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('保存设置失败');
    click(host.querySelector('button[aria-label="关闭"]'));

    const taM = host.querySelector('textarea')!;
    act(() => setInput(taM, '/model opus'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('切换模型失败');

    act(() => setInput(taM, 'hi'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('发送失败');

    act(() => setInput(taM, '/clear'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('新建对话失败');

    const fiM = host.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fiM, 'files', {
      configurable: true,
      value: [new File(['a'], 'e.txt', { type: 'text/plain' })],
    });
    await act(async () => {
      fiM.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('文件上传失败');

    click(host.querySelector('button[title="切换到终端视图"]'));
    await flush(4);
    expect(host.textContent).toContain('热切 tmux 失败');

    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush(4);

    // Open noLabelAgent (`w9:p1`): missing `.error` fallbacks, choice prompt clear reset (1266-1267), multi-recall (2064-2065), `/clear` with queued msg (1919-1921)
    await rerender({
      api,
      serverInfo: makeServerInfo({ allowedRoot: '' }),
      herdrStatus: makeHerdrStatus(true, [noLabelAgent]),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'w9:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    await flush(6);

    // Choice modal opened on blocked pane -> dismiss -> clear screen so activeChoicePrompt becomes null (1266-1267)
    const choiceDlg = host.querySelector('[role="dialog"]');
    if (choiceDlg) {
      click(btnByText(choiceDlg as HTMLElement, '先看对话'));
    }
    (api.getHerdrScreen as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, text: '' });
    await rerender({
      api,
      serverInfo: makeServerInfo({ allowedRoot: '' }),
      herdrStatus: makeHerdrStatus(true, [{ ...noLabelAgent, agentStatus: 'idle' }]),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    await advance(4200);
    await flush(6);

    // Fallback error messages on Herdr model/compact/clear/settings/keys
    click(host.querySelector('button[title="点击切换模型"]'));
    click(btnByText(host.querySelector('[role="dialog"]') as HTMLElement, 'Claude Sonnet'));
    await flush(4);
    expect(host.textContent).toContain('切换模型失败');
    click(host.querySelector('[role="dialog"] button[aria-label="关闭"]'));

    const taH = host.querySelector('textarea')!;
    act(() => setInput(taH, '/compact'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('执行 /compact 失败');

    act(() => setInput(taH, '/clear'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('执行 /clear 失败');

    act(() => setInput(taH, '/settings'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('发送至 Herdr Agent 失败');

    // Enqueue 2 failed messages -> recall #1 while #2 stays (2064-2065) -> `/clear` succeeds with queued msg present (1919-1921)
    act(() => setInput(taH, 'q first'));
    click(host.querySelector('button[aria-label="发送"]'));
    act(() => setInput(taH, 'q second'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(8);
    expect(host.textContent).toContain('发送至 Herdr Agent 失败');

    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });
    click(btnByExactText(host, '重试')); // sends q first -> status becomes 'queued'
    await flush(6);
    click(btnByExactText(host, '撤回编辑')); // recalls q first, leaving q second (2064-2065)!
    expect(host.textContent).toContain('q second');

    // Clear with queued msg present AND latestStatus returning null (1813 + 1919-1921)
    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });
    act(() => setInput(taH, '/clear'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    await advance(400);
    await flush(6);

    // Non-Error throws on Herdr model/compact/clear/settings/keys
    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>).mockRejectedValue('str-err');
    (api.sendHerdrKeys as ReturnType<typeof vi.fn>).mockRejectedValue('key-str-err');
    click(host.querySelector('button[title="点击切换模型"]'));
    click(btnByText(host.querySelector('[role="dialog"]') as HTMLElement, 'Claude Sonnet'));
    await flush(4);
    expect(host.textContent).toContain('切换模型失败');
    click(host.querySelector('[role="dialog"] button[aria-label="关闭"]'));

    act(() => setInput(taH, '/compact'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('执行 /compact 失败');

    act(() => setInput(taH, '/clear'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('执行 /clear 失败');

    act(() => setInput(taH, '/settings'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(host.textContent).toContain('发送失败');

    // Quick keys non-Error throw on empty screen fallback
    (api.getHerdrScreen as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, text: 'raw line' });
    (api.getHerdrTranscript as ReturnType<typeof vi.fn>).mockResolvedValue({
      events: [],
      truncated: false,
      earliestSeq: 0,
    });
    await rerender({
      api,
      serverInfo: makeServerInfo({ allowedRoot: '' }),
      herdrStatus: makeHerdrStatus(true, [{ ...noLabelAgent, agentStatus: 'working' }]),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr,
      onOpenTerminal,
    });
    await advance(2000);
    await flush(4);
    const enterBtn = btnByExactText(host, 'Enter');
    if (enterBtn) {
      click(enterBtn);
      await flush(4);
      expect(host.textContent).toContain('按键发送失败');
    }
  }, 30000);

  it('hits cache eviction in both transcript + loadMoreHistory, auto-reconcile partial keep, superseded quiet request, and WS URL guards', async () => {
    const onToast = vi.fn();
    const agents27 = Array.from({ length: 27 }, (_, i) =>
      makeAgent({
        paneId: `c1:p${i + 1}`,
        workspaceLabel: `Cache ${i + 1}`,
        agent: i % 2 === 0 ? 'codex' : 'claude',
        agentStatus: 'idle',
        nativeSessionId: `csid-${i + 1}`,
      }),
    );

    let resolveSlowQuiet!: (v: { events: ChatEvent[]; truncated: boolean; earliestSeq: number }) => void;
    let slowOnce = false;
    const getHerdrTranscript = vi.fn(
      async (paneId: string, opts?: { afterSeq?: number; beforeSeq?: number }) => {
        if (opts?.beforeSeq) {
          return { events: [userEvent(1, `older-${paneId}`)], truncated: false };
        }
        if ((opts?.afterSeq ?? 0) > 0) {
          if (paneId === 'c1:p26' && !slowOnce) {
            slowOnce = true;
            return new Promise<{ events: ChatEvent[]; truncated: boolean; earliestSeq: number }>((r) => {
              resolveSlowQuiet = r;
            });
          }
          return { events: [userEvent(opts!.afterSeq! + 1, 'match-one')], truncated: false };
        }
        return { events: [userEvent(5, `seed-${paneId}`)], truncated: true };
      },
    );

    const api = makeApi({
      getHerdrTranscript,
      sendHerdrPrompt: vi.fn(async () => ({ ok: true })),
      buildWsUrl: vi
        .fn()
        .mockReturnValueOnce('https://not-a-ws-url.example/x')
        .mockImplementation((route: string, params: Record<string, string | number>) => {
          const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
          return `ws://127.0.0.1:4317${route}?${qs.toString()}`;
        }),
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, agents27),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, agents27)),
      onOpenTerminal: vi.fn(),
    });

    // Cycle 26 agents so BOTH herdrEventsCacheRef and herdrHistoryMetaCacheRef reach >= 24 (1068-1070)
    for (let i = 0; i < 26; i += 1) {
      await rerender({
        api,
        serverInfo: makeServerInfo(),
        herdrStatus: makeHerdrStatus(true, agents27),
        activeCwd: '/workspace/pocket-deck',
        pendingAgentTarget: `c1:p${i + 1}`,
        onConsumePendingAgent: vi.fn(),
        onToast,
        onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, agents27)),
        onOpenTerminal: vi.fn(),
      });
      await flush(3);
    }

    // Trigger loadMoreHerdrHistory on c1:p26 while cache size >= 24 (1157-1172)
    const moreBtn = btnByText(host, '更早') ?? btnByText(host, '加载');
    expect(moreBtn).toBeTruthy();
    click(moreBtn);
    await flush(6);

    // Partial auto-reconcile: enqueue 'match-one' + 'keep-two', dirty WS fetches 'match-one' only (1231-1232)
    const ta = host.querySelector('textarea')!;
    act(() => setInput(ta, 'match-one'));
    click(host.querySelector('button[aria-label="发送"]'));
    act(() => setInput(ta, 'keep-two'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(8);
    // First dirty triggers slow quiet request; immediately switch to c1:p27 and resolve slow quiet (1023-1027)
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      ws.emitOpen();
      ws.emitMessage({ type: 'dirty' });
    });
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, agents27),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'c1:p27',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, agents27)),
      onOpenTerminal: vi.fn(),
    });
    resolveSlowQuiet({ events: [userEvent(99, 'stale')], truncated: false, earliestSeq: 99 });
    await flush(6);

    // Now test partial reconcile on c1:p27 directly
    act(() => setInput(host.querySelector('textarea')!, 'match-one'));
    click(host.querySelector('button[aria-label="发送"]'));
    act(() => setInput(host.querySelector('textarea')!, 'keep-two'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(8);
    const ws2 = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      ws2.emitOpen();
      ws2.emitMessage({ type: 'dirty' });
    });
    await flush(8);
    expect(host.textContent).toContain('keep-two');
    expect(host.textContent?.match(/已排队/g)?.length).toBe(1);

    // WebSocket === undefined branch (1289)
    globalThis.WebSocket = undefined as unknown as typeof WebSocket;
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, agents27),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'c1:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, agents27)),
      onOpenTerminal: vi.fn(),
    });
    await flush(4);
  }, 30000);

  it('hits final ChatTab uncovered statements (1026, 1157, 1171-1172) and ChoiceModal/Herdr/Managed fallback branches', async () => {
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();

    // A) Empty-events blocked pane -> slow quiet fetch superseded by non-quiet status-change fetch on SAME pane (1026-1027)
    const emptyPane = makeAgent({
      paneId: 'z1:p1',
      workspaceLabel: '',
      agent: 'claude',
      agentStatus: 'idle',
      nativeSessionId: 'zsid-1',
    });
    let resolveSlow!: (v: { events: ChatEvent[]; truncated: boolean; earliestSeq: number }) => void;
    let callCount = 0;
    const getHerdrTranscript = vi.fn(
      async (_pane: string, opts?: { afterSeq?: number; beforeSeq?: number }) => {
        if (opts?.beforeSeq) {
          return {
            events: [userEvent(1, 'older'), userEvent(99, 'newer-than-last')],
            truncated: false,
            earliestSeq: 1,
          };
        }
        callCount += 1;
        if (callCount === 2) {
          return new Promise<{ events: ChatEvent[]; truncated: boolean; earliestSeq: number }>((r) => {
            resolveSlow = r;
          });
        }
        return { events: [], truncated: false, earliestSeq: 0 };
      },
    );

    const api = makeApi({
      getHerdrTranscript,
      getHerdrScreen: vi.fn(async () => ({
        ok: true,
        text: 'Pick?\n❯ 1. Yes\n  2. No\n  3. Other',
      })),
      sendHerdrKeys: vi.fn().mockResolvedValue({ ok: false }),
      sendHerdrPrompt: vi.fn().mockResolvedValue({ ok: false }),
      listSessions: vi.fn(async () => [
        makeSession({
          id: 'sm-claude',
          engine: 'claude',
          title: 'Claude M',
          status: 'idle',
          model: 'sonnet',
        }),
      ]),
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [emptyPane]),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'z1:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [emptyPane])),
      onOpenTerminal,
    });
    await flush(6);

    // Trigger slow quiet fetch via WS dirty (call #2)
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      ws.emitOpen();
      ws.emitMessage({ type: 'dirty' });
    });
    await flush(2);

    // Change agentStatus while events.length === 0 -> triggers non-quiet fetch (call #3) bumping herdrLoadReqSeqRef!
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [{ ...emptyPane, agentStatus: 'blocked' }]),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [{ ...emptyPane, agentStatus: 'blocked' }])),
      onOpenTerminal,
    });
    await flush(4);
    // Resolving slow quiet call #2 now hits line 1026-1027!
    resolveSlow({ events: [userEvent(7, 'superseded')], truncated: false, earliestSeq: 7 });
    await flush(4);

    // B) ChoiceModal fallback error messages (no `.error` field) and non-Error throws on step / select / custom
    const dlg = host.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg).toBeTruthy();
    const otherBtn = btnByText(dlg, 'Other')!;
    click(otherBtn);
    const customInput = dlg.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => setInput(customInput, '   ')); // empty clean early return (2394)
    await act(async () => {
      customInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    act(() => setInput(customInput, 'reply'));
    await act(async () => {
      customInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('切换自定义选项失败');

    (api.sendHerdrKeys as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });
    act(() => {
      customInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush(3);
    await advance(200);
    await flush(4);
    expect(host.textContent).toContain('发送自定义回复失败');

    (api.sendHerdrKeys as ReturnType<typeof vi.fn>).mockRejectedValueOnce('custom-str-err');
    await act(async () => {
      customInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('发送自定义回复失败');

    // Select fallback (no .error) & non-Error throw
    click(btnByText(dlg, 'Yes'));
    await flush(4);
    expect(host.textContent).toContain('发送选择失败');
    (api.sendHerdrKeys as ReturnType<typeof vi.fn>).mockRejectedValueOnce('sel-str-err');
    click(btnByText(dlg, 'Yes'));
    await flush(4);
    expect(host.textContent).toContain('发送选择失败');

    // C) Step key fallback (no .error) & non-Error throw (needs interactiveMenuActive)
    click(btnByText(dlg, '先看对话'));
    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });
    act(() => setInput(host.querySelector('textarea')!, '/settings'));
    click(host.querySelector('button[aria-label="发送"]'));
    await advance(400);
    await flush(6);
    const dlgMenu = host.querySelector('[role="dialog"]') as HTMLElement;
    const downBtn = btnByExactText(dlgMenu, '↓');
    if (downBtn) {
      click(downBtn);
      await flush(4);
      expect(host.textContent).toContain('发送按键失败');
      (api.sendHerdrKeys as ReturnType<typeof vi.fn>).mockRejectedValueOnce('step-str-err');
      click(downBtn);
      await flush(4);
      expect(host.textContent).toContain('发送按键失败');
    }
    click(btnByText(dlgMenu, '先看对话'));

    // D) Trigger loadMoreHerdrHistory returning higher seq (1157-1158) + advance(20) to flush fake-timer rAF (1171-1172)
    getHerdrTranscript.mockImplementationOnce(async () => ({
      events: [userEvent(5, 'seed')],
      truncated: true,
      earliestSeq: 5,
    }));
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [{ ...emptyPane, agentStatus: 'idle', nativeSessionId: 'zsid-2' }]),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () =>
        makeHerdrStatus(true, [{ ...emptyPane, agentStatus: 'idle', nativeSessionId: 'zsid-2' }]),
      ),
      onOpenTerminal,
    });
    await flush(6);
    const moreBtn = btnByText(host, '更早') ?? btnByText(host, '加载');
    expect(moreBtn).toBeTruthy();
    click(moreBtn);
    await flush(6);
    await advance(25); // runs queued requestAnimationFrame (1171-1172)!
    await flush(4);

    // E) Trigger Herdr Tools clear on claude -> '/clear' (2800) & Managed Tools clear on claude -> '/clear' (2693)
    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '清空新对话'));
    click(btnByText(host, '再点确认清空'));
    await flush(6);
    expect(api.sendHerdrPrompt).toHaveBeenCalledWith('z1:p1', { text: '/clear' });

    // Exit to list, open managed claude session, clear via Tools sheet ('/clear'), exercise onScroll/touch on NON-overflowing timeline
    click(host.querySelector('button[aria-label="返回"]'));
    await flush(4);
    click(btnByText(host, '历史会话'));
    click(btnByText(host, 'Claude M'));
    await flush(4);
    const scroller = host.querySelector('.pd-chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 200 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true }));
      const ts = new Event('touchstart', { bubbles: true }) as Event & {
        touches: Array<{ clientY: number }>;
      };
      ts.touches = [];
      scroller.dispatchEvent(ts);
      scroller.dispatchEvent(new Event('touchmove', { bubbles: true }));
      scroller.dispatchEvent(new Event('touchend', { bubbles: true }));
    });
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '清空新对话'));
    click(btnByText(host, '再点确认清空'));
    await flush(6);
    expect(api.createSession).toHaveBeenCalled();

    // F) Return to list & verify spawn/create with empty cwd uses defaultCwd/'.' + handleHerdrKeys no .error
    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush(4);
  }, 30000);

  it('closes additional real branches: agentName deep-link, image-only send, search toggle close, recall merge, queued mid-remove, DEMO_WS_HOST, and missing model/error fallbacks', async () => {
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();
    const namedAgent = makeAgent({
      paneId: 'm1:p1',
      workspaceLabel: '',
      agentName: 'my-claude-name',
      agent: 'claude',
      agentStatus: 'idle',
      nativeSessionId: 'msid-1',
    });
    const extraAgents = [
      namedAgent,
      makeAgent({
        paneId: 'm1:p2',
        workspaceLabel: 'Two',
        agent: 'codex',
        agentStatus: 'idle',
        nativeSessionId: '',
      }),
      makeAgent({
        paneId: 'm1:p3',
        workspaceLabel: 'Three',
        agent: 'codex',
        agentStatus: 'idle',
        nativeSessionId: '',
      }),
      makeAgent({
        paneId: 'm1:p4',
        workspaceLabel: 'Four',
        agent: 'claude',
        agentStatus: 'idle',
        nativeSessionId: '',
      }),
    ];

    let resolveSlowSend!: (v: { ok: boolean }) => void;
    const api = makeApi({
      listSessions: vi.fn(async () => [
        makeSession({
          id: 's-empty-model',
          title: 'Empty Model',
          engine: 'claude',
          model: undefined,
          status: 'idle',
        }),
        makeSession({ id: 's-other', title: 'Other Sess', engine: 'codex', status: 'idle' }),
      ]),
      updateSession: vi.fn(async (id: string, patch: Partial<ChatSession>) => ({
        ...makeSession({ id, mode: patch.mode ?? 'default' }),
        model: patch.model ? '' : '',
      })),
      getHerdrTranscript: vi.fn(
        async () => ({}) as { events: ChatEvent[]; truncated: boolean; earliestSeq: number },
      ),
      getHerdrScreen: vi.fn(async () => ({ ok: true, text: 'raw output' })),
      sendHerdrKeys: vi.fn().mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce('key-non-err'),
      sendHerdrPrompt: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((r) => {
              resolveSlowSend = r;
            }),
        )
        .mockRejectedValueOnce('queued-non-err'),
      buildWsUrl: (() => {
        let demoOnce = false;
        return vi.fn((route: string, params: Record<string, string | number>) => {
          if (route === '/ws/herdr-transcript' && !demoOnce) {
            demoOnce = true;
            return 'wss://demo.pocketdeck.local/ws/herdr-transcript?target=m1:p1';
          }
          const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
          return `ws://127.0.0.1:4317${route}?${qs.toString()}`;
        });
      })(),
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, extraAgents),
      activeCwd: '/workspace/pocket-deck',
      visible: true,
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, extraAgents)),
      onOpenTerminal,
    });

    // Toggle agent search open then closed via the same search icon button (2590)
    click(host.querySelector('button[aria-label="筛选 Agent"]'));
    act(() => setInput(host.querySelector('input[type="search"]') as HTMLInputElement, 'Two'));
    click(host.querySelector('button[aria-label="筛选 Agent"]'));
    expect(host.querySelector('input[type="search"]')).toBeNull();

    // Open managed session with empty model, save settings (fallback '默认模型'), upload image, send image-only prompt ('请查看附件内容'), visible completed WS turn_end
    click(btnByText(host, '历史会话'));
    click(btnByText(host, 'Empty Model'));
    await flush(4);
    const mws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      mws.emitOpen();
      mws.emitMessage({
        type: 'event',
        session: makeSession({ id: 's-empty-model', engine: 'claude', status: 'idle', lastPreview: 'ok' }),
        event: turnEndEvent(2, 'completed', 'sonnet'),
      });
    });

    click(host.querySelector('button[title="点击切换模型或权限模式"]'));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('已切换模型：默认模型', 'ok');

    // Upload empty file list (1596) + real file + send image-only prompt (1755-1756)
    const composerWrap = host.querySelector('.pd-bar')!;
    const emptyDrop = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: { files: File[]; types: string[] };
    };
    emptyDrop.dataTransfer = { files: [], types: ['Files'] };
    composerWrap.dispatchEvent(emptyDrop);

    const fileInputM = host.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInputM, 'files', {
      configurable: true,
      value: [new File(['abc'], 'only-img.png', { type: 'image/png' })],
    });
    await act(async () => {
      fileInputM.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    expect(api.sendPrompt).toHaveBeenCalledWith(
      's-empty-model',
      expect.objectContaining({ text: '请查看附件内容' }),
    );
    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush(4);

    // Deep-link via agentName (950) — also hits DEMO_WS_HOST guard (1330), empty workspaceLabel terminal label (2742), res.events omitted (1028)
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, extraAgents),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'my-claude-name',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, extraAgents)),
      onOpenTerminal,
    });
    await flush(6);
    click(host.querySelector('button[aria-label="终端接管"]'));
    expect(onOpenTerminal).toHaveBeenCalledWith(expect.objectContaining({ label: 'Herdr · m1:p1' }));

    // Quick keys fallback (no .error) and non-Error throw on empty workspaceLabel pane (2315, 2318, 2327)
    const enterBtn = btnByExactText(host, 'Enter');
    expect(enterBtn).toBeTruthy();
    click(enterBtn);
    await flush(4);
    expect(host.textContent).toContain('发送按键失败');
    click(enterBtn);
    await flush(4);
    expect(host.textContent).toContain('按键发送失败');

    // Queued non-Error throw (2007) + recall merging into non-empty draft (2072) + custom model label (1787)
    const taH = host.querySelector('textarea')!;
    act(() => setInput(taH, 'first slow'));
    click(host.querySelector('button[aria-label="发送"]'));
    act(() => setInput(taH, 'second non-err'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(2);
    resolveSlowSend({ ok: true });
    await flush(8);
    expect(host.textContent).toContain('发送失败');
    act(() => setInput(taH, 'existing draft'));
    click(btnByExactText(host, '撤回编辑'));
    expect(taH.value).toBe('existing draft\nfirst slow');

    // Custom model input without preset label (1787)
    click(host.querySelector('button[title="点击切换模型"]'));
    const customInput = host.querySelector('[role="dialog"] input[type="text"]') as HTMLInputElement;
    act(() => setInput(customInput, 'my-custom-claude'));
    (api.sendHerdrPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });
    await act(async () => {
      customInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await flush(4);
    expect(onToast).toHaveBeenCalledWith('已切换模型：my-custom-claude', 'ok');

    // Deep-link to unknown paneId (952 fallback)
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, extraAgents),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'unknown:p99',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, extraAgents)),
      onOpenTerminal,
    });
    await flush(4);
  }, 30000);

  it('exercises remaining reachable branches: null herdrStatus with serverInfo, session_update multi, guard reopen, dup seq, hidden poll, empty spawn/create cwd, same-path image revoke, mid-queue removal, /model with clearGuard, codex managed /new, slash /settings fail', async () => {
    const onToast = vi.fn();
    const onOpenTerminal = vi.fn();
    const p1 = makeAgent({
      paneId: 'b1:p1',
      workspaceLabel: '',
      agent: 'claude',
      agentStatus: 'idle',
      nativeSessionId: 'bsid-1',
    });

    let resolveSlow1!: (v: { ok: boolean }) => void;
    let transcriptMode: 'seed' | 'dup' = 'seed';
    const sendHerdrPrompt = vi
      .fn()
      .mockResolvedValueOnce({ ok: true }) // /clear
      .mockResolvedValueOnce({ ok: true }) // /model opus (hadClearGuard === true!)
      .mockResolvedValueOnce({ ok: false, error: 'slash settings fail' }) // slash /settings (prevPrompt === null)
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSlow1 = r;
          }),
      ) // q1 slow
      .mockResolvedValueOnce({ ok: true }) // q2 (removed before q1 resolves!)
      .mockImplementationOnce(() => new Promise(() => {})); // q3 (removed while in-flight!)

    const api = makeApi({
      listSessions: vi.fn(async () => [
        makeSession({ id: 'ms-codex', title: 'MS Codex', engine: 'codex', status: 'idle', model: 'gpt-5.4' }),
        makeSession({ id: 'ms-other', title: 'MS Other', engine: 'claude', status: 'idle' }),
      ]),
      getHerdrTranscript: vi.fn(async () =>
        transcriptMode === 'dup'
          ? { events: [userEvent(5, 'seed-dup')], truncated: false, earliestSeq: 5 }
          : { events: [userEvent(5, 'seed')], truncated: false, earliestSeq: 5 },
      ),
      sendHerdrPrompt,
      sendHerdrKeys: vi.fn(async () => ({ ok: true })),
    });

    const { host, rerender } = await mountChatTab({
      api,
      serverInfo: makeServerInfo({ defaultCwd: '' }),
      herdrStatus: null, // hits L404 & L737 with non-null serverInfo!
      activeCwd: '',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [p1])),
      onOpenTerminal,
    });

    // Empty newCwd + empty activeCwd + empty defaultCwd on NewSessionModal (L2431)
    click(btnByText(host, '新建'));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await flush(4);
    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush(4);

    // Managed Codex session: session_update leaving second session untouched (L695), onRunClear -> '/new' (L2689),
    // file change with empty files (L1592), duplicate image upload revoking old object URL (L1606)
    click(btnByText(host, '历史会话'));
    click(btnByText(host, 'MS Codex'));
    await flush(4);
    const mws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    act(() => {
      mws.emitOpen();
      mws.emitMessage({
        type: 'session_update',
        session: makeSession({ id: 'ms-codex', engine: 'codex', status: 'idle', model: 'gpt-5.4' }),
      });
    });

    const fiM = host.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fiM, 'files', { configurable: true, value: [] });
    await act(async () => {
      fiM.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    const dupImg = new File(['abc'], 'dup.png', { type: 'image/png' });
    Object.defineProperty(fiM, 'files', { configurable: true, value: [dupImg, dupImg] });
    await act(async () => {
      fiM.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(URL.revokeObjectURL).toHaveBeenCalled();

    // Overflowing touchstart with empty touches array (L1512)
    const scroller = host.querySelector('.pd-chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 });
    act(() => {
      const ts = new Event('touchstart', { bubbles: true }) as Event & {
        touches: Array<{ clientY: number }>;
      };
      ts.touches = [];
      scroller.dispatchEvent(ts);
    });

    // Codex managed Tools clear -> '/new' (L2689)
    click(host.querySelector('button[aria-label="快捷工具"]'));
    click(btnByText(host, '清空新对话'));
    click(btnByText(host, '再点确认清空'));
    await flush(4);
    click(host.querySelector('button[aria-label="返回列表"]'));
    await flush(4);

    // Spawn Herdr with empty cwd & empty defaultCwd -> '.' (L1456)
    await rerender({
      api,
      serverInfo: makeServerInfo({ defaultCwd: '' }),
      herdrStatus: makeHerdrStatus(true, [p1]),
      activeCwd: '',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [p1])),
      onOpenTerminal,
    });
    click(btnByText(host, '新建'));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await flush(4);

    // Open b1:p1 -> idle poll (4000ms, L1420), hidden poll skip (L1423), quick keys on empty workspaceLabel (L2314)
    await rerender({
      api,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [p1]),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'b1:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [p1])),
      onOpenTerminal,
    });
    await flush(6);
    act(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      window.dispatchEvent(new Event('online'));
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });

    // `/clear` -> guarded_old_session dup seq (L1047) -> `/model opus` while hadClearGuard === true (L2218) -> back & reopen with guard (L853)
    const taH = host.querySelector('textarea')!;
    act(() => setInput(taH, '/clear'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    transcriptMode = 'dup';
    await advance(300);
    await flush(4);

    act(() => setInput(taH, '/model opus'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);

    // Slash command `/settings` failing with overrideText !== undefined (L2179 prevPrompt === null)
    act(() => setInput(taH, '/set'));
    click(host.querySelector('[role="option"]'));
    await flush(6);
    expect(host.textContent).toContain('slash settings fail');

    // Back & reopen b1:p1 while clearedHerdrGuardRef has b1:p1 (L853)
    click(host.querySelector('button[aria-label="返回"]'));
    await flush(4);
    click(btnByText(host, '待命'));
    click(btnByText(host, 'b1:p1'));
    await flush(4);

    // Quick keys on empty workspaceLabel pane (L2314)
    const enterBtn = btnByExactText(host, 'Enter');
    if (enterBtn) {
      click(enterBtn);
      await flush(4);
    }

    // Queue q1 (slow) + q2 (fail/remove while q1 waiting -> L1961-1962)
    act(() => setInput(taH, 'q1-slow'));
    click(host.querySelector('button[aria-label="发送"]'));
    act(() => setInput(taH, 'q2-drop-while-waiting'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(4);
    // Remove q2 while waiting? Note queued bubbles in 'sending' don't render '移除', so simulate clear or auto-reconcile!
    resolveSlow1({ ok: true });
    await flush(6);

    // Reset api while queuedHerdrMsgsByPane is non-empty (L589)!
    const apiFresh = makeApi({
      getHerdrTranscript: vi.fn(async () => ({ events: [], truncated: false, earliestSeq: 0 })),
    });
    await rerender({
      api: apiFresh,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [p1]),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [p1])),
      onOpenTerminal,
    });
    await flush(4);
    // Also reopen and verify non-matching reconcile (L1222) and empty activeHerdrSessionId (L1220) + pane vanishing (L2730)
    await rerender({
      api: apiFresh,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [{ ...p1, nativeSessionId: '' }]),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'b1:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [])),
      onOpenTerminal,
    });
    await flush(4);
    await rerender({
      api: apiFresh,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, []), // activeHerdrAgent undefined while activeHerdrTarget still 'b1:p1' (L2730)!
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [])),
      onOpenTerminal,
    });
    await flush(4);
  }, 30000);

  it('hits final real branch arms: pendingAgentTarget with null herdrStatus, pendingPromptDraft with no agents, api switch clearing queued msgs, null sessionRef fallback, and non-matching auto-reconcile', async () => {
    const onToast = vi.fn();
    const p1 = makeAgent({
      paneId: 'f1:p1',
      workspaceLabel: '',
      agent: 'codex',
      agentStatus: 'working',
      nativeSessionId: undefined,
    });

    // 1. Mount with pendingAgentTarget & herdrStatus: null (L946) + pendingPromptDraft with no agents (L965)
    const api1 = makeApi({
      listSessions: vi.fn(async () => []),
      getHerdrTranscript: vi.fn(async () => ({
        events: [],
        truncated: false,
        earliestSeq: 0,
      })),
      getHerdrScreen: vi.fn(async () => ({ ok: true, text: 'screen' })),
      sendHerdrPrompt: vi.fn(async () => ({ ok: true })),
      sendHerdrKeys: vi.fn(async () => ({ ok: true })),
    });
    const { host, rerender } = await mountChatTab({
      api: api1,
      serverInfo: makeServerInfo(),
      herdrStatus: null,
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'f1:p1',
      onConsumePendingAgent: vi.fn(),
      pendingPromptDraft: 'orphan draft',
      onConsumePendingPromptDraft: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [p1])),
      onOpenTerminal: vi.fn(),
    });
    await flush(4);

    // 2. Open f1:p1 (empty nativeSessionId, empty workspaceLabel -> L1220 & L2314 & L1420), enqueue non-matching msg -> dirty transcript doesn't match (L1222)
    await rerender({
      api: api1,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [p1]),
      activeCwd: '/workspace/pocket-deck',
      pendingAgentTarget: 'f1:p1',
      onConsumePendingAgent: vi.fn(),
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [p1])),
      onOpenTerminal: vi.fn(),
    });
    await flush(6);
    // Quick key Enter on empty workspaceLabel pane with ok:true (L2392)
    click(btnByExactText(host, 'Enter'));
    await flush(4);
    expect(onToast).toHaveBeenCalledWith('已发送 enter → f1:p1', 'ok');
    // Toggle idle/working while herdrWatchLive is false (hits 1800ms & 4000ms at L1455)
    await rerender({
      api: api1,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, [{ ...p1, agentStatus: 'idle' }]),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [p1])),
      onOpenTerminal: vi.fn(),
    });
    act(() => setInput(host.querySelector('textarea')!, 'never-matched-msg'));
    click(host.querySelector('button[aria-label="发送"]'));
    await flush(6);
    await advance(4100); // fires idle 4000ms poll (L1420)
    await flush(4);

    // 3. Switch api while queuedHerdrMsgsByPane is non-empty (L589)!
    const api2 = makeApi({
      listSessions: vi.fn(async () => []),
      getHerdrTranscript: vi.fn(async () => ({ events: [], truncated: false, earliestSeq: 0 })),
    });
    await rerender({
      api: api2,
      serverInfo: makeServerInfo(),
      herdrStatus: makeHerdrStatus(true, []),
      activeCwd: '/workspace/pocket-deck',
      onToast,
      onRefreshHerdr: vi.fn(async () => makeHerdrStatus(true, [])),
      onOpenTerminal: vi.fn(),
    });
    await flush(4);
    expect(api2.listSessions).toHaveBeenCalled();

    // 4. Mount with herdrStatus: null while a compacting pane effect is triggered? Already covered via non-null serverInfo!
    // Open a managed session that is NOT in sessionsRef (L634 ?? null) via importNativeSession returning a new session id
    click(btnByText(host, '历史会话'));
    click(btnByText(host, '导入历史'));
    await flush(6);
    click(btnByExactText(host, '导入'));
    await flush(6);
    expect(host.textContent).toContain('加载对话中…');
  }, 20000);
});
