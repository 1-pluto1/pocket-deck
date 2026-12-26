import type { HerdrStatus, RemoteGpuResponse, ServerInfo, ServerProfile } from '@pocket-deck/shared';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hoisted = vi.hoisted(() => ({
  backHandlers: [] as Array<{ enabled: boolean; cb: () => void }>,
  jsqrMock: vi.fn(),
  forceReloadMock: vi.fn(async () => {}),
  localNotifyStatusMock: vi.fn(async () => 'prompt' as 'granted' | 'denied' | 'prompt' | 'unsupported'),
  sendTestLocalMock: vi.fn(async () => ({
    ok: true,
    permission: 'granted' as 'granted' | 'denied' | 'prompt' | 'unsupported',
    message: 'ok',
  })),
  notifyAgentEventMock: vi.fn(async (_ev?: unknown) => {}),
  isNativeMock: vi.fn(() => false),
  networkListenerCb: null as ((s: { connected: boolean }) => void) | null,
  networkRemoveMock: vi.fn(async () => {}),
  networkAddShouldReject: false,
  networkAddShouldDelay: false,
  networkResolveFn: null as (() => void) | null,
  lastChatProps: null as Record<string, unknown> | null,
  lastTerminalProps: null as Record<string, unknown> | null,
  lastWorkspaceProps: null as Record<string, unknown> | null,
  lastUsageProps: null as Record<string, unknown> | null,
  demoModeValue: false,
}));

vi.mock('jsqr', () => ({
  default: (...args: unknown[]) => hoisted.jsqrMock(...args),
}));

vi.mock('@capacitor/network', () => ({
  Network: {
    addListener: vi.fn((_ev: string, cb: (s: { connected: boolean }) => void) => {
      hoisted.networkListenerCb = cb;
      if (hoisted.networkAddShouldReject) {
        return Promise.reject(new Error('no network plugin'));
      }
      if (hoisted.networkAddShouldDelay) {
        return new Promise((resolve) => {
          hoisted.networkResolveFn = () => resolve({ remove: hoisted.networkRemoveMock });
        });
      }
      return Promise.resolve({ remove: hoisted.networkRemoveMock });
    }),
  },
}));

vi.mock('../lib/android-bridge', () => ({
  useAndroidBack: vi.fn((enabled: boolean, cb: () => void) => {
    hoisted.backHandlers.push({ enabled, cb });
  }),
  syncNativeSystemBars: vi.fn(),
}));

vi.mock('../lib/pwa-update', () => ({
  forceReloadWebApp: () => hoisted.forceReloadMock(),
}));

vi.mock('../lib/notifications', () => ({
  getLocalNotificationStatus: () => hoisted.localNotifyStatusMock(),
  sendTestLocalNotification: () => hoisted.sendTestLocalMock(),
  notifyAgentEvent: (ev: unknown) => hoisted.notifyAgentEventMock(ev),
  isNativePlatform: () => hoisted.isNativeMock(),
}));

vi.mock('../lib/demo-env', () => ({
  DEMO_SERVER_PROFILE: {
    id: 'demo-srv',
    name: 'Demo Node',
    baseUrl: 'https://demo.invalid',
    token: 'demo-token',
    lastConnectedAt: '2026-12-01T00:00:00.000Z',
  },
  isDemoMode: () => hoisted.demoModeValue,
}));

vi.mock('../components/ChatTab', () => ({
  ChatTab: (props: Record<string, unknown>) => {
    hoisted.lastChatProps = props;
    return createElement('div', { 'data-testid': 'chat-tab' }, 'ChatTabMock');
  },
}));

vi.mock('../components/TerminalTab', () => ({
  TerminalTab: (props: Record<string, unknown>) => {
    hoisted.lastTerminalProps = props;
    return createElement('div', { 'data-testid': 'terminal-tab' }, 'TerminalTabMock');
  },
}));

vi.mock('../components/WorkspaceTab', () => ({
  WorkspaceTab: (props: Record<string, unknown>) => {
    hoisted.lastWorkspaceProps = props;
    return createElement('div', { 'data-testid': 'workspace-tab' }, 'WorkspaceTabMock');
  },
}));

vi.mock('../components/UsageTab', () => ({
  UsageTab: (props: Record<string, unknown>) => {
    hoisted.lastUsageProps = props;
    return createElement('div', { 'data-testid': 'usage-tab' }, 'UsageTabMock');
  },
}));

import { App } from '../App';
import { DirectoryPickerSheet, DirectorySelectorField } from '../components/DirectoryPicker';
import { PairingSheet } from '../components/PairingSheet';
import { ServersTab } from '../components/ServersTab';
import {
  filterGpuTargets,
  formatSshEndpoint,
  GpuMachinePickerModal,
  GpuSection,
  type GpuTargetOption,
  summarizeGpuOptionStatus,
} from '../components/servers/GpuSection';
import * as apiMod from '../lib/api';
import { PocketDeckApi } from '../lib/api';
import * as notifyRulesMod from '../lib/notify-rules';
import { saveLocalNotifyPrefs, upsertServer } from '../lib/storage';
import type { WorkspaceSuggestion } from '../lib/workspace-picker';

const cleanups: Array<() => void> = [];

function mount(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  const handle = {
    host,
    rerender: (next: React.ReactElement) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
  cleanups.push(handle.unmount);
  return handle;
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function makeHerdr(): HerdrStatus {
  return {
    available: true,
    running: true,
    sessions: [],
    workspaces: [],
    panes: [],
    notifyEventSeq: 1,
    agents: [
      {
        paneId: 'w1:p1',
        workspaceId: 'w1',
        workspaceLabel: 'Claude App',
        tabId: 't1',
        agent: 'claude',
        agentName: 'Claude Code',
        agentStatus: 'blocked',
        cwd: '/workspace/app',
        focused: true,
      },
      {
        paneId: 'w2:p1',
        workspaceId: 'w2',
        workspaceLabel: 'Codex API',
        tabId: 't2',
        agent: 'codex',
        agentName: 'Codex',
        agentStatus: 'working',
        cwd: '/workspace/api',
        focused: false,
      },
    ],
  };
}

function makeServerInfo(overrides: Partial<ServerInfo> = {}): ServerInfo {
  return {
    version: '0.3.2',
    hostname: 'devbox',
    alias: '主力开发机',
    platform: 'linux',
    arch: 'x64',
    defaultCwd: '/workspace/app',
    allowedRoot: '/workspace',
    workspaces: ['/workspace/app', '/workspace/api'],
    engines: [
      {
        id: 'claude',
        label: 'Claude Code',
        available: true,
        path: '/usr/local/bin/claude',
        version: '1.0.5',
        supportsResume: true,
        supportsImages: true,
        modes: ['default', 'plan'],
      },
      {
        id: 'codex',
        label: 'Codex',
        available: true,
        path: '/usr/local/bin/codex',
        version: '0.9.1',
        supportsResume: true,
        supportsImages: false,
        modes: ['default'],
      },
      {
        id: 'agy',
        label: 'AGY',
        available: false,
        supportsResume: false,
        supportsImages: false,
        modes: ['default'],
      },
    ],
    sshHosts: [
      { alias: 'a40', hostname: '10.0.1.20', user: 'dev', port: 2220 },
      { alias: 'h100', hostname: '10.0.1.21', user: 'root' },
    ],
    herdr: makeHerdr(),
    tailscale: { available: true, online: true, selfIp: '100.64.0.1', peers: [] },
    system: {
      cpuCount: 8,
      loadAvg: [1.23, 0.9, 0.5],
      memTotalBytes: 16 * 1024 ** 3,
      memUsedBytes: 8 * 1024 ** 3,
      diskTotalBytes: 100 * 1024 ** 3,
      diskUsedBytes: 40 * 1024 ** 3,
      uptimeSec: 3600,
      gpus: [{ index: 0, name: 'NVIDIA Tesla V100', utilPercent: 95, memUsedMiB: 15500, memTotalMiB: 16384 }],
      tmuxSessions: [],
    },
    ...overrides,
  };
}

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

beforeEach(() => {
  localStorage.clear();
  hoisted.backHandlers = [];
  hoisted.jsqrMock.mockReset();
  hoisted.forceReloadMock.mockClear();
  hoisted.localNotifyStatusMock.mockReset().mockResolvedValue('prompt');
  hoisted.sendTestLocalMock
    .mockReset()
    .mockResolvedValue({ ok: true, permission: 'granted', message: 'sent' });
  hoisted.notifyAgentEventMock.mockReset().mockResolvedValue(undefined);
  hoisted.isNativeMock.mockReset().mockReturnValue(false);
  hoisted.networkListenerCb = null;
  hoisted.networkRemoveMock.mockReset().mockResolvedValue(undefined);
  hoisted.networkAddShouldReject = false;
  hoisted.networkAddShouldDelay = false;
  hoisted.networkResolveFn = null;
  hoisted.lastChatProps = null;
  hoisted.lastTerminalProps = null;
  hoisted.lastWorkspaceProps = null;
  hoisted.lastUsageProps = null;
  hoisted.demoModeValue = false;
  window.history.replaceState(null, '', '/');
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

afterEach(() => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()?.();
    } catch {
      // ignore
    }
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as { PocketDeckAndroid?: unknown }).PocketDeckAndroid;
  delete (window as { BarcodeDetector?: unknown }).BarcodeDetector;
});

describe('GpuSection full branch coverage', () => {
  it('covers remaining helper and UI branches in GpuSection and GpuMachinePickerModal', () => {
    const emptyHost: GpuTargetOption = { id: 'ssh:x', label: 'x', kind: 'ssh' };
    expect(formatSshEndpoint(undefined, 'fb')).toBe('fb');
    expect(formatSshEndpoint(undefined, undefined)).toBe('');
    expect(
      formatSshEndpoint({
        alias: '',
        otherAliases: [],
        hostname: '',
        isJumpHost: false,
        isGpuLikely: true,
      }),
    ).toBe('');
    expect(
      formatSshEndpoint({
        alias: 'bare',
        otherAliases: [],
        hostname: '10.0.0.9',
        port: 22,
        isJumpHost: false,
        isGpuLikely: true,
      }),
    ).toBe('10.0.0.9');

    const manyOpts: GpuTargetOption[] = [
      { id: 'local', label: 'Local', kind: 'local' },
      { id: 'ssh:a', label: 'a', kind: 'ssh', sshAlias: 'a' },
      { id: 'ssh:b', label: 'b', kind: 'ssh', sshAlias: 'b' },
      { id: 'ssh:c', label: 'c', kind: 'ssh', sshAlias: 'c' },
      { id: 'ssh:d', label: 'd', kind: 'ssh', sshAlias: 'd' },
      {
        id: 'ssh:e',
        label: 'e',
        kind: 'ssh',
        sshAlias: 'e',
        host: {
          alias: 'e',
          otherAliases: ['alt-e'],
          hostname: '10.0.1.5',
          user: 'u',
          port: 22,
          proxyJump: 'bastion',
          isJumpHost: false,
          isGpuLikely: true,
        },
      },
    ];
    expect(filterGpuTargets(manyOpts, '')).toHaveLength(6);
    expect(summarizeGpuOptionStatus(manyOpts[0]!, [], {}, null)).toEqual({
      tone: 'ok',
      statusLabel: '本机',
      gpuCount: 0,
      avgUtil: null,
    });
    expect(summarizeGpuOptionStatus(emptyHost, [], {}, null).tone).toBe('idle');
    const zeroGpuResp: RemoteGpuResponse = {
      alias: 'a',
      online: true,
      gpus: [],
      processes: [],
      checkedAt: 'not-a-date',
    };
    expect(summarizeGpuOptionStatus(manyOpts[1]!, [], { a: zeroGpuResp }, null)).toEqual({
      tone: 'ok',
      statusLabel: '0 卡',
      gpuCount: 0,
      avgUtil: null,
    });

    // Single local option without GPUs
    const h1 = mount(
      createElement(GpuSection, {
        options: [manyOpts[0]!],
        selected: manyOpts[0]!,
        localGpus: [],
        displayedGpus: [],
        remoteGpuMap: {},
        loadingAlias: null,
        isSelectedLoading: false,
        onOpenPicker: vi.fn(),
        onOpenSshTerminal: vi.fn(),
        onRefresh: vi.fn(),
      }),
    );
    expect(h1.host.textContent).toContain('本机直连');

    // Loading state with 0 gpus + multi-gpu color thresholds (0%, 95%, vram 0/85/95%, no temp, >6 procs, <1024M proc)
    h1.rerender(
      createElement(GpuSection, {
        options: manyOpts,
        selected: manyOpts[1]!,
        localGpus: [],
        displayedGpus: [],
        remoteGpuMap: {},
        loadingAlias: 'a',
        isSelectedLoading: true,
        onOpenPicker: vi.fn(),
        onOpenSshTerminal: vi.fn(),
        onRefresh: vi.fn(),
      }),
    );
    expect(h1.host.textContent).toContain('正在查询 a GPU');

    const procs = Array.from({ length: 7 }, (_, i) => ({
      pid: 100 + i,
      name: `proc-${i}`,
      usedMemMiB: i === 0 ? 512 : 2048,
    }));
    const multiRemote: RemoteGpuResponse = {
      alias: 'a',
      online: true,
      checkedAt: '2026-12-17T01:30:00.000Z',
      processes: procs,
      gpus: [
        { index: 0, name: '', utilPercent: 0, memUsedMiB: 0, memTotalMiB: 0 },
        { index: 1, name: 'NVIDIA Tesla T4', utilPercent: 92, memUsedMiB: 8500, memTotalMiB: 10000 },
        { index: 2, name: 'A100', utilPercent: 20, memUsedMiB: 9500, memTotalMiB: 10000 },
      ],
    };
    h1.rerender(
      createElement(GpuSection, {
        options: manyOpts,
        selected: { id: 'ssh:', label: 'empty', kind: 'ssh' },
        localGpus: [],
        displayedGpus: multiRemote.gpus,
        remoteGpuMap: {},
        selectedRemoteGpu: undefined,
        loadingAlias: null,
        isSelectedLoading: false,
        onOpenPicker: vi.fn(),
        onOpenSshTerminal: vi.fn(),
        onRefresh: vi.fn(),
      }),
    );
    expect(h1.host.textContent).toContain('SSH 节点');

    h1.rerender(
      createElement(GpuSection, {
        options: manyOpts,
        selected: manyOpts[1]!,
        localGpus: [],
        displayedGpus: multiRemote.gpus,
        remoteGpuMap: { a: multiRemote },
        selectedRemoteGpu: multiRemote,
        loadingAlias: null,
        isSelectedLoading: false,
        onOpenPicker: vi.fn(),
        onOpenSshTerminal: vi.fn(),
        onRefresh: vi.fn(),
      }),
    );
    expect(h1.host.textContent).toContain('512M');

    // Online remote ssh with 0 gpus + invalid checkedAt
    h1.rerender(
      createElement(GpuSection, {
        options: manyOpts,
        selected: manyOpts[1]!,
        localGpus: [],
        displayedGpus: [],
        remoteGpuMap: { a: zeroGpuResp },
        selectedRemoteGpu: zeroGpuResp,
        loadingAlias: null,
        isSelectedLoading: false,
        onOpenPicker: vi.fn(),
        onOpenSshTerminal: vi.fn(),
        onRefresh: vi.fn(),
      }),
    );
    expect(h1.host.textContent).toContain('在线，未检测到 NVIDIA GPU');

    // GpuMachinePickerModal closed -> open with >=6 options, search, clear, no matches, loading, error, local w/o GPU
    const onClose = vi.fn();
    const h2 = mount(
      createElement(GpuMachinePickerModal, {
        open: false,
        options: manyOpts,
        selectedId: 'ssh:a',
        localGpus: [],
        remoteGpuMap: {
          a: zeroGpuResp,
          b: {
            alias: 'b',
            online: false,
            gpus: [],
            processes: [],
            checkedAt: '2026-12-17T01:30:00.000Z',
            error: 'err',
          },
        },
        loadingAlias: 'c',
        onSelect: vi.fn(),
        onClose,
      }),
    );
    expect(h2.host.innerHTML).toBe('');

    h2.rerender(
      createElement(GpuMachinePickerModal, {
        open: true,
        options: manyOpts,
        selectedId: 'ssh:a',
        localGpus: [],
        remoteGpuMap: {
          a: zeroGpuResp,
          b: {
            alias: 'b',
            online: false,
            gpus: [],
            processes: [],
            checkedAt: '2026-12-17T01:30:00.000Z',
            error: 'err',
          },
        },
        loadingAlias: 'c',
        onSelect: vi.fn(),
        onClose,
      }),
    );
    expect(h2.host.textContent).toContain('当前后端节点');
    expect(h2.host.textContent).toContain('via bastion');
    expect(h2.host.textContent).toContain('离线');

    const search = h2.host.querySelector('input[type="search"]') as HTMLInputElement;
    setInputValue(search, 'zzz-none');
    expect(h2.host.textContent).toContain('没有匹配的 GPU 机器');
    act(() => (h2.host.querySelector('button[aria-label="清除搜索"]') as HTMLButtonElement).click());
    expect(h2.host.textContent).toContain('via bastion');
    act(() => (h2.host.querySelector('.pd-surface') as HTMLElement).click());
    expect(onClose).not.toHaveBeenCalled();
    act(() => (h2.host.firstElementChild as HTMLElement).click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('DirectoryPicker', () => {
  const suggestions: WorkspaceSuggestion[] = [
    {
      path: '/workspace',
      name: 'workspace',
      shortPath: '/workspace',
      parentPath: '/',
      isCurrent: false,
      isRecent: false,
      activeAgents: 0,
    },
    {
      path: '/workspace/proj',
      name: 'proj',
      shortPath: '/workspace/proj',
      parentPath: '/workspace',
      isCurrent: false,
      isRecent: false,
      activeAgents: 0,
    },
    {
      path: '/workspace/proj/app',
      name: 'app',
      shortPath: '/workspace/proj/app',
      parentPath: '/workspace/proj',
      isCurrent: true,
      isRecent: false,
      activeAgents: 1,
    },
    {
      path: '/workspace/proj/api',
      name: 'api',
      shortPath: '/workspace/proj/api',
      parentPath: '/workspace/proj',
      isCurrent: false,
      isRecent: true,
      activeAgents: 0,
    },
    {
      path: '/other/solo',
      name: 'solo',
      shortPath: '/other/solo',
      parentPath: '/other',
      isCurrent: false,
      isRecent: true,
      activeAgents: 0,
    },
  ];

  it('renders DirectorySelectorField with empty value and quick chips', () => {
    const onChange = vi.fn();
    const onOpenBrowser = vi.fn();
    const h = mount(
      createElement(DirectorySelectorField, {
        value: '',
        suggestions,
        onChange,
        onOpenBrowser,
      }),
    );
    expect(h.host.textContent).toContain('选择工作目录');
    const appChip = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('app'),
    )!;
    act(() => appChip.click());
    expect(onChange).toHaveBeenCalledWith('/workspace/proj/app');
    h.rerender(
      createElement(DirectorySelectorField, {
        value: '/workspace/proj/app',
        suggestions,
        onChange,
        onOpenBrowser,
      }),
    );
    act(() => (h.host.querySelector('button') as HTMLButtonElement).click());
    expect(onOpenBrowser).toHaveBeenCalled();
  });

  it('exercises DirectoryPickerSheet tree, manual input, search, browse, hidden dirs, errors, and back handler', async () => {
    const listFiles = vi.fn(async (_root: string, rel: string) => {
      if (rel === 'fail') throw new Error('boom-dir');
      if (rel === 'fail2') throw 'string-err';
      if (rel === 'empty') return { cwd: _root, path: rel, entries: [] };
      return {
        cwd: _root,
        path: rel,
        entries: [
          {
            name: '.hidden',
            path: rel ? `${rel}/.hidden` : '.hidden',
            isDir: true,
            sizeBytes: 0,
            mtimeMs: 0,
          },
          { name: 'src', path: rel ? `${rel}/src` : 'src', isDir: true, sizeBytes: 0, mtimeMs: 0 },
          { name: 'README.md', path: 'README.md', isDir: false, sizeBytes: 10, mtimeMs: 0 },
        ],
      };
    });
    const api = { listFiles } as unknown as PocketDeckApi;
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const h = mount(
      createElement(DirectoryPickerSheet, {
        api,
        open: false,
        value: '/workspace/proj/app',
        browseRoot: '/workspace',
        suggestions,
        onSelect,
        onClose,
      }),
    );
    expect(h.host.innerHTML).toBe('');

    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/workspace/proj/app',
        browseRoot: '/workspace',
        suggestions,
        onSelect,
        onClose,
      }),
    );

    // Toggle all branches expand/collapse
    const toggleAllBtn = () =>
      Array.from(h.host.querySelectorAll('button')).find(
        (b) => b.textContent === '全部展开' || b.textContent === '收起分组',
      );
    act(() => toggleAllBtn()?.click());
    act(() => toggleAllBtn()?.click());

    // Toggle individual branch expand/collapse
    const projBranch = Array.from(h.host.querySelectorAll('button[aria-expanded]')).find((b) =>
      b.textContent?.includes('proj'),
    ) as HTMLButtonElement;
    act(() => projBranch.click());
    act(() => projBranch.click());

    // Search query auto-expands, clear search, no match -> jump to browse
    const search = h.host.querySelector('input[type="search"]') as HTMLInputElement;
    setInputValue(search, 'api');
    expect(h.host.textContent).toContain('匹配目录');
    setInputValue(search, 'no-such-dir');
    expect(h.host.textContent).toContain('没有匹配的项目目录');
    act(() => (h.host.querySelector('button[aria-label="清空搜索"]') as HTMLButtonElement).click());

    // Select a branch directly
    const selectBranchBtn = Array.from(h.host.querySelectorAll('button')).find(
      (b) => b.textContent === '选定' || b.textContent === '已选',
    )!;
    act(() => selectBranchBtn.click());
    expect(onSelect).toHaveBeenCalled();

    // Select a leaf node directly
    const soloBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('solo'),
    )!;
    act(() => soloBtn.click());
    expect(onSelect).toHaveBeenCalledWith('/other/solo');

    // Manual input toggle + Enter + button
    const manualBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('手动输入'),
    )!;
    act(() => manualBtn.click());
    const manualInput = h.host.querySelector('input[placeholder="/path/to/workspace"]') as HTMLInputElement;
    setInputValue(manualInput, '/workspace/manual');
    act(() => {
      manualInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onSelect).toHaveBeenCalledWith('/workspace/manual');
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent === '确定')!
        .click(),
    );
    expect(onClose).toHaveBeenCalled();

    // Drill into path from quick tab -> switches to browse
    const drillBtn = h.host.querySelector('button[aria-label="浏览 api 子目录"]') as HTMLButtonElement;
    act(() => drillBtn.click());
    await flush();

    // Back handler pops browseRel first, then closes at root
    const backCb = hoisted.backHandlers.filter((b) => b.enabled).at(-1)!;
    act(() => backCb.cb());
    await flush();
    expect(h.host.textContent).toContain('src');
    expect(h.host.textContent).not.toContain('.hidden');

    // Show hidden dirs
    const hiddenBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('.*'),
    )!;
    act(() => hiddenBtn.click());
    expect(h.host.textContent).toContain('.hidden');

    // Search filter in browse mode
    const bSearch = h.host.querySelector('input[type="search"]') as HTMLInputElement;
    setInputValue(bSearch, 'nope');
    expect(h.host.textContent).toContain('当前目录下没有匹配的文件夹');
    setInputValue(bSearch, 'src');

    // Drill into src via row click
    const srcRow = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === 'src')!;
    act(() => srcRow.click());
    await flush();
    expect(h.host.textContent).toContain('返回上一级');

    // Breadcrumb root click
    const rootCrumb = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('/workspace'),
    )!;
    act(() => rootCrumb.click());
    await flush();

    // Select subdir directly and footer confirm
    const pickSub = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '选定')!;
    act(() => pickSub.click());
    const confirmFooter = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('选定当前目录'),
    )!;
    act(() => confirmFooter.click());

    // Error state & empty state in browse
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: false,
        value: '/workspace/fail',
        browseRoot: '/workspace',
        suggestions: [],
        onSelect,
        onClose,
      }),
    );
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/workspace/fail',
        browseRoot: '/workspace',
        suggestions: [],
        onSelect,
        onClose,
      }),
    );
    await flush();
    expect(h.host.textContent).toContain('boom-dir');

    // Back from browse/fail goes up to root, then closes
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('返回上一级'))!
        .click(),
    );
    await flush();
    act(() =>
      hoisted.backHandlers
        .filter((b) => b.enabled)
        .at(-1)!
        .cb(),
    );
    expect(onClose).toHaveBeenCalled();

    // Empty dir & string error
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: false,
        value: '/workspace/empty',
        browseRoot: '/workspace',
        suggestions: [],
        onSelect,
        onClose,
      }),
    );
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/workspace/empty',
        browseRoot: '/workspace',
        suggestions: [],
        onSelect,
        onClose,
      }),
    );
    await flush();
    expect(h.host.textContent).toContain('该目录下没有子文件夹');

    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: false,
        value: '/workspace/fail2',
        browseRoot: '/workspace',
        suggestions: [],
        onSelect,
        onClose,
      }),
    );
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/workspace/fail2',
        browseRoot: '/workspace',
        suggestions: [],
        onSelect,
        onClose,
      }),
    );
    await flush();
    expect(h.host.textContent).toContain('无法读取该目录');
  });
});

describe('PairingSheet', () => {
  it('handles quick login, auto-alias, validation, connect success/failure, modal close, and QR scanning', async () => {
    const probeSpy = vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({
      ok: true,
      alias: 'Office Box',
      hostname: 'office',
      latencyMs: 12,
    });
    const getInfoSpy = vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(makeServerInfo());
    const updateAliasSpy = vi
      .spyOn(PocketDeckApi.prototype, 'updateNodeAlias')
      .mockResolvedValue({ ok: true, alias: 'Office Box' });

    const onSuccess = vi.fn();
    const h = mount(
      createElement(PairingSheet, {
        sameOriginUrl: 'https://deck.invalid',
        onSuccess,
      }),
    );
    await flush();
    expect(h.host.textContent).toContain('登录 PocketDeck');

    // Toggle to advanced mode
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('扫码/多节点'))!
        .click(),
    );
    expect(h.host.textContent).toContain('连接节点');

    // Paste valid pairing URI with non-IP name & IP-like name & invalid text
    const pairInput = h.host.querySelector('input[placeholder*="pocketdeck://pair"]') as HTMLInputElement;
    setInputValue(pairInput, 'pocketdeck://pair?url=https%3A%2F%2Fn1.invalid&token=abc123&name=GPU%20Node');
    expect(h.host.textContent).toContain('已解析节点「GPU Node」');
    setInputValue(pairInput, 'pocketdeck://pair?url=https%3A%2F%2Fn2.invalid&token=def456&name=10.0.0.1');
    expect(h.host.textContent).toContain('已解析配对链接，请设置节点别名');
    setInputValue(pairInput, 'not-a-uri');

    // QR scan: no mediaDevices
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    const scanBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('扫码'),
    )!;
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('当前环境无法调用摄像头');

    // QR scan: getUserMedia throws Error & non-Error
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('perm denied'))
      .mockRejectedValueOnce('nope');
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('perm denied');
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('无法访问摄像头');

    // QR scan with BarcodeDetector detecting a valid URI
    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    getUserMedia.mockResolvedValue(fakeStream);
    (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = class {
      detect = vi.fn(async () => [
        { rawValue: 'pocketdeck://pair?url=https%3A%2F%2Fqr.invalid&token=qrtok&name=QR%20Box' },
      ]);
    };
    const perfSpy = vi.spyOn(performance, 'now').mockReturnValue(500);
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    const videoEl = h.host.querySelector('video');
    if (videoEl) {
      Object.defineProperty(videoEl, 'readyState', { value: 2, configurable: true });
      Object.defineProperty(videoEl, 'videoWidth', { value: 640, configurable: true });
      Object.defineProperty(videoEl, 'videoHeight', { value: 480, configurable: true });
      videoEl.play = vi.fn(async () => {});
    }
    // Wait stopCamera / unmount cleanup
    await flush();

    // QR scan with jsQR fallback
    delete (window as { BarcodeDetector?: unknown }).BarcodeDetector;
    const drawImage = vi.fn();
    const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray(4) }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      getImageData,
    } as unknown as CanvasRenderingContext2D);
    hoisted.jsqrMock.mockReturnValue({
      data: 'pocketdeck://pair?url=https%3A%2F%2Fjsqr.invalid&token=tok&name=JSQR',
    });
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    await flush();
    perfSpy.mockRestore();

    // Password toggle
    const pwdBtn = h.host.querySelector('button[aria-label="显示/隐藏密码"]') as HTMLButtonElement;
    act(() => pwdBtn.click());

    // Submit validation errors: empty url, empty token, health offline, getInfo error, success
    const form = h.host.querySelector('form') as HTMLFormElement;
    const urlInput = h.host.querySelector('input[type="url"]') as HTMLInputElement;
    const tokenInput = h.host.querySelector('input[placeholder="输入访问密码"]') as HTMLInputElement;
    const nameInput = h.host.querySelector('input[placeholder*="主力开发机"]') as HTMLInputElement;

    setInputValue(urlInput, '');
    setInputValue(tokenInput, '');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(h.host.textContent).toContain('请输入访问密码或 Bearer Token');

    setInputValue(tokenInput, 'secret');
    probeSpy.mockResolvedValueOnce(null);
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('无法连通');

    getInfoSpy.mockRejectedValueOnce(new Error('bad auth'));
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('bad auth');

    getInfoSpy.mockRejectedValueOnce('unknown err');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('连接验证失败');

    updateAliasSpy.mockRejectedValueOnce(new Error('offline'));
    setInputValue(urlInput, 'https://ok.invalid');
    setInputValue(nameInput, 'My Node');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://ok.invalid', token: 'secret', name: 'My Node' }),
    );

    // Modal edit mode + cancel + Android back
    const onCancel = vi.fn();
    const h2 = mount(
      createElement(PairingSheet, {
        isModal: true,
        initialId: 'srv-1',
        initialName: 'Edited',
        initialUrl: 'https://edit.invalid',
        initialToken: 'tok-edit',
        onCancel,
        onSuccess,
      }),
    );
    expect(h2.host.textContent).toContain('编辑节点');
    act(() => (h2.host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    act(() =>
      hoisted.backHandlers
        .filter((b) => b.enabled)
        .at(-1)!
        .cb(),
    );
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});

describe('ServersTab', () => {
  it('renders Claude/Codex engine badges, manages nodes, GPUs, notifications, password, pairing QR, and visibility isolation', async () => {
    const s1: ServerProfile = {
      id: 's1',
      name: '10.0.0.1',
      baseUrl: 'http://10.0.0.1:8787',
      token: 't1',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    const s2: ServerProfile = {
      id: 's2',
      name: 'Lab Node',
      baseUrl: 'https://lab.example.invalid',
      token: 't2',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };

    const probeSpy = vi.spyOn(apiMod, 'probeHealth').mockImplementation(async (url) => {
      if (url.includes('10.0.0.1')) return { ok: true, latencyMs: 18 };
      return null;
    });
    const api = {
      getNotifyConfig: vi.fn(async () => ({ ntfyUrl: 'https://ntfy.sh', ntfyTopic: 'pd' })),
      updateNotifyConfig: vi.fn(async (cfg: unknown) => cfg),
      testNotify: vi.fn(async () => ({ ok: true })),
      getPairing: vi.fn(async () => ({
        token: 't1',
        localUrl: 'http://10.0.0.1:8787',
        pairingUri: 'pocketdeck://pair?url=http%3A%2F%2F10.0.0.1%3A8787&token=t1',
        qrSvg: '<svg></svg>',
      })),
      changePassword: vi.fn(async () => ({ ok: true })),
      getRemoteSshGpu: vi.fn(async (alias: string) => {
        if (alias === 'h100') throw new Error('ssh fail');
        return {
          alias,
          online: true,
          gpus: [{ index: 0, name: 'NVIDIA A40', utilPercent: 40, memUsedMiB: 8192, memTotalMiB: 49152 }],
          processes: [],
          checkedAt: '2026-12-17T01:30:00.000Z',
        };
      }),
    } as unknown as PocketDeckApi;

    const onSelectServer = vi.fn();
    const onRenameServer = vi.fn(async () => {});
    const onUpsertServer = vi.fn();
    const onDeleteServer = vi.fn();
    const onOpenTerminal = vi.fn();
    const onRefreshInfo = vi.fn(async () => {});
    const onToggleTheme = vi.fn();

    // Hidden tab should NOT trigger health probe or info refresh
    const h = mount(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s1,
        serverInfo: makeServerInfo({ alias: undefined }),
        visible: false,
        onSelectServer,
        onRenameServer,
        onUpsertServer,
        onDeleteServer,
        onOpenTerminal,
        onRefreshInfo,
        focusAliasSeq: 0,
        theme: 'light',
        onToggleTheme,
      }),
    );
    await flush();
    expect(probeSpy).not.toHaveBeenCalled();
    expect(onRefreshInfo).not.toHaveBeenCalled();

    // Make visible
    h.rerender(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s1,
        serverInfo: makeServerInfo({ alias: undefined }),
        visible: true,
        onSelectServer,
        onRenameServer,
        onUpsertServer,
        onDeleteServer,
        onOpenTerminal,
        onRefreshInfo,
        focusAliasSeq: 1,
        theme: 'dark',
        onToggleTheme,
      }),
    );
    await flush();

    // Engine badges display Claude Code and Codex accurately
    expect(h.host.textContent).toContain('Claude Code');
    expect(h.host.textContent).toContain('1.0.5');
    expect(h.host.textContent).toContain('Codex');
    expect(h.host.textContent).toContain('0.9.1');
    expect(h.host.textContent).toContain('AGY');

    // Quick alias banner for IP-like server name without alias
    const quickInput = h.host.querySelector('input[placeholder*="给当前机器起个别名"]') as HTMLInputElement;
    setInputValue(quickInput, 'Main Box');
    await act(async () => {
      quickInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onRenameServer).toHaveBeenCalledWith('s1', 'Main Box');

    // Theme toggle
    act(() => (h.host.querySelector('button[aria-label="切换明暗主题"]') as HTMLButtonElement).click());
    expect(onToggleTheme).toHaveBeenCalledTimes(1);

    // Inline rename: open -> back closes -> reopen -> submit
    act(() => (h.host.querySelector('button[aria-label="改别名"]') as HTMLButtonElement).click());
    act(() =>
      hoisted.backHandlers
        .filter((b) => b.enabled)
        .at(-1)!
        .cb(),
    );
    act(() => (h.host.querySelector('button[aria-label="改别名"]') as HTMLButtonElement).click());
    const aliasInput = h.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement;
    setInputValue(aliasInput, 'Renamed');
    await act(async () => {
      aliasInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onRenameServer).toHaveBeenCalledWith('s1', 'Renamed');

    // Select, delete, open connection settings modal
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('Lab Node'))!
        .click(),
    );
    expect(onSelectServer).toHaveBeenCalledWith('s2');
    act(() => (h.host.querySelector('button[aria-label="删除"]') as HTMLButtonElement).click());
    expect(onDeleteServer).toHaveBeenCalledWith('s1');
    act(() => (h.host.querySelector('button[aria-label="连接设置"]') as HTMLButtonElement).click());
    expect(h.host.textContent).toContain('编辑节点');
    act(() => (h.host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());

    // Pairing QR modal + copy + close
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => {}) },
      configurable: true,
    });
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('配对码'))!
        .click();
      await Promise.resolve();
    });
    await flush();
    expect(h.host.textContent).toContain('扫码配对');
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('复制配对链接'))!
        .click();
    });
    act(() =>
      hoisted.backHandlers
        .filter((b) => b.enabled)
        .at(-1)!
        .cb(),
    );

    // GPU refresh local, open picker, switch to ssh:a40, open SSH terminal, switch to ssh:h100 (error)
    act(() => (h.host.querySelector('button[aria-label="刷新 GPU 状态"]') as HTMLButtonElement).click());
    expect(onRefreshInfo).toHaveBeenCalled();
    act(() => (h.host.querySelector('button[aria-label="选择 GPU 机器"]') as HTMLButtonElement).click());
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('a40'))!
        .click();
    });
    await flush();
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('终端'))!
        .click(),
    );
    expect(onOpenTerminal).toHaveBeenCalledWith({ backend: 'ssh', sshHost: 'a40', label: 'ssh a40' });
    act(() => (h.host.querySelector('button[aria-label="刷新 GPU 状态"]') as HTMLButtonElement).click());
    await flush();

    // Switch to h100 to hit error catch branch
    act(() => (h.host.querySelector('button[aria-label="选择 GPU 机器"]') as HTMLButtonElement).click());
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('h100'))!
        .click();
    });
    await flush();
    expect(h.host.textContent).toContain('ssh fail');

    // Notifications accordion
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('通知与推送设置'))!
        .click(),
    );
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('开启并测试通知'))!
        .click();
    });
    await flush();
    expect(h.host.textContent).toContain('sent');
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent === '保存')!
        .click();
    });
    await flush();
    expect(h.host.textContent).toContain('已保存');
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('测试'))!
        .click();
    });
    await flush();

    // Password accordion: short, mismatch, success
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('修改登录密码'))!
        .click(),
    );
    const pwdIn = h.host.querySelector('input[placeholder*="新密码（至少 8 位）"]') as HTMLInputElement;
    const pwdConfirm = h.host.querySelector('input[placeholder="确认新密码"]') as HTMLInputElement;
    setInputValue(pwdIn, 'short');
    setInputValue(pwdConfirm, 'short');
    await act(async () => {
      pwdIn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(h.host.textContent).toContain('密码至少 8 位');

    setInputValue(pwdIn, 'longpassword1');
    setInputValue(pwdConfirm, 'longpassword2');
    await act(async () => {
      pwdIn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(h.host.textContent).toContain('两次输入不一致');

    setInputValue(pwdConfirm, 'longpassword1');
    await act(async () => {
      pwdIn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(h.host.textContent).toContain('密码已更新并热生效');
    expect(onUpsertServer).toHaveBeenCalledWith(expect.objectContaining({ token: 'longpassword1' }));

    // Force reload web app update button
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('一键更新'))!
        .click(),
    );
    expect(hoisted.forceReloadMock).toHaveBeenCalledTimes(1);
  }, 15000);
});

describe('App', () => {
  it('shows PairingSheet onboarding when no servers are configured and handles ?pair= / ?token= / ?agent=', async () => {
    vi.spyOn(apiMod, 'detectSameOriginBaseUrl').mockReturnValue('https://origin.invalid');
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({
      ok: true,
      alias: 'Origin Box',
      hostname: 'orig',
      latencyMs: 12,
    });
    vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(makeServerInfo());
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue(makeHerdr());
    window.history.replaceState(null, '', '/?token=tok123&agent=w1%3Ap1');

    const h = mount(createElement(App));
    await flush();
    expect(h.host.textContent).toContain('登录 PocketDeck');

    // ?pair= auto-upserts server on boot
    h.unmount();
    const pairUri = encodeURIComponent(
      'pocketdeck://pair?url=https%3A%2F%2Fpair.invalid&token=ptok&name=Paired',
    );
    window.history.replaceState(null, '', `/?pair=${pairUri}`);
    const h2 = mount(createElement(App));
    await flush();
    expect(h2.host.querySelector('[data-testid="chat-tab"]')).not.toBeNull();
    expect(document.title).toContain('PocketDeck');
  });

  it('runs demo mode banner, tabs, deep-links, file refs, offline recovery, SW updates, and visibility-aware polling', async () => {
    vi.useFakeTimers();
    hoisted.demoModeValue = true;
    const info = makeServerInfo();
    const getInfoSpy = vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(info);
    const getHerdrSpy = vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue({
      ...makeHerdr(),
      notifyEventSeq: 1,
    });
    const getEventsSpy = vi.spyOn(PocketDeckApi.prototype, 'getNotifyEvents').mockResolvedValue({
      latestId: 2,
      events: [
        {
          id: 2,
          source: 'claude',
          title: 'Claude finished',
          body: 'done',
          level: 'info',
          timestamp: '2026-12-17T01:00:00.000Z',
        },
      ],
    });
    const getFileSpy = vi.spyOn(PocketDeckApi.prototype, 'getFileContent').mockResolvedValue({
      path: 'src/index.ts',
      mimeType: 'text/plain',
      isBinary: false,
      sizeBytes: 12,
      content: 'export {};',
      rawUrl: '/api/files/raw?rel=src/index.ts',
    });
    vi.spyOn(PocketDeckApi.prototype, 'updateNodeAlias').mockResolvedValue({ ok: true, alias: 'Renamed' });
    vi.spyOn(notifyRulesMod, 'evaluateSystemHealthAlerts').mockReturnValue([]);

    // Ensure visualViewport exists and mock matchMedia
    const vvListeners: Record<string, Array<() => void>> = {};
    Object.defineProperty(window, 'visualViewport', {
      value: {
        height: 800,
        addEventListener: (e: string, cb: () => void) => {
          (vvListeners[e] ??= []).push(cb);
        },
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    Object.defineProperty(window, 'matchMedia', {
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
      configurable: true,
    });

    const swListeners: Array<(e: MessageEvent) => void> = [];
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        addEventListener: (_e: string, cb: (e: MessageEvent) => void) => swListeners.push(cb),
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });

    const h = mount(createElement(App));
    await flush();

    // Demo banner dismiss
    expect(h.host.textContent).toContain('Live Interactive Demo');
    act(() =>
      (h.host.querySelector('button[aria-label="Dismiss demo banner"]') as HTMLButtonElement).click(),
    );
    expect(h.host.textContent).not.toContain('Live Interactive Demo');

    // SW update banner
    act(() => {
      window.dispatchEvent(new CustomEvent('pocketdeck:sw-updated'));
    });
    expect(h.host.textContent).toContain('发现新版本');
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent === '立即更新')!
        .click(),
    );
    expect(hoisted.forceReloadMock).toHaveBeenCalled();
    act(() => (h.host.querySelector('button[aria-label="稍后更新"]') as HTMLButtonElement).click());

    // Deep-link events for claude / codex panes
    act(() => {
      window.dispatchEvent(new CustomEvent('pocketdeck:open-agent', { detail: { agentTarget: 'w1:p1' } }));
    });
    expect(hoisted.lastChatProps?.pendingAgentTarget).toBe('w1:p1');
    act(() => {
      swListeners.forEach((cb) => {
        cb({ data: { type: 'pocketdeck:open-agent', agentTarget: 'w2:p1' } } as MessageEvent);
      });
    });
    expect(hoisted.lastChatProps?.pendingAgentTarget).toBe('w2:p1');

    // Switch through all tabs & exit terminal
    const clickNav = (label: string) => {
      const btn = Array.from(h.host.querySelectorAll('nav button')).find((b) =>
        b.textContent?.includes(label),
      ) as HTMLButtonElement;
      act(() => btn.click());
    };
    clickNav('项目');
    await flush();
    expect(hoisted.lastWorkspaceProps?.visible).toBe(true);
    clickNav('用量');
    await flush();
    expect(hoisted.lastUsageProps?.visible).toBe(true);
    clickNav('节点');
    await flush();
    expect(h.host.textContent).toContain('Claude Code');
    clickNav('终端');
    await flush();
    expect(hoisted.lastTerminalProps?.visible).toBe(true);
    act(() => (hoisted.lastTerminalProps!.onExit as () => void)());
    expect(h.host.textContent).toContain('算力与资源');

    // Exercise ChatTab callbacks: open file ref (ok, invalid, unresolvable, outside, not found, generic)
    clickNav('对话');
    const openFileRef = hoisted.lastChatProps!.onOpenFileRef as (p: string, cwd?: string) => void;
    act(() => openFileRef('/workspace/app/src/index.ts:10', '/workspace/app'));
    await flush();
    expect(getFileSpy).toHaveBeenCalled();
    expect(hoisted.lastWorkspaceProps?.pendingFileOpen).toBeTruthy();
    act(() => (hoisted.lastWorkspaceProps!.onConsumePendingFileOpen as () => void)());
    act(() => (hoisted.lastWorkspaceProps!.onAskAgent as (d: string) => void)('Explain this'));
    expect(hoisted.lastChatProps?.pendingPromptDraft).toBe('Explain this');

    act(() => openFileRef(''));
    act(() => openFileRef('relative/only.ts'));
    getFileSpy.mockRejectedValueOnce(new Error('outside allowed root'));
    act(() => openFileRef('/workspace/app/secret.txt', '/workspace/app'));
    await flush();
    getFileSpy.mockRejectedValueOnce(new Error('ENOENT not found'));
    act(() => openFileRef('/workspace/app/missing.txt', '/workspace/app'));
    await flush();
    getFileSpy.mockRejectedValueOnce(new Error('disk error'));
    act(() => openFileRef('/workspace/app/bad.txt', '/workspace/app'));
    await flush();

    // Poll interval triggers refreshHerdr baseline (seq=1), then next poll fetches external notify inbox (seq=2)
    await act(async () => {
      vi.advanceTimersByTime(5100);
      await Promise.resolve();
    });
    await flush();
    getHerdrSpy.mockResolvedValue({ ...makeHerdr(), notifyEventSeq: 2 });
    await act(async () => {
      vi.advanceTimersByTime(5100);
      await Promise.resolve();
    });
    await flush();
    expect(getEventsSpy).toHaveBeenCalled();

    // Hidden background poll skips when notifications disabled, runs every 15s when enabled
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    saveLocalNotifyPrefs({
      enabled: false,
      hapticsEnabled: false,
      notifyOnDone: true,
      notifyOnBlocked: true,
    });
    const countHiddenDisabled = getHerdrSpy.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(getHerdrSpy.mock.calls.length).toBe(countHiddenDisabled);

    saveLocalNotifyPrefs({ enabled: true, hapticsEnabled: false, notifyOnDone: true, notifyOnBlocked: true });
    hoisted.isNativeMock.mockReturnValue(true);
    await act(async () => {
      vi.advanceTimersByTime(16000);
      await Promise.resolve();
    });
    expect(getHerdrSpy.mock.calls.length).toBeGreaterThan(countHiddenDisabled);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });

    // 2 consecutive offline errors trigger diagnostic banner & notification
    getInfoSpy.mockRejectedValue(new Error('network down'));
    getHerdrSpy.mockRejectedValue(new Error('network down'));
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    await act(async () => {
      hoisted.networkListenerCb?.({ connected: true });
      await Promise.resolve();
    });
    await flush();
    expect(hoisted.notifyAgentEventMock).toHaveBeenCalled();
    expect(h.host.textContent).toContain('重连');

    // VisualViewport IME resize
    act(() => {
      (window.visualViewport as unknown as { height: number }).height = 500;
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
      document.dispatchEvent(new Event('focusout'));
    });
    expect(document.documentElement.dataset.imeOpen).toBe('1');
    h.unmount();
    expect(document.documentElement.dataset.imeOpen).toBeUndefined();
  });

  it('persists live-mode server mutations and handles 3 consecutive herdr offline errors', async () => {
    upsertServer({ name: 'Live1', baseUrl: 'https://live1.invalid', token: 'tok1' });
    vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(makeServerInfo());
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockRejectedValue(new Error('herdr down'));

    const h = mount(createElement(App));
    await flush();
    const refreshHerdr = hoisted.lastChatProps?.onRefreshHerdr as () => Promise<HerdrStatus | null>;
    await act(async () => {
      await refreshHerdr();
      await refreshHerdr();
      await refreshHerdr();
    });
    expect(h.host.textContent).toContain('重连');
    expect(hoisted.notifyAgentEventMock).toHaveBeenCalled();
  });
});

describe('main.tsx bootstrap', () => {
  afterEach(() => {
    vi.doUnmock('@capacitor/core');
    vi.doUnmock('../App');
    vi.doUnmock('../lib/demo-env');
    vi.doUnmock('../lib/demo-mode');
    vi.doUnmock('react-dom/client');
    vi.resetModules();
  });

  it('registers SW on web non-demo mode and handles controllerchange & visibilitychange updates', async () => {
    vi.resetModules();
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);

    const renderSpy = vi.fn();
    const updateSpy = vi.fn(async () => Promise.reject(new Error('upd fail')));
    const swEvs: Record<string, Array<() => void>> = {};
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        controller: {},
        addEventListener: (e: string, cb: () => void) => {
          (swEvs[e] ??= []).push(cb);
        },
        removeEventListener: vi.fn(),
        register: vi.fn(async () => ({ update: updateSpy })),
      },
      configurable: true,
    });
    vi.doMock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
    vi.doMock('../App', () => ({ default: () => null }));
    vi.doMock('../lib/demo-env', () => ({ isDemoMode: () => false }));
    vi.doMock('react-dom/client', () => ({ createRoot: () => ({ render: renderSpy }) }));

    const swUpdatedSpy = vi.fn();
    window.addEventListener('pocketdeck:sw-updated', swUpdatedSpy);

    await import('../main');
    window.dispatchEvent(new Event('load'));
    await flush();

    // First controllerchange notifies, second is suppressed
    swEvs.controllerchange?.forEach((cb) => {
      cb();
    });
    swEvs.controllerchange?.forEach((cb) => {
      cb();
    });
    expect(swUpdatedSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    root.remove();
  });

  it('boots demo mode both when installDemoRuntime succeeds and when import rejects', async () => {
    vi.resetModules();
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);

    const renderSpy = vi.fn();
    const installSpy = vi.fn();
    vi.doMock('../App', () => ({ default: () => null }));
    vi.doMock('../lib/demo-env', () => ({ isDemoMode: () => true }));
    vi.doMock('../lib/demo-mode', () => ({ installDemoRuntime: installSpy }));
    vi.doMock('react-dom/client', () => ({ createRoot: () => ({ render: renderSpy }) }));
    await import('../main');
    await flush();
    expect(installSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    // Reject path
    vi.resetModules();
    const renderSpy2 = vi.fn();
    vi.doMock('../App', () => ({ default: () => null }));
    vi.doMock('../lib/demo-env', () => ({ isDemoMode: () => true }));
    vi.doMock('../lib/demo-mode', () => {
      throw new Error('load fail');
    });
    vi.doMock('react-dom/client', () => ({ createRoot: () => ({ render: renderSpy2 }) }));
    await import('../main');
    await flush();
    expect(renderSpy2).toHaveBeenCalledTimes(1);
    root.remove();
  });
});

describe('Deep branch coverage pass: DirectoryPicker, PairingSheet, ServersTab, App', () => {
  it('covers remaining DirectoryPicker tab switches, empty jump, selected node states, breadcrumb, and root fallback', async () => {
    const suggestions: WorkspaceSuggestion[] = [
      {
        path: '/ws/parent',
        name: 'parent',
        shortPath: '/ws/parent',
        parentPath: '/ws',
        isCurrent: true,
        isRecent: false,
        activeAgents: 0,
      },
      {
        path: '/ws/parent/child',
        name: 'child',
        shortPath: '/ws/parent/child',
        parentPath: '/ws/parent',
        isCurrent: false,
        isRecent: false,
        activeAgents: 0,
      },
    ];
    const api = {
      listFiles: vi.fn(async (_root: string, rel: string) => ({
        cwd: _root,
        path: rel,
        entries: [{ name: 'sub', path: rel ? `${rel}/sub` : 'sub', isDir: true, sizeBytes: 0, mtimeMs: 0 }],
      })),
    } as unknown as PocketDeckApi;

    const h = mount(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/ws/parent',
        browseRoot: '/ws',
        suggestions,
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );

    // Selected branch shows '已选'
    expect(h.host.textContent).toContain('已选');

    // Empty search jump to browse button
    setInputValue(h.host.querySelector('input[type="search"]') as HTMLInputElement, 'zzz');
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('去浏览文件夹'))!
        .click(),
    );
    await flush();

    // Switch back to quick tab and then browse tab explicitly
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('项目目录'))!
        .click(),
    );
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('浏览目录'))!
        .click(),
    );
    await flush();

    // Reopen with value matching leaf child and drill into deep breadcrumb
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: false,
        value: '/ws/parent/child',
        browseRoot: '/ws',
        suggestions,
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/ws/parent/child',
        browseRoot: '/ws',
        suggestions,
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    await flush();
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('浏览目录'))!
        .click(),
    );
    await flush();
    // Click intermediate breadcrumb 'parent'
    const parentCrumb = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === 'parent');
    if (parentCrumb) act(() => parentCrumb.click());
    await flush();

    // browseRoot '/' fallback labels
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: false,
        value: '',
        browseRoot: '/',
        suggestions: [],
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    h.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '',
        browseRoot: '/',
        suggestions: [],
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    await flush();
    expect(h.host.textContent).toContain('/');
  });

  it('covers PairingSheet QR scan loops (BarcodeDetector, jsQR, null ctx, errors, unmount cleanup) and empty URL validation', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelSpy = vi.fn();
    vi.stubGlobal('cancelAnimationFrame', cancelSpy);

    const probeSpy = vi
      .spyOn(apiMod, 'probeHealth')
      .mockResolvedValue({ ok: true, alias: '10.0.0.9', hostname: 'h', latencyMs: 10 });
    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => fakeStream);
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });

    let nowTs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      nowTs += 200;
      return nowTs;
    });

    const detectMock = vi
      .fn()
      .mockResolvedValueOnce([{ rawValue: 'not-a-pair' }])
      .mockRejectedValueOnce(new Error('detect boom'))
      .mockResolvedValueOnce([
        { rawValue: 'pocketdeck://pair?url=https%3A%2F%2Fbd.invalid&token=bdtok&name=BD' },
      ]);
    (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = class {
      detect = detectMock;
    };

    const h = mount(
      createElement(PairingSheet, {
        initialName: '10.0.0.1',
        sameOriginUrl: '',
        onSuccess: vi.fn(),
      }),
    );
    await flush();

    // Submit with empty URL and non-empty token (bypass native required via dispatchEvent)
    const tokenInput = h.host.querySelector('input[placeholder="输入访问密码"]') as HTMLInputElement;
    setInputValue(tokenInput, 'tok');
    await act(async () => {
      h.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(h.host.textContent).toContain('请输入服务地址');

    // Start BarcodeDetector QR scan & drive frames
    const scanBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('扫码'),
    )!;
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    const videoEl = h.host.querySelector('video')!;
    videoEl.play = vi.fn(async () => {});
    Object.defineProperty(videoEl, 'readyState', { value: 2, configurable: true });
    Object.defineProperty(videoEl, 'videoWidth', { value: 640, configurable: true });
    Object.defineProperty(videoEl, 'videoHeight', { value: 480, configurable: true });

    // Drain rAF frames: attach stream, non-pair, detect error, valid pair -> stopCamera
    for (let i = 0; i < 6 && rafQueue.length > 0; i++) {
      const cb = rafQueue.shift()!;
      await act(async () => {
        cb(0);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(h.host.textContent).toContain('已解析节点「BD」');

    // Now test jsQR fallback with canvas ctx returning mock (no match then match) and videoWidth=1000
    delete (window as { BarcodeDetector?: unknown }).BarcodeDetector;
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
    } as unknown as CanvasRenderingContext2D);
    hoisted.jsqrMock
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({ data: 'pocketdeck://pair?url=https%3A%2F%2Fjq.invalid&token=jqtok&name=JQ' });

    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const video2 = h.host.querySelector('video')!;
    video2.play = vi.fn(async () => {});
    Object.defineProperty(video2, 'readyState', { value: 2, configurable: true });
    Object.defineProperty(video2, 'videoWidth', { value: 1000, configurable: true });
    Object.defineProperty(video2, 'videoHeight', { value: 500, configurable: true });
    for (let i = 0; i < 6 && rafQueue.length > 0; i++) {
      const cb = rafQueue.shift()!;
      await act(async () => {
        cb(0);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(h.host.textContent).toContain('已解析节点「JQ」');

    // Test ctx === null path + unmount cleanup with active stream & queued rAF
    ctxSpy.mockReturnValue(null);
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    h.unmount();
    expect(stopTrack).toHaveBeenCalled();
    expect(cancelSpy).toHaveBeenCalled();

    // Unmount mid-getUserMedia stops leaked tracks
    let resolveMedia!: (s: MediaStream) => void;
    const leakStop = vi.fn();
    getUserMedia.mockImplementationOnce(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveMedia = resolve;
        }),
    );
    const h2 = mount(
      createElement(PairingSheet, {
        initialUrl: 'https://a.invalid',
        onSuccess: vi.fn(),
      }),
    );
    await act(async () => {
      Array.from(h2.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('扫码'))!
        .click();
      await Promise.resolve();
    });
    h2.unmount();
    await act(async () => {
      resolveMedia({ getTracks: () => [{ stop: leakStop }] } as unknown as MediaStream);
      await Promise.resolve();
    });
    expect(leakStop).toHaveBeenCalled();

    // initialUrl/initialToken/initialName effect + stopCamera mid-jsqr import
    let resolveLateHealth!: (v: Awaited<ReturnType<typeof apiMod.probeHealth>>) => void;
    probeSpy.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveLateHealth = r;
        }),
    );
    const h3 = mount(
      createElement(PairingSheet, {
        sameOriginUrl: 'https://so.invalid',
        onSuccess: vi.fn(),
      }),
    );
    h3.rerender(
      createElement(PairingSheet, {
        sameOriginUrl: 'https://so.invalid',
        initialUrl: 'https://next.invalid',
        initialToken: 'ntok',
        initialName: 'NextBox',
        onSuccess: vi.fn(),
      }),
    );
    h3.unmount();
    await act(async () => {
      resolveLateHealth({ ok: true, alias: 'LateAlias', latencyMs: 5 });
      await Promise.resolve();
    });
  });

  it('covers remaining ServersTab branches: empty GPUs, storage errors, auto-fetch SSH, notify/test/pwd errors, prefs, add modal, bad URL', async () => {
    const s1: ServerProfile = {
      id: 'sx1',
      name: 'Node1',
      baseUrl: 'not-a-valid-url',
      token: 't1',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    const s2: ServerProfile = {
      id: 'sx2',
      name: 'Node2',
      baseUrl: 'https://node2.invalid',
      token: 't2',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, latencyMs: 7 });
    hoisted.localNotifyStatusMock.mockResolvedValue('denied');

    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('no storage');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('no storage');
    });

    const api = {
      getNotifyConfig: vi.fn(async () => {
        throw new Error('no notify');
      }),
      updateNotifyConfig: vi
        .fn()
        .mockRejectedValueOnce(new Error('save err'))
        .mockRejectedValueOnce('save str')
        .mockResolvedValueOnce({ ntfyUrl: 'https://ntfy.sh' })
        .mockResolvedValueOnce({ ntfyUrl: 'https://ntfy.sh' })
        .mockRejectedValueOnce(new Error('test err'))
        .mockRejectedValueOnce('test str'),
      testNotify: vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false }),
      getPairing: vi.fn(async () => ({
        token: 't1',
        localUrl: 'https://n1.invalid',
        pairingUri: 'pocketdeck://pair?url=https%3A%2F%2Fn1.invalid&token=t1',
        qrSvg: '<svg></svg>',
      })),
      changePassword: vi.fn().mockRejectedValueOnce(new Error('pwd err')).mockRejectedValueOnce('pwd str'),
      getRemoteSshGpu: vi.fn(async () => {
        throw 'remote str';
      }),
    } as unknown as PocketDeckApi;

    const sshOnlyInfo = makeServerInfo({
      system: {
        cpuCount: 4,
        loadAvg: [0.1, 0.2, 0.3],
        memTotalBytes: 0,
        memUsedBytes: 0,
        uptimeSec: 10,
        gpus: [],
        tmuxSessions: [],
      },
      sshHosts: [{ alias: 'g1', hostname: '10.0.1.9' }],
    });

    const onUpsertServer = vi.fn();
    const h = mount(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s1,
        serverInfo: sshOnlyInfo,
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer: vi.fn(async () => {}),
        onUpsertServer,
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await flush();

    // Open Add node modal & cancel
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('添加'))!
        .click(),
    );
    expect(h.host.textContent).toContain('连接节点');
    act(() => (h.host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());

    // Inline rename cancel button
    act(() => (h.host.querySelector('button[aria-label="改别名"]') as HTMLButtonElement).click());
    act(() => (h.host.querySelector('button[aria-label="取消"]') as HTMLButtonElement).click());

    // QR modal X close button
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('配对码'))!
        .click();
      await Promise.resolve();
    });
    await flush();
    act(() => (h.host.querySelector('.pd-surface button') as HTMLButtonElement).click());

    // Notifications accordion: denied perm, toggle checkboxes, edit inputs, save errors, test ok/fail/errors
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('通知与推送设置'))!
        .click(),
    );
    expect(h.host.textContent).toContain('权限已拒绝');
    const cbs = Array.from(h.host.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    act(() => cbs[1]!.click());
    act(() => cbs[2]!.click());
    act(() => cbs[0]!.click());
    act(() => cbs[0]!.click());
    setInputValue(
      h.host.querySelector('input[placeholder*="ntfy 服务地址"]') as HTMLInputElement,
      'https://n.invalid',
    );
    setInputValue(h.host.querySelector('input[placeholder*="ntfy Topic"]') as HTMLInputElement, 'tpc');
    setInputValue(
      h.host.querySelector('input[placeholder*="Webhook URL"]') as HTMLInputElement,
      'https://w.invalid',
    );
    setInputValue(
      h.host.querySelector('input[placeholder*="回跳地址"]') as HTMLInputElement,
      'https://r.invalid',
    );

    const saveBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '保存')!;
    const testBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '测试')!;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('save err');
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('保存失败');
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('测试通知已发送');
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('未配置或发送失败');
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('test err');
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('测试失败');

    // Password accordion: show/hide toggle + error & non-error catch
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('修改登录密码'))!
        .click(),
    );
    const pwdIn = h.host.querySelector('input[placeholder*="新密码（至少 8 位）"]') as HTMLInputElement;
    const eyeBtn = pwdIn.parentElement!.querySelector('button')!;
    act(() => eyeBtn.click());
    setInputValue(pwdIn, 'longpassword1');
    setInputValue(
      h.host.querySelector('input[placeholder="确认新密码"]') as HTMLInputElement,
      'longpassword1',
    );
    await act(async () => {
      pwdIn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('pwd err');
    await act(async () => {
      pwdIn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('修改失败');

    // Collapse password accordion and clear GPU options (hits gpuTargetOptions.length === 0 clearing selectedGpuTarget)
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('修改登录密码'))!
        .click(),
    );
    h.rerender(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s2,
        serverInfo: makeServerInfo({
          sshHosts: [],
          system: {
            cpuCount: 4,
            loadAvg: [0, 0, 0],
            memTotalBytes: 0,
            memUsedBytes: 0,
            uptimeSec: 1,
            gpus: [],
            tmuxSessions: [],
          },
        }),
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer: vi.fn(async () => {}),
        onUpsertServer,
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await flush();

    // Also test PairingSheet onSuccess inside ServersTab
    act(() => (h.host.querySelector('button[aria-label="连接设置"]') as HTMLButtonElement).click());
    vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(makeServerInfo());
    vi.spyOn(PocketDeckApi.prototype, 'updateNodeAlias').mockResolvedValue({ ok: true, alias: 'Node2' });
    await act(async () => {
      h.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onUpsertServer).toHaveBeenCalled();

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });

  it('covers remaining App branches: matchMedia change, visualViewport #root/focus, live/demo mutations, reauth banner, working badge, and bg Notification poll', async () => {
    vi.useFakeTimers();
    const rootEl = document.createElement('div');
    rootEl.id = 'root';
    document.body.appendChild(rootEl);

    let mqChangeCb: (() => void) | null = null;
    Object.defineProperty(window, 'matchMedia', {
      value: vi.fn(() => ({
        matches: false,
        addEventListener: (_e: string, cb: () => void) => {
          mqChangeCb = cb;
        },
        removeEventListener: vi.fn(),
      })),
      configurable: true,
    });
    const vvListeners: Record<string, Array<() => void>> = {};
    Object.defineProperty(window, 'visualViewport', {
      value: {
        height: 500,
        addEventListener: (e: string, cb: () => void) => {
          (vvListeners[e] ??= []).push(cb);
        },
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    Object.defineProperty(window, 'Notification', {
      value: { permission: 'granted' },
      configurable: true,
    });
    window.scrollTo = vi.fn();
    Object.defineProperty(window, 'scrollY', { value: 20, configurable: true });
    hoisted.isNativeMock.mockReturnValue(false);
    hoisted.networkAddShouldDelay = true;

    upsertServer({ name: '10.0.0.5', baseUrl: 'https://srv1.invalid', token: 'tok1' });
    upsertServer({ name: 'Srv2', baseUrl: 'https://srv2.invalid', token: 'tok2' });
    window.history.replaceState(null, '', '/?agent=w2%3Ap1');

    const alertSpy = vi
      .spyOn(notifyRulesMod, 'evaluateSystemHealthAlerts')
      .mockReturnValue([{ kind: 'error', title: 'High Mem', body: '98%', forceWhenVisible: true }]);
    vi.spyOn(PocketDeckApi.prototype, 'getInfo')
      .mockResolvedValueOnce(
        makeServerInfo({
          alias: 'RenamedByDaemon',
          herdr: {
            available: true,
            running: true,
            sessions: [],
            workspaces: [],
            panes: [],
            agents: [
              {
                paneId: 'w2:p1',
                workspaceId: 'w2',
                tabId: 't2',
                agent: 'codex',
                agentStatus: 'working',
                cwd: '/workspace/api',
                focused: true,
              },
            ],
          },
        }),
      )
      .mockRejectedValueOnce(new apiMod.ApiError('unauthorized', 401, '/api/info'));
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue({
      available: true,
      running: true,
      sessions: [],
      workspaces: [],
      panes: [],
      agents: [],
    });

    const h = mount(createElement(App));
    await flush();
    expect(alertSpy).toHaveBeenCalled();
    expect(hoisted.notifyAgentEventMock).toHaveBeenCalled();

    // matchMedia theme change callback
    act(() => mqChangeCb?.());

    // Invoke ChatTab / TerminalTab / UsageTab / WorkspaceTab callbacks
    act(() => (hoisted.lastChatProps!.onConsumePendingAgent as () => void)());
    act(() => (hoisted.lastChatProps!.onConsumePendingPromptDraft as () => void)());
    act(() => (hoisted.lastChatProps!.onOpenWorkspace as (cwd: string) => void)('/workspace/api'));
    await flush();
    act(() => (hoisted.lastWorkspaceProps!.onReturnToChat as () => void)());
    act(() => (hoisted.lastChatProps!.onOpenServers as () => void)());
    await flush();
    // Working badge should have shown prior to empty refresh; test nav click to usage & back to chat
    act(() =>
      Array.from(h.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('用量'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();
    act(() => (hoisted.lastUsageProps!.onOpenChat as () => void)());
    act(() =>
      (hoisted.lastChatProps!.onOpenTerminal as (t: unknown) => void)({
        backend: 'herdr-agent',
        herdrTarget: 'w2:p1',
      }),
    );
    await flush();
    act(() => (hoisted.lastTerminalProps!.onConsumePendingTarget as () => void)());
    act(() => (hoisted.lastTerminalProps!.onExit as () => void)());

    // visualViewport resize with #root & text input focused + checkbox focused + textarea focused + scrollY > 0
    const txt = document.createElement('input');
    txt.type = 'text';
    rootEl.appendChild(txt);
    txt.focus();
    act(() => {
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
      (window.visualViewport as unknown as { height: number }).height = 500;
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
    });
    expect(rootEl.style.height).toBe('500px');

    const cbIn = document.createElement('input');
    cbIn.type = 'checkbox';
    rootEl.appendChild(cbIn);
    cbIn.focus();
    act(() => {
      (window.visualViewport as unknown as { height: number }).height = 800;
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
    });
    const ta = document.createElement('textarea');
    rootEl.appendChild(ta);
    ta.focus();
    act(() => {
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
    });
    document.dispatchEvent(new Event('focusout'));

    // Background poll with Notification.permission === 'granted'
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await act(async () => {
      vi.advanceTimersByTime(16000);
      await Promise.resolve();
    });
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });

    // Trigger 401 offline diag -> click '更新凭证' and '重连'
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    await flush();
    const reauthBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('更新凭证'),
    );
    if (reauthBtn) act(() => reauthBtn.click());
    const reconnectBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '重连');
    if (reconnectBtn) act(() => reconnectBtn.click());

    // Unmount before delayed Network.addListener resolves (tests cancelled cleanup branch)
    h.unmount();
    await act(async () => {
      hoisted.networkResolveFn?.();
      await Promise.resolve();
    });
    expect(hoisted.networkRemoveMock).toHaveBeenCalled();
    rootEl.remove();
  });
});

describe('Final 100% coverage pass: App mutations, ServersTab auto-SSH, PairingSheet mid-import cancel, DirectoryPicker browse edge cases', () => {
  it('exercises App handleUpsertServer/Delete/Rename/Select in demo mode, toggleThemeQuick, working badge, and unresolvable fileRef', async () => {
    hoisted.demoModeValue = true;
    const info = makeServerInfo({
      alias: 'DemoAlias',
      herdr: {
        available: true,
        running: true,
        sessions: [],
        workspaces: [],
        panes: [],
        agents: [
          {
            paneId: 'w2:p1',
            workspaceId: 'w2',
            tabId: 't2',
            agent: 'codex',
            agentStatus: 'working',
            cwd: '/workspace/api',
            focused: true,
          },
        ],
      },
    });
    vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(info);
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue(info.herdr);
    vi.spyOn(PocketDeckApi.prototype, 'updateNodeAlias').mockResolvedValue({ ok: true, alias: 'NewDemo' });
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, latencyMs: 5 });

    const h = mount(createElement(App));
    await flush();

    // Unresolvable file ref '/' hits copyFallback branch
    act(() => (hoisted.lastChatProps!.onOpenFileRef as (p: string) => void)('/'));

    // Working badge renders (no blocked agents, 1 working agent)
    expect(h.host.querySelector('.animate-pulse')).not.toBeNull();

    // Open ServersTab inside App
    act(() =>
      Array.from(h.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('节点'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();

    // Toggle theme quick (light -> dark -> light)
    const themeBtn = h.host.querySelector('button[aria-label="切换明暗主题"]') as HTMLButtonElement;
    act(() => themeBtn.click());
    act(() => themeBtn.click());

    // Rename server in demo mode
    act(() => (h.host.querySelector('button[aria-label="改别名"]') as HTMLButtonElement).click());
    setInputValue(
      h.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement,
      'DemoRenamed',
    );
    await act(async () => {
      h.host
        .querySelector('input[placeholder*="输入机器别名"]')!
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    // Add second server in demo mode via PairingSheet
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('添加'))!
        .click(),
    );
    setInputValue(h.host.querySelector('input[type="url"]') as HTMLInputElement, 'https://demo2.invalid');
    setInputValue(h.host.querySelector('input[placeholder="输入访问密码"]') as HTMLInputElement, 'tok2');
    setInputValue(h.host.querySelector('input[placeholder*="主力开发机"]') as HTMLInputElement, 'Demo2');
    await act(async () => {
      h.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();

    // Select first server, then delete second server in demo mode
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('DemoRenamed'))!
        .click(),
    );
    await flush();
    const delBtns = h.host.querySelectorAll('button[aria-label="删除"]');
    if (delBtns.length > 0) {
      act(() => (delBtns[delBtns.length - 1] as HTMLButtonElement).click());
    }
    await flush();
  });

  it('exercises App handleUpsertServer/Delete/Rename/Select in live mode + reauth/reconnect buttons', async () => {
    hoisted.demoModeValue = false;
    upsertServer({ name: 'LiveA', baseUrl: 'https://livea.invalid', token: 'toka' });
    upsertServer({ name: 'LiveB', baseUrl: 'https://liveb.invalid', token: 'tokb' });
    vi.spyOn(PocketDeckApi.prototype, 'getInfo')
      .mockResolvedValueOnce(makeServerInfo({ alias: 'LiveA' }))
      .mockRejectedValueOnce(new apiMod.ApiError('unauth', 401, '/api/info'));
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue(makeHerdr());
    vi.spyOn(PocketDeckApi.prototype, 'updateNodeAlias').mockRejectedValue(new Error('offline'));
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, latencyMs: 8 });

    const h = mount(createElement(App));
    await flush();

    // Switch to ServersTab and exercise live rename, select, upsert (edit), delete
    act(() =>
      Array.from(h.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('节点'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();

    act(() => (h.host.querySelector('button[aria-label="改别名"]') as HTMLButtonElement).click());
    setInputValue(
      h.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement,
      'LiveRenamed',
    );
    await act(async () => {
      h.host
        .querySelector('input[placeholder*="输入机器别名"]')!
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    // Add another server in live mode
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('添加'))!
        .click(),
    );
    setInputValue(h.host.querySelector('input[type="url"]') as HTMLInputElement, 'https://livec.invalid');
    setInputValue(h.host.querySelector('input[placeholder="输入访问密码"]') as HTMLInputElement, 'tokc');
    await act(async () => {
      h.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();

    // Select & delete
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('LiveRenamed'))!
        .click(),
    );
    await flush();
    const delBtn = h.host.querySelector('button[aria-label="删除"]') as HTMLButtonElement | null;
    if (delBtn) act(() => delBtn.click());
    await flush();

    // Trigger 401 offline banner buttons ('更新凭证' & '重连')
    const reauthBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('更新凭证'),
    );
    if (reauthBtn) act(() => reauthBtn.click());
    const reconnectBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '重连');
    if (reconnectBtn) act(() => reconnectBtn.click());
    await flush();
  });

  it('exercises ServersTab auto-fetch SSH GPU with localStorage errors and DirectoryPicker browse edge cases', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    const srv: ServerProfile = {
      id: 'ssh-srv',
      name: 'SSHOnly',
      baseUrl: 'https://sshonly.invalid',
      token: 'tok',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    const getRemoteSshGpu = vi.fn(async (alias: string) => ({
      alias,
      online: true,
      gpus: [{ index: 0, name: 'NVIDIA A40', utilPercent: 10, memUsedMiB: 1024, memTotalMiB: 49152 }],
      processes: [],
      checkedAt: '2026-12-17T01:30:00.000Z',
    }));
    const api = {
      getNotifyConfig: vi.fn(async () => ({})),
      getRemoteSshGpu,
      listFiles: vi.fn(async (_root: string, rel: string) => {
        if (rel === 'late') {
          await new Promise((r) => setTimeout(r, 20));
          throw new Error('late fail');
        }
        return {
          cwd: _root,
          path: rel,
          entries: [{ name: 'sub', path: rel ? `${rel}/sub` : 'sub', isDir: true, sizeBytes: 0, mtimeMs: 0 }],
        };
      }),
    } as unknown as PocketDeckApi;
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, latencyMs: 10 });

    const h = mount(
      createElement(ServersTab, {
        api,
        servers: [srv],
        activeServer: srv,
        serverInfo: makeServerInfo({
          sshHosts: [
            { alias: 'A40', hostname: '10.0.1.20', user: 'dev' },
            { alias: 'H100', hostname: '10.0.1.21', user: 'dev' },
          ],
          system: {
            cpuCount: 4,
            loadAvg: [0, 0, 0],
            memTotalBytes: 8 * 1024 ** 3,
            memUsedBytes: 1 * 1024 ** 3,
            uptimeSec: 1,
            gpus: [],
            tmuxSessions: [],
          },
        }),
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer: vi.fn(async () => {}),
        onUpsertServer: vi.fn(),
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await flush();
    expect(getRemoteSshGpu).toHaveBeenCalledWith('A40', false);

    // Pick H100 while localStorage.setItem throws
    act(() => (h.host.querySelector('button[aria-label="选择 GPU 机器"]') as HTMLButtonElement).click());
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('H100'))!
        .click();
    });
    await flush();
    expect(getRemoteSshGpu).toHaveBeenCalledWith('H100', false);

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();

    // DirectoryPicker: browse tab shows Check icon when entry is selected + manualDraft uses currentBrowseFullPath + cancelled catch
    const dp = mount(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/ws/sub',
        browseRoot: '/ws',
        suggestions: [],
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    await flush();
    act(() =>
      Array.from(dp.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('手动输入'))!
        .click(),
    );
    expect((dp.host.querySelector('input[placeholder="/path/to/workspace"]') as HTMLInputElement).value).toBe(
      '/ws/sub',
    );

    // Cancelled error branch on unmount during slow listFiles
    dp.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: false,
        value: '/ws/late',
        browseRoot: '/ws',
        suggestions: [],
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    dp.rerender(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/ws/late',
        browseRoot: '/ws',
        suggestions: [],
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    dp.unmount();
    await new Promise((r) => setTimeout(r, 30));
  });

  it('exercises PairingSheet stopCamera mid-jsqr and unmount during BarcodeDetector detect', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(async () => fakeStream) },
      configurable: true,
    });
    delete (window as { BarcodeDetector?: unknown }).BarcodeDetector;

    const h = mount(createElement(PairingSheet, { initialUrl: 'https://a.invalid', onSuccess: vi.fn() }));
    const scanBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('扫码'),
    )!;
    // Start scan (which awaits import('jsqr')) and immediately click stop before import resolves
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    await act(async () => {
      const stopBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('停止'),
      );
      stopBtn?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(stopTrack).toHaveBeenCalled();

    // Unmount mid-BarcodeDetector.detect()
    let resolveDetect!: (v: Array<{ rawValue?: string }>) => void;
    (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = class {
      detect = vi.fn(
        () =>
          new Promise<Array<{ rawValue?: string }>>((r) => {
            resolveDetect = r;
          }),
      );
    };
    const perfSpy = vi.spyOn(performance, 'now').mockReturnValue(500);
    await act(async () => {
      scanBtn.click();
      await Promise.resolve();
    });
    const vid = h.host.querySelector('video')!;
    vid.play = vi.fn(async () => {});
    Object.defineProperty(vid, 'readyState', { value: 2, configurable: true });
    Object.defineProperty(vid, 'videoWidth', { value: 640, configurable: true });
    Object.defineProperty(vid, 'videoHeight', { value: 480, configurable: true });
    while (rafQueue.length > 0) {
      const cb = rafQueue.shift()!;
      await act(async () => {
        cb(0);
        await Promise.resolve();
      });
    }
    h.unmount();
    await act(async () => {
      resolveDetect?.([{ rawValue: 'pocketdeck://pair?url=https%3A%2F%2Flate.invalid&token=t' }]);
      await Promise.resolve();
    });
    perfSpy.mockRestore();
  });
});

describe('Zero-gap completion for App.tsx and PairingSheet.tsx', () => {
  it('reaches 100% stmts/funcs/lines on App.tsx', async () => {
    // 1) Demo mode auto-rename via info.alias + handleUpsertServer updating existing server + onActivePaneChange + file:/// unresolvable
    hoisted.demoModeValue = true;
    const demoInfo = makeServerInfo({
      alias: 'AutoDemoAlias',
      hostname: 'Demo Node',
    });
    vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(demoInfo);
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue(makeHerdr());
    vi.spyOn(PocketDeckApi.prototype, 'updateNodeAlias').mockResolvedValue({ ok: true, alias: 'Other' });
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, latencyMs: 4 });

    const h = mount(createElement(App));
    await flush();

    // Hit line 270 (handleActivePaneChange)
    act(() => (hoisted.lastChatProps!.onActivePaneChange as (p: string | null) => void)('w1:p1'));
    // Hit lines 735-737 (parseFileRefTarget('file:///') -> { path: '/' }, resolveWorkspaceFileTarget('/') -> null)
    act(() => (hoisted.lastChatProps!.onOpenFileRef as (p: string) => void)('file:///'));

    // Hit visualViewport line 135 (button focused -> isTextInputFocused returns false)
    const vvListeners: Record<string, Array<() => void>> = {};
    Object.defineProperty(window, 'visualViewport', {
      value: {
        height: 800,
        addEventListener: (e: string, cb: () => void) => {
          (vvListeners[e] ??= []).push(cb);
        },
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    h.unmount();

    // Re-mount with visualViewport and focus a <button>
    const hBtn = mount(createElement(App));
    await flush();
    const btn = document.createElement('button');
    document.body.appendChild(btn);
    btn.focus();
    act(() => {
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
    });
    btn.remove();

    // Open ServersTab, edit existing Demo Node (hits lines 638-641), verify demo auto-rename already ran (413-416)
    act(() =>
      Array.from(hBtn.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('节点'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();
    act(() => (hBtn.host.querySelector('button[aria-label="连接设置"]') as HTMLButtonElement).click());
    setInputValue(
      hBtn.host.querySelector('input[placeholder*="主力开发机"]') as HTMLInputElement,
      'UpdatedDemo',
    );
    await act(async () => {
      hBtn.host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    hBtn.unmount();

    // 2) Live mode: auto-rename (418-420), upsertServer (648-651), rename non-active server (681-682), 401 reauth button (913)
    localStorage.clear();
    hoisted.demoModeValue = false;
    upsertServer({ name: '10.0.0.8', baseUrl: 'https://ipnode.invalid', token: 't1' });
    upsertServer({ name: 'SecondLive', baseUrl: 'https://second.invalid', token: 't2' });
    // Put IP node as active
    const saved = JSON.parse(localStorage.getItem('pocketdeck.servers.v1') || '[]') as ServerProfile[];
    const ipSrv = saved.find((s) => s.baseUrl === 'https://ipnode.invalid')!;
    localStorage.setItem('pocketdeck.activeServer.v1', ipSrv.id);

    const getInfoSpy = vi
      .spyOn(PocketDeckApi.prototype, 'getInfo')
      .mockResolvedValue(makeServerInfo({ alias: 'DaemonNamed', hostname: 'ipbox' }));
    const hLive = mount(createElement(App));
    await flush();

    // Switch to ServersTab
    act(() =>
      Array.from(hLive.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('节点'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();

    // Rename non-active server ('SecondLive') -> hits lines 681-682
    const editBtns = hLive.host.querySelectorAll('button[aria-label="改别名"]');
    const secondEditBtn = Array.from(editBtns).find((b) =>
      b.closest('div.flex.items-center.justify-between')?.textContent?.includes('SecondLive'),
    ) as HTMLButtonElement | undefined;
    if (secondEditBtn) {
      act(() => secondEditBtn.click());
      setInputValue(
        hLive.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement,
        'SecondRenamed',
      );
      await act(async () => {
        hLive.host
          .querySelector('input[placeholder*="输入机器别名"]')!
          .closest('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await flush();
    }

    // Add server in live mode with getInfo succeeding -> hits lines 648-651
    act(() =>
      Array.from(hLive.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('添加'))!
        .click(),
    );
    setInputValue(hLive.host.querySelector('input[type="url"]') as HTMLInputElement, 'https://third.invalid');
    setInputValue(hLive.host.querySelector('input[placeholder="输入访问密码"]') as HTMLInputElement, 'tok3');
    await act(async () => {
      hLive.host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();

    // Trigger 401 offline diag via refreshServerInfo and click '更新凭证' (onClick@913)
    getInfoSpy.mockRejectedValue(new apiMod.ApiError('expired', 401, '/api/info'));
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockRejectedValue(
      new apiMod.ApiError('expired', 401, '/api/herdr/status'),
    );
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    await flush();
    const reauthBtn = Array.from(hLive.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('更新凭证'),
    );
    expect(reauthBtn).toBeDefined();
    act(() => reauthBtn!.click());
    hLive.unmount();
  });

  it('reaches 100% stmts/funcs/lines on PairingSheet.tsx (mid-jsqr unmount and stop during tick)', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const stopTrack1 = vi.fn();
    const fakeStream1 = { getTracks: () => [{ stop: stopTrack1 }] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(async () => fakeStream1) },
      configurable: true,
    });
    delete (window as { BarcodeDetector?: unknown }).BarcodeDetector;

    // 1) Hit lines 182-187: unmount after getUserMedia resolves but before await import('jsqr') finishes
    const h1 = mount(createElement(PairingSheet, { initialUrl: 'https://a.invalid', onSuccess: vi.fn() }));
    const scanBtn1 = Array.from(h1.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('扫码'),
    )!;
    act(() => {
      scanBtn1.click();
    });
    await Promise.resolve();
    h1.unmount();
    await flush();
    expect(stopTrack1).toHaveBeenCalled();

    // 2) Hit lines 236-237: stopCamera called while jsQR frame is running
    const stopTrack2 = vi.fn();
    const fakeStream2 = { getTracks: () => [{ stop: stopTrack2 }] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(async () => fakeStream2) },
      configurable: true,
    });
    const h2 = mount(createElement(PairingSheet, { initialUrl: 'https://b.invalid', onSuccess: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(performance, 'now').mockReturnValue(500);
    hoisted.jsqrMock.mockImplementationOnce(() => {
      const stopBtn = Array.from(h2.host.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('停止'),
      );
      stopBtn?.click();
      return null;
    });
    await act(async () => {
      Array.from(h2.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('扫码'))!
        .click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const vid = h2.host.querySelector('video')!;
    vid.play = vi.fn(async () => {});
    Object.defineProperty(vid, 'readyState', { value: 2, configurable: true });
    Object.defineProperty(vid, 'videoWidth', { value: 320, configurable: true });
    Object.defineProperty(vid, 'videoHeight', { value: 240, configurable: true });
    while (rafQueue.length > 0) {
      const cb = rafQueue.shift()!;
      await act(async () => {
        cb(0);
        await Promise.resolve();
      });
    }
    expect(stopTrack2).toHaveBeenCalled();
  });
});

describe('Final 100/100/100/100 branch closure across DirectoryPicker, PairingSheet, ServersTab, App', () => {
  it('closes remaining DirectoryPicker branches (L467, L640, L715)', async () => {
    const api = {
      listFiles: vi.fn(async (_root: string, rel: string) => ({
        cwd: _root,
        path: rel,
        entries: [{ name: 'sub', path: 'sub', isDir: true, sizeBytes: 0, mtimeMs: 0 }],
      })),
    } as unknown as PocketDeckApi;

    const suggestions: WorkspaceSuggestion[] = [
      {
        path: '/ws/proj',
        name: 'proj',
        shortPath: '/ws/proj',
        parentPath: '/ws',
        isCurrent: false,
        isRecent: false,
        activeAgents: 0,
      },
      {
        path: '/ws/proj/child',
        name: 'child',
        shortPath: '/ws/proj/child',
        parentPath: '/ws/proj',
        isCurrent: true,
        isRecent: false,
        activeAgents: 0,
      },
    ];

    // L467: querying 'proj' itself while expanded (autoExpandPaths doesn't include 'proj', falls back to expandedPaths)
    const h1 = mount(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/ws/proj/child',
        browseRoot: '/ws',
        suggestions,
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    setInputValue(h1.host.querySelector('input[type="search"]') as HTMLInputElement, 'proj');
    expect(h1.host.textContent).toContain('匹配目录');
    h1.unmount();

    // L640: browseRoot '' -> shortenPathForDisplay('') || '/'
    const h2 = mount(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '',
        browseRoot: '',
        suggestions: [],
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(h2.host.textContent).toContain('/');
    h2.unmount();

    // L715: browse list shows Check icon when entryFull === selectedNorm
    const h3 = mount(
      createElement(DirectoryPickerSheet, {
        api,
        open: true,
        value: '/ws/sub',
        browseRoot: '/ws',
        suggestions: [],
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    await flush();
    act(() =>
      Array.from(h3.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('返回上一级'))!
        .click(),
    );
    await flush();
    expect(h3.host.querySelector('svg.lucide-check')).not.toBeNull();
    h3.unmount();
  });

  it('closes remaining PairingSheet branches (L51, L73, L246, L288, L289)', async () => {
    let resolveHealth!: (v: Awaited<ReturnType<typeof apiMod.probeHealth>>) => void;
    vi.spyOn(apiMod, 'probeHealth').mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveHealth = r;
        }),
    );
    const h = mount(
      createElement(PairingSheet, {
        sameOriginUrl: '',
        onSuccess: vi.fn(),
      }),
    );
    // L51: update sameOriginUrl from '' to non-empty while baseUrl is still ''
    h.rerender(
      createElement(PairingSheet, {
        sameOriginUrl: 'https://so.invalid',
        onSuccess: vi.fn(),
      }),
    );
    // L73: user types name before auto-alias resolves
    setInputValue(h.host.querySelector('input[placeholder*="主力开发机"]') as HTMLInputElement, 'TypedName');
    await act(async () => {
      resolveHealth({ ok: true, alias: 'AutoAlias', latencyMs: 5 });
      await Promise.resolve();
    });
    expect((h.host.querySelector('input[placeholder*="主力开发机"]') as HTMLInputElement).value).toBe(
      'TypedName',
    );

    // L288-289: info.alias empty -> falls back to health.alias; info.hostname empty -> falls back to health.hostname
    const onSuccess = vi.fn();
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({
      ok: true,
      alias: 'HealthAlias',
      hostname: 'health-host',
      latencyMs: 3,
    });
    vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValueOnce(
      makeServerInfo({ alias: undefined, hostname: '' }),
    );
    h.rerender(
      createElement(PairingSheet, {
        sameOriginUrl: 'https://so.invalid',
        initialUrl: 'https://fb.invalid',
        onSuccess,
      }),
    );
    setInputValue(h.host.querySelector('input[placeholder*="主力开发机"]') as HTMLInputElement, '');
    setInputValue(h.host.querySelector('input[placeholder="输入访问密码"]') as HTMLInputElement, 'tok');
    await act(async () => {
      h.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining({ name: 'HealthAlias' }));

    // L246: getUserMedia rejects after unmount
    let rejectMedia!: (err: unknown) => void;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: vi.fn(
          () =>
            new Promise((_res, rej) => {
              rejectMedia = rej;
            }),
        ),
      },
      configurable: true,
    });
    h.unmount();
    const hScan = mount(createElement(PairingSheet, { initialUrl: 'https://fb.invalid', onSuccess }));
    await act(async () => {
      Array.from(hScan.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('扫码'))!
        .click();
      await Promise.resolve();
    });
    hScan.unmount();
    await act(async () => {
      rejectMedia(new Error('late cam err'));
      await Promise.resolve();
    });
  });

  it('closes remaining ServersTab branches (L127, L190, L193, L202, L207, L239, L250, L322, L426, L828-860)', async () => {
    const s1: ServerProfile = {
      id: 'st1',
      name: 'One',
      baseUrl: 'https://one.invalid',
      token: 't1',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    const s2: ServerProfile = {
      id: 'st2',
      name: 'Two',
      baseUrl: 'https://two.invalid',
      token: 't2',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    // L426: online health with latencyMs 0 (falsy)
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, latencyMs: 0 });
    hoisted.sendTestLocalMock.mockResolvedValueOnce({ ok: false, permission: 'denied', message: 'blocked' });
    localStorage.setItem('pocketdeck.gpuTarget.v1.st1', 'ssh:A40');

    let resolveGpu!: (v: RemoteGpuResponse) => void;
    let rejectGpu!: (e: unknown) => void;
    const getRemoteSshGpu = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<RemoteGpuResponse>((r) => {
            resolveGpu = r;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<RemoteGpuResponse>((_r, rej) => {
            rejectGpu = rej;
          }),
      )
      .mockRejectedValueOnce('non-error string');

    const api = {
      getNotifyConfig: vi.fn(async () => ({
        ntfyUrl: undefined,
        ntfyTopic: undefined,
        webhookUrl: undefined,
        actionBaseUrl: undefined,
      })),
      getPairing: vi.fn(async () => {
        throw new Error('qr failed');
      }),
      getRemoteSshGpu,
    } as unknown as PocketDeckApi;

    const infoWithA40 = makeServerInfo({
      sshHosts: [{ alias: 'A40', hostname: '10.0.1.20' }],
      system: {
        cpuCount: 4,
        loadAvg: [0, 0, 0],
        memTotalBytes: 8 * 1024 ** 3,
        memUsedBytes: 2 * 1024 ** 3,
        uptimeSec: 1,
        gpus: [],
        tmuxSessions: [],
      },
    });

    const onRenameServer = vi.fn(async () => {});
    const h = mount(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s1,
        serverInfo: infoWithA40,
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer,
        onUpsertServer: vi.fn(),
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await flush();
    expect(h.host.textContent).toContain('在线');

    // L127: submit empty inline alias form
    act(() => (h.host.querySelector('button[aria-label="改别名"]') as HTMLButtonElement).click());
    setInputValue(h.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement, '   ');
    await act(async () => {
      h.host
        .querySelector('input[placeholder*="输入机器别名"]')!
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onRenameServer).not.toHaveBeenCalled();

    // L322: getPairing rejects cleanly
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('配对码'))!
        .click();
      await Promise.resolve();
    });

    // L828-829, L839/846/853/860: localNotifyBanner ok=false + undefined notifyCfg fields
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('通知与推送设置'))!
        .click(),
    );
    await act(async () => {
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('开启并测试通知'))!
        .click();
      await Promise.resolve();
    });
    expect(h.host.textContent).toContain('blocked');

    // L190, L193, L207: switch activeServer mid-flight so stale resolve/reject/finally are ignored
    h.rerender(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s2,
        serverInfo: infoWithA40,
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer,
        onUpsertServer: vi.fn(),
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await act(async () => {
      resolveGpu?.({ alias: 'A40', online: true, gpus: [], processes: [], checkedAt: '' });
      await Promise.resolve();
    });

    // L239 falsy branch: render with empty gpu options immediately after st2
    h.rerender(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s2,
        serverInfo: makeServerInfo({
          sshHosts: [],
          system: {
            cpuCount: 4,
            loadAvg: [0, 0, 0],
            memTotalBytes: 8 * 1024 ** 3,
            memUsedBytes: 2 * 1024 ** 3,
            uptimeSec: 1,
            gpus: [],
            tmuxSessions: [],
          },
        }),
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer,
        onUpsertServer: vi.fn(),
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await act(async () => {
      rejectGpu?.(new Error('stale err'));
      await Promise.resolve();
    });
    await flush();

    // L202: non-error string rejection from active server's queryRemoteGpu
    h.rerender(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s2,
        serverInfo: infoWithA40,
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer,
        onUpsertServer: vi.fn(),
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await flush();
    expect(h.host.textContent).toContain('stale err');
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent === '重试')!
        .click(),
    );
    await flush();
    expect(h.host.textContent).toContain('查询失败');
  });

  it('closes remaining App.tsx branches (L67, L118-122, L323, L417-419, L430, L485, L488, L572-586, L632, L658, L669, L679-682, L726-768, L899-900, L921-924)', async () => {
    vi.useFakeTimers();
    // L67: DEMO_SERVER_PROFILE already in localStorage
    localStorage.clear();
    hoisted.demoModeValue = true;
    upsertServer({ id: 'demo-srv', name: 'Demo Node', baseUrl: 'https://demo.invalid', token: 'demo-token' });
    upsertServer({
      name: 'Extra Demo',
      baseUrl: 'https://extra.invalid',
      token: 'tok-x',
      tailscaleIp: '100.64.0.9',
    });
    const hDemo = mount(createElement(App));
    await flush();

    // L632: update Extra Demo without tailscaleIp preserves existing
    act(() =>
      Array.from(hDemo.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('节点'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();
    // L658: delete active demo server (switches active to next)
    const delBtn = hDemo.host.querySelector('button[aria-label="删除"]') as HTMLButtonElement | null;
    if (delBtn) act(() => delBtn.click());
    await flush();
    hDemo.unmount();

    // Live mode branches
    localStorage.clear();
    hoisted.demoModeValue = false;
    vi.spyOn(apiMod, 'detectSameOriginBaseUrl').mockReturnValue('https://orig.invalid');
    // L323: IP hostname with no alias on ?token= boot
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, hostname: '10.0.0.2', latencyMs: 5 });
    window.history.replaceState(null, '', '/?token=boot');
    const hOnboard = mount(createElement(App));
    await flush();
    hOnboard.unmount();

    // Live mode auto-rename (L417-419), empty agents defaultCwd fallback (L430), warn toast (L485), getNotifyEvents catch (L488)
    window.history.replaceState(null, '', '/');
    const res1 = upsertServer({ name: '10.0.0.8', baseUrl: 'https://ip.invalid', token: 't1' });
    const res2 = upsertServer({ name: 'OtherLive', baseUrl: 'https://other.invalid', token: 't2' });
    const { saveActiveServerId } = await import('../lib/storage');
    saveActiveServerId(res1.activeId);

    const getInfoSpy = vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(
      makeServerInfo({
        alias: 'LiveAutoName',
        hostname: 'ipbox',
        herdr: { available: true, running: true, sessions: [], workspaces: [], panes: [], agents: [] },
      }),
    );
    const getHerdrSpy = vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue({
      available: true,
      running: true,
      sessions: [],
      workspaces: [],
      panes: [],
      agents: [],
      notifyEventSeq: 1,
    });
    const getEventsSpy = vi
      .spyOn(PocketDeckApi.prototype, 'getNotifyEvents')
      .mockResolvedValueOnce({
        latestId: 2,
        events: [{ id: 2, timestamp: '2026-12-17T01:00:00.000Z', title: 'Warn!', body: 'b', level: 'warn' }],
      })
      .mockRejectedValueOnce(new Error('inbox down'));

    // VisualViewport + contentEditable + empty input type + non-HTMLElement
    const vvListeners: Record<string, Array<() => void>> = {};
    Object.defineProperty(window, 'visualViewport', {
      value: {
        height: 800,
        addEventListener: (e: string, cb: () => void) => {
          (vvListeners[e] ??= []).push(cb);
        },
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });

    const hLive = mount(createElement(App));
    await flush();

    // Verify L417-419 auto-rename happened
    expect(document.title).toContain('LiveAutoName');

    // L118 (SVG/non-HTMLElement), L119 (contentEditable), L122 (input with empty type)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    document.body.appendChild(svg);
    Object.defineProperty(document, 'activeElement', { value: svg, configurable: true });
    act(() => {
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
    });
    const ce = document.createElement('div');
    Object.defineProperty(ce, 'isContentEditable', { value: true });
    Object.defineProperty(document, 'activeElement', { value: ce, configurable: true });
    act(() => {
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
    });
    const rawIn = document.createElement('input');
    Object.defineProperty(rawIn, 'type', { value: '' });
    Object.defineProperty(document, 'activeElement', { value: rawIn, configurable: true });
    act(() => {
      vvListeners.resize?.forEach((cb) => {
        cb();
      });
    });
    delete (document as { activeElement?: unknown }).activeElement;
    svg.remove();

    // L485 warn toast + L488 catch
    await act(async () => {
      vi.advanceTimersByTime(5100);
      await Promise.resolve();
    });
    getHerdrSpy.mockResolvedValue({
      available: true,
      running: true,
      sessions: [],
      workspaces: [],
      panes: [],
      agents: [],
      notifyEventSeq: 2,
    });
    await act(async () => {
      vi.advanceTimersByTime(5100);
      await Promise.resolve();
    });
    getHerdrSpy.mockResolvedValue({
      available: true,
      running: true,
      sessions: [],
      workspaces: [],
      panes: [],
      agents: [],
      notifyEventSeq: 3,
    });
    await act(async () => {
      vi.advanceTimersByTime(5100);
      await Promise.resolve();
    });
    expect(getEventsSpy).toHaveBeenCalledTimes(2);

    // L572 hidden wake + L574 throttled wake (<1500ms)
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    window.dispatchEvent(new Event('focus'));
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));

    // L735-737 copyFallback when resolveWorkspaceFileTarget returns null + L745/L767 stale + L768 non-error
    const fileRefMod = await import('../lib/file-ref');
    const resolveSpy = vi.spyOn(fileRefMod, 'resolveWorkspaceFileTarget').mockReturnValueOnce(null);
    const openFileRef = hoisted.lastChatProps?.onOpenFileRef as (p: string, cwd?: string) => void;
    act(() => openFileRef('/workspace/app/x.ts'));
    resolveSpy.mockRestore();

    let resolveFirst!: (v: Awaited<ReturnType<PocketDeckApi['getFileContent']>>) => void;
    let rejectFirst!: (e: unknown) => void;
    vi.spyOn(PocketDeckApi.prototype, 'getFileContent')
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r;
          }),
      )
      .mockRejectedValueOnce('string disk error')
      .mockImplementationOnce(
        () =>
          new Promise((_r, rej) => {
            rejectFirst = rej;
          }),
      )
      .mockResolvedValueOnce({
        path: 'a.ts',
        mimeType: 'text/plain',
        isBinary: false,
        sizeBytes: 1,
        content: '',
        rawUrl: '/raw',
      });
    act(() => openFileRef('/workspace/app/first.ts'));
    act(() => openFileRef('/workspace/app/second.ts'));
    await flush();
    await act(async () => {
      resolveFirst?.({
        path: 'first.ts',
        mimeType: 'text/plain',
        isBinary: false,
        sizeBytes: 1,
        content: '',
        rawUrl: '/raw',
      });
      await Promise.resolve();
    });
    act(() => openFileRef('/workspace/app/third.ts'));
    act(() => openFileRef('/workspace/app/fourth.ts'));
    await flush();
    await act(async () => {
      rejectFirst?.(new Error('late err'));
      await Promise.resolve();
    });

    // L899-900 rate_limit banner (429) + L921-924 click '重连'
    getInfoSpy.mockRejectedValue(new apiMod.ApiError('too many', 429, '/api/info'));
    getHerdrSpy.mockRejectedValue(new apiMod.ApiError('too many', 429, '/api/herdr/status'));
    await act(async () => {
      vi.advanceTimersByTime(2000);
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    await flush();
    const reconnectBtn = Array.from(hLive.host.querySelectorAll('button')).find(
      (b) => b.textContent === '重连',
    );
    expect(reconnectBtn).toBeDefined();
    act(() => reconnectBtn!.click());
    await flush();

    // Verify res2 id exists (avoid unused warning) & test Network listener after unmount (L586)
    expect(res2.servers.length).toBeGreaterThanOrEqual(2);
    hLive.unmount();
    act(() => hoisted.networkListenerCb?.({ connected: true }));
  });
});

describe('Final micro-branch closure: ServersTab stale GPU error/finally and App remaining branches', () => {
  it('closes ServersTab L193 (stale error ignored) and L207 (loadingAlias changed before settle)', async () => {
    const s1: ServerProfile = {
      id: 'mg1',
      name: 'One',
      baseUrl: 'https://mg1.invalid',
      token: 't1',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    const s2: ServerProfile = {
      id: 'mg2',
      name: 'Two',
      baseUrl: 'https://mg2.invalid',
      token: 't2',
      lastConnectedAt: '2026-12-01T00:00:00.000Z',
    };
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, latencyMs: 5 });

    const pendingRejects: Array<(e: unknown) => void> = [];
    const pendingResolves: Array<(v: RemoteGpuResponse) => void> = [];
    const getRemoteSshGpu = vi.fn(
      (alias: string) =>
        new Promise<RemoteGpuResponse>((res, rej) => {
          if (alias === 'A40') pendingRejects.push(rej);
          else pendingResolves.push(res);
        }),
    );
    const api = { getNotifyConfig: vi.fn(async () => ({})), getRemoteSshGpu } as unknown as PocketDeckApi;
    const info = makeServerInfo({
      sshHosts: [
        { alias: 'A40', hostname: '10.0.1.20' },
        { alias: 'H100', hostname: '10.0.1.21' },
      ],
      system: {
        cpuCount: 4,
        loadAvg: [0, 0, 0],
        memTotalBytes: 8 * 1024 ** 3,
        memUsedBytes: 2 * 1024 ** 3,
        uptimeSec: 1,
        gpus: [],
        tmuxSessions: [],
      },
    });

    const h = mount(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s1,
        serverInfo: info,
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer: vi.fn(async () => {}),
        onUpsertServer: vi.fn(),
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await flush();
    // Switch to H100 while A40 is still loading -> L207 (: cur branch when A40 settles)
    act(() => (h.host.querySelector('button[aria-label="选择 GPU 机器"]') as HTMLButtonElement).click());
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('H100'))!
        .click(),
    );
    await flush();
    // Now switch activeServer to s2, then reject s1's A40 call -> L193 (stale error ignored)
    h.rerender(
      createElement(ServersTab, {
        api,
        servers: [s1, s2],
        activeServer: s2,
        serverInfo: info,
        visible: true,
        onSelectServer: vi.fn(),
        onRenameServer: vi.fn(async () => {}),
        onUpsertServer: vi.fn(),
        onDeleteServer: vi.fn(),
        onOpenTerminal: vi.fn(),
        onRefreshInfo: vi.fn(async () => {}),
      }),
    );
    await act(async () => {
      pendingRejects[0]?.(new Error('stale A40 reject'));
      await Promise.resolve();
    });
    // Also test L207 on same server: start A40 on s2, switch to H100, then settle A40
    act(() => (h.host.querySelector('button[aria-label="选择 GPU 机器"]') as HTMLButtonElement).click());
    act(() =>
      Array.from(h.host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('H100'))!
        .click(),
    );
    await flush();
    await act(async () => {
      pendingRejects[1]?.(new Error('late A40 on s2'));
      await Promise.resolve();
    });
    h.unmount();
  });

  it('closes App L324, L335, L418, L639, L665, L678, L686-689, L734, L738, L739', async () => {
    // 1) L324: ?token=boot with non-IP hostname and no alias
    localStorage.clear();
    hoisted.demoModeValue = false;
    vi.spyOn(apiMod, 'detectSameOriginBaseUrl').mockReturnValue('https://orig2.invalid');
    vi.spyOn(apiMod, 'probeHealth').mockResolvedValue({ ok: true, hostname: 'office-box', latencyMs: 5 });
    window.history.replaceState(null, '', '/?token=boot2');
    const h1 = mount(createElement(App));
    await flush();
    h1.unmount();

    // 2) Demo mode with 2 servers + stale activeServerId -> L418 (: srv), L639 (existing tailscaleIp undefined), L665 (delete non-active), L678 (: srv), L686 (serverInfo null)
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    hoisted.demoModeValue = true;
    upsertServer({ name: 'Extra Demo', baseUrl: 'https://extra2.invalid', token: 'tok-x' });
    const getInfoSpy = vi.spyOn(PocketDeckApi.prototype, 'getInfo').mockResolvedValue(
      makeServerInfo({
        alias: 'RenamedDemoHost',
        hostname: 'Demo Node',
        tailscale: { available: false, online: false, peers: [] },
      }),
    );
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockResolvedValue(makeHerdr());
    vi.spyOn(PocketDeckApi.prototype, 'updateNodeAlias').mockResolvedValue({ ok: true, alias: 'X' });

    const h2 = mount(createElement(App));
    await flush();
    // Open ServersTab
    act(() =>
      Array.from(h2.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('节点'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();
    // Edit Extra Demo (index 1, no tailscaleIp) -> L639
    const linkBtns = h2.host.querySelectorAll('button[aria-label="连接设置"]');
    if (linkBtns[1]) {
      act(() => (linkBtns[1] as HTMLButtonElement).click());
      await act(async () => {
        h2.host
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      await flush();
    }
    // Rename second server -> L678 (: srv)
    const editBtns2 = h2.host.querySelectorAll('button[aria-label="改别名"]');
    if (editBtns2[1]) {
      act(() => (editBtns2[1] as HTMLButtonElement).click());
      setInputValue(
        h2.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement,
        'SecondDemoNew',
      );
      await act(async () => {
        h2.host
          .querySelector('input[placeholder*="输入机器别名"]')!
          .closest('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await flush();
    }
    // Delete non-active server (index 1) -> L665 (: cur)
    const delBtns2 = h2.host.querySelectorAll('button[aria-label="删除"]');
    if (delBtns2[1]) act(() => (delBtns2[1] as HTMLButtonElement).click());
    await flush();
    h2.unmount();

    // 3) Live mode: stale activeServerId (L335), rename non-active server (L687-689), rename with serverInfo === null (L686), openFileRef with serverInfo/herdrStatus/activeCwd all empty (L734, L738, L739)
    localStorage.clear();
    hoisted.demoModeValue = false;
    upsertServer({ name: 'LiveOne', baseUrl: 'https://lo.invalid', token: 't1' });
    upsertServer({ name: 'LiveTwo', baseUrl: 'https://lt.invalid', token: 't2' });
    const { saveActiveServerId } = await import('../lib/storage');
    saveActiveServerId('non-existent-id');
    getInfoSpy.mockRejectedValue(new Error('offline'));
    vi.spyOn(PocketDeckApi.prototype, 'getHerdrStatus').mockRejectedValue(new Error('offline'));
    vi.spyOn(PocketDeckApi.prototype, 'getFileContent').mockResolvedValue({
      path: 'x.ts',
      mimeType: 'text/plain',
      isBinary: false,
      sizeBytes: 1,
      content: '',
      rawUrl: '/raw',
    });

    const h3 = mount(createElement(App));
    await flush();
    // L734, L738, L739: openFileRef with no preferredCwd, activeCwd='', serverInfo=null, herdrStatus=null
    act(() => (hoisted.lastChatProps!.onOpenFileRef as (p: string) => void)('/tmp/x.ts'));
    await flush();

    // Open ServersTab and rename BOTH active (index 0, serverInfo===null -> L686) and non-active (index 1 -> L687-689)
    act(() =>
      Array.from(h3.host.querySelectorAll('nav button'))
        .find((b) => b.textContent?.includes('节点'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await flush();
    const editBtns3 = h3.host.querySelectorAll('button[aria-label="改别名"]');
    act(() => (editBtns3[0] as HTMLButtonElement).click());
    setInputValue(
      h3.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement,
      'RenameActiveOffline',
    );
    await act(async () => {
      h3.host
        .querySelector('input[placeholder*="输入机器别名"]')!
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    const editBtns4 = h3.host.querySelectorAll('button[aria-label="改别名"]');
    act(() => (editBtns4[1] as HTMLButtonElement).click());
    setInputValue(
      h3.host.querySelector('input[placeholder*="输入机器别名"]') as HTMLInputElement,
      'RenameOtherOffline',
    );
    await act(async () => {
      h3.host
        .querySelector('input[placeholder*="输入机器别名"]')!
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    h3.unmount();
  });
});
