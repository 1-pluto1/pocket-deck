import type { HerdrStatus, ServerInfo } from '@pocket-deck/shared';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MockTermInstance {
  cols: number;
  rows: number;
  options: Record<string, unknown>;
  loadAddon: ReturnType<typeof vi.fn>;
  open: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  writeln: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  blur: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  onData: ReturnType<typeof vi.fn>;
  _emitData: (data: string) => void;
  _disposeData: ReturnType<typeof vi.fn>;
}

const mockState = vi.hoisted(() => ({
  terms: [] as MockTermInstance[],
  fits: [] as Array<{ fit: ReturnType<typeof vi.fn> }>,
  fitShouldThrow: false,
  touchScrollSend: null as ((data: string) => void) | null,
  touchScrollMark: null as (() => void) | null,
  touchScrollDetach: vi.fn(),
  backHandlers: [] as Array<{ enabled: boolean; cb: () => void }>,
}));

vi.mock('@xterm/xterm', () => {
  return {
    Terminal: class MockXTerm {
      cols = 80;
      rows = 24;
      options: Record<string, unknown>;
      loadAddon = vi.fn();
      open = vi.fn();
      write = vi.fn();
      writeln = vi.fn();
      clear = vi.fn();
      focus = vi.fn();
      blur = vi.fn();
      dispose = vi.fn();
      private dataCb: ((d: string) => void) | null = null;
      _disposeData = vi.fn();
      onData = vi.fn((cb: (d: string) => void) => {
        this.dataCb = cb;
        return { dispose: this._disposeData };
      });
      _emitData(d: string) {
        this.dataCb?.(d);
      }
      constructor(opts: Record<string, unknown>) {
        this.options = { ...opts };
        mockState.terms.push(this as unknown as MockTermInstance);
      }
    },
  };
});

vi.mock('@xterm/addon-fit', () => {
  return {
    FitAddon: class MockFitAddon {
      fit = vi.fn(() => {
        if (mockState.fitShouldThrow) {
          throw new Error('fit failed');
        }
      });
      constructor() {
        mockState.fits.push(this);
      }
    },
  };
});

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

vi.mock('../lib/terminal-scroll', () => ({
  attachTerminalTouchScroll: vi.fn(
    (_el: HTMLElement, _term: unknown, send: (data: string) => void, onScroll: () => void) => {
      mockState.touchScrollSend = send;
      mockState.touchScrollMark = onScroll;
      return mockState.touchScrollDetach;
    },
  ),
}));

vi.mock('../lib/android-bridge', () => ({
  useAndroidBack: vi.fn((enabled: boolean, cb: () => void) => {
    mockState.backHandlers.push({ enabled, cb });
  }),
}));

import { TerminalKeyboard } from '../components/TerminalKeyboard';
import { type TerminalAttachTarget, TerminalTab } from '../components/TerminalTab';
import { TerminalPasteModal, TerminalTargetPickerModal } from '../components/terminal/TerminalModals';
import { PocketDeckApi } from '../lib/api';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  });

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  openNow() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  emitJson(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

class MockResizeObserver {
  static latestCb: (() => void) | null = null;
  static disconnectSpy = vi.fn();
  constructor(cb: () => void) {
    MockResizeObserver.latestCb = cb;
  }
  observe() {}
  disconnect() {
    MockResizeObserver.disconnectSpy();
  }
}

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

const sampleHerdr: HerdrStatus = {
  available: true,
  running: true,
  sessions: [],
  workspaces: [],
  panes: [],
  agents: [
    {
      paneId: 'w1:p1',
      workspaceId: 'w1',
      workspaceLabel: 'Claude Deck',
      tabId: 't1',
      agent: 'claude',
      agentName: 'Claude Code',
      agentStatus: 'working',
      cwd: '/workspace/app',
      focused: true,
    },
    {
      paneId: 'w2:p2',
      workspaceId: 'w2',
      tabId: 't2',
      agent: 'codex',
      agentStatus: 'blocked',
      cwd: '/workspace/api',
      focused: false,
    },
  ],
};

const sampleServerInfo: ServerInfo = {
  version: '0.3.2',
  hostname: 'devbox',
  platform: 'linux',
  arch: 'x64',
  defaultCwd: '/workspace/default',
  allowedRoot: '/workspace',
  workspaces: ['/workspace/app'],
  engines: [],
  sshHosts: [],
  herdr: sampleHerdr,
  tailscale: { available: false, online: false, peers: [] },
  system: {
    cpuCount: 4,
    loadAvg: [0.5, 0.4, 0.3],
    memTotalBytes: 8 * 1024 ** 3,
    memUsedBytes: 2 * 1024 ** 3,
    uptimeSec: 120,
    gpus: [],
    tmuxSessions: [],
  },
};

function dispatchPointer(el: Element, type: string) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
}

function dispatchMouseDown(el: Element) {
  const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
  return ev;
}

beforeEach(() => {
  mockState.terms = [];
  mockState.fits = [];
  mockState.fitShouldThrow = false;
  mockState.touchScrollSend = null;
  mockState.touchScrollMark = null;
  mockState.touchScrollDetach = vi.fn();
  mockState.backHandlers = [];
  MockWebSocket.instances = [];
  MockResizeObserver.latestCb = null;
  MockResizeObserver.disconnectSpy = vi.fn();
  localStorage.clear();
  vi.stubGlobal('WebSocket', MockWebSocket);
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true, writable: true });
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
});

afterEach(() => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()?.();
    } catch {
      // already unmounted
    }
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TerminalModals', () => {
  it('handles TerminalTargetPickerModal closed, empty, claude/codex agent selection, backdrop, and close', () => {
    const onSelectTarget = vi.fn();
    const onClose = vi.fn();

    const h = mount(
      createElement(TerminalTargetPickerModal, {
        open: false,
        herdrStatus: null,
        onSelectTarget,
        onClose,
      }),
    );
    expect(h.host.innerHTML).toBe('');

    h.rerender(
      createElement(TerminalTargetPickerModal, {
        open: true,
        herdrStatus: null,
        onSelectTarget,
        onClose,
      }),
    );
    expect(h.host.textContent).toContain('暂无运行中的 Agent 终端');

    h.rerender(
      createElement(TerminalTargetPickerModal, {
        open: true,
        herdrStatus: sampleHerdr,
        onSelectTarget,
        onClose,
      }),
    );
    expect(h.host.textContent).toContain('w1:p1 · claude');
    expect(h.host.textContent).toContain('w2:p2 · codex');
    expect(h.host.textContent).toContain('Claude Deck');

    const inner = h.host.querySelector('.pd-surface') as HTMLElement;
    act(() => {
      inner.click();
    });
    expect(onClose).not.toHaveBeenCalled();

    const backdrop = h.host.firstElementChild as HTMLElement;
    act(() => {
      backdrop.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    const closeBtn = h.host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement;
    act(() => {
      closeBtn.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    const codexBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('w2:p2 · codex'),
    )!;
    act(() => {
      codexBtn.click();
    });
    expect(onSelectTarget).toHaveBeenCalledWith({
      backend: 'herdr-agent',
      herdrTarget: 'w2:p2',
      cwd: '/workspace/api',
      label: 'w2:p2',
    });

    const claudeBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Claude Deck'),
    )!;
    act(() => {
      claudeBtn.click();
    });
    expect(onSelectTarget).toHaveBeenCalledWith({
      backend: 'herdr-agent',
      herdrTarget: 'w1:p1',
      cwd: '/workspace/app',
      label: 'Claude Deck',
    });
  });

  it('handles TerminalPasteModal closed, editing, close, cancel, and confirm', () => {
    const onChangeText = vi.fn();
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    const h = mount(
      createElement(TerminalPasteModal, {
        open: false,
        text: '',
        onChangeText,
        onConfirm,
        onClose,
      }),
    );
    expect(h.host.innerHTML).toBe('');

    h.rerender(
      createElement(TerminalPasteModal, {
        open: true,
        text: 'hello',
        onChangeText,
        onConfirm,
        onClose,
      }),
    );

    const textarea = h.host.querySelector('textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(textarea, 'pasted cmd');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onChangeText).toHaveBeenCalledWith('pasted cmd');

    const closeBtn = h.host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement;
    act(() => closeBtn.click());
    expect(onClose).toHaveBeenCalledTimes(1);

    const cancelBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '取消')!;
    act(() => cancelBtn.click());
    expect(onClose).toHaveBeenCalledTimes(2);

    const sendBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '发送')!;
    act(() => sendBtn.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('TerminalKeyboard', () => {
  it('exercises PC keyboard, modifiers, Shift+Tab, Esc, Ctrl+C, repeatable arrows/backspace, Fn tab, and Agent macros', () => {
    vi.useFakeTimers();
    const onSendData = vi.fn();
    const onPaste = vi.fn();
    const onClear = vi.fn();
    const onSwitchToSystemIme = vi.fn();
    const onCollapse = vi.fn();

    const h = mount(
      createElement(TerminalKeyboard, {
        onSendData,
        onPaste,
        onClear,
        onSwitchToSystemIme,
        onCollapse,
      }),
    );

    // Every button's onMouseDown should preventDefault so xterm keeps focus
    for (const btn of Array.from(h.host.querySelectorAll('button'))) {
      const ev = dispatchMouseDown(btn);
      expect(ev.defaultPrevented).toBe(true);
    }

    const clickLabel = (text: string) => {
      const btn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === text);
      if (!btn) throw new Error(`button not found: ${text}`);
      act(() => btn.click());
    };

    const clickAria = (label: string) => {
      const btn = h.host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
      if (!btn) throw new Error(`aria button not found: ${label}`);
      act(() => btn.click());
    };

    // Header utilities
    clickLabel('中文');
    expect(onSwitchToSystemIme).toHaveBeenCalledTimes(1);
    clickAria('粘贴');
    expect(onPaste).toHaveBeenCalledTimes(1);
    clickAria('清屏');
    expect(onClear).toHaveBeenCalledTimes(1);
    clickAria('收起键盘');
    expect(onCollapse).toHaveBeenCalledTimes(1);

    // PC top row
    clickLabel('Esc');
    clickLabel('Tab');
    clickLabel('S+Tab');
    clickLabel('C-c');
    clickLabel('Home');
    clickLabel('End');
    clickLabel('PgUp');
    clickLabel('PgDn');
    expect(onSendData).toHaveBeenCalledWith('\x1b');
    expect(onSendData).toHaveBeenCalledWith('\t');
    expect(onSendData).toHaveBeenCalledWith('\x1b[Z');
    expect(onSendData).toHaveBeenCalledWith('\x03');

    // Printable base keys
    clickLabel('!1');
    clickLabel('q');
    clickLabel('a');
    clickLabel('z');
    clickLabel('?/');
    clickLabel('_-');
    clickLabel('Space');
    clickLabel(':.');
    clickAria('回车');

    // Shift oneshot -> uppercase & shifted symbols, then consumed
    clickLabel('⇧');
    clickLabel('!');
    clickLabel('⇧');
    clickLabel('Q');
    clickLabel('⇧');
    clickLabel('A');
    clickLabel('⇧');
    clickLabel('Z');
    clickLabel('⇧');
    clickLabel('?');
    clickLabel('⇧');
    clickLabel('_');
    clickLabel('⇧');
    clickLabel(':');

    // Shift locked + Ctrl oneshot + Alt locked banner & cancel
    clickLabel('⇧');
    clickLabel('⇧');
    expect(h.host.textContent).toContain('⇪');
    clickLabel('Ctrl');
    clickLabel('Alt');
    clickLabel('Alt');
    expect(h.host.textContent).toContain('组合键已激活');
    expect(h.host.textContent).toContain('Ctrl');
    expect(h.host.textContent).toContain('Alt(锁)');
    expect(h.host.textContent).toContain('Shift(锁)');
    clickLabel('取消');
    expect(h.host.textContent).not.toContain('组合键已激活');

    // Ctrl locked banner + Alt oneshot
    clickLabel('Ctrl');
    clickLabel('Ctrl');
    clickLabel('Alt');
    expect(h.host.textContent).toContain('Ctrl(锁)');
    clickLabel('取消');

    // Shift oneshot in banner (when Ctrl is also active)
    clickLabel('Ctrl');
    clickLabel('⇧');
    expect(h.host.textContent).toContain('Ctrl + Shift');
    clickLabel('取消');

    // Alt alone (Ctrl off) hits falsy Ctrl branch + mousedown on cancel button
    clickLabel('Alt');
    expect(h.host.textContent).toContain('Alt · 请按目标键');
    const cancelBannerBtn = Array.from(h.host.querySelectorAll('button')).find(
      (b) => b.textContent === '取消',
    )!;
    expect(dispatchMouseDown(cancelBannerBtn).defaultPrevented).toBe(true);
    act(() => cancelBannerBtn.click());

    // Repeatable Backspace & Arrow keys
    const bsBtn = h.host.querySelector('button[aria-label="退格"]')!;
    act(() => {
      dispatchPointer(bsBtn, 'pointerdown');
      vi.advanceTimersByTime(500);
      dispatchPointer(bsBtn, 'pointerup');
    });
    const sendCountAfterBs = onSendData.mock.calls.length;
    expect(sendCountAfterBs).toBeGreaterThan(2);

    // Repeat with stop via pointerleave (no timers left active)
    const upBtn = h.host.querySelector('button[aria-label="Up"]')!;
    act(() => {
      dispatchPointer(upBtn, 'pointerdown');
      dispatchPointer(upBtn, 'pointerleave');
    });
    for (const arrow of ['Left', 'Down', 'Right']) {
      const btn = h.host.querySelector(`button[aria-label="${arrow}"]`)!;
      act(() => {
        dispatchPointer(btn, 'pointerdown');
        dispatchPointer(btn, 'pointercancel');
      });
    }

    // Switch to Fn tab
    clickLabel('F键/符号');
    for (const btn of Array.from(h.host.querySelectorAll('button'))) {
      dispatchMouseDown(btn);
    }
    clickLabel('F1');
    clickLabel('F12');
    clickLabel('Ctrl');
    clickLabel('Alt');
    clickLabel('Ins');
    clickLabel('Del');
    clickLabel('Home');
    clickLabel('End');
    clickLabel('PgUp');
    clickLabel('PgDn');
    clickLabel('~');
    clickLabel('+');
    clickLabel('?');
    const fnBs = h.host.querySelector('button[aria-label="退格"]')!;
    act(() => {
      dispatchPointer(fnBs, 'pointerdown');
      dispatchPointer(fnBs, 'pointerup');
    });
    clickAria('回车');

    // Switch to Agent/终端 tab
    clickLabel('Agent/终端');
    expect(h.host.textContent).toContain('Agent 常用（agy / claude / codex）');
    for (const btn of Array.from(h.host.querySelectorAll('button'))) {
      dispatchMouseDown(btn);
    }
    const clickMacro = (prefix: string) => {
      const btn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent?.includes(prefix))!;
      act(() => btn.click());
    };
    clickMacro('中断');
    clickMacro('强停');
    clickMacro('切模式');
    clickMacro('换行');
    clickMacro('清屏');
    clickMacro('tmux 前缀');
    clickMacro('Vim 保存');
    clickMacro('Vim 强退');
    expect(onSendData).toHaveBeenCalledWith('\x1b:wq\r');
    expect(onSendData).toHaveBeenCalledWith('\x1b:q!\r');
  });
});

describe('TerminalTab', () => {
  it('attaches to claude/codex herdr panes, handles WS lifecycle, reconnect, resize, font zoom, paste, IME, and back handlers', async () => {
    vi.useFakeTimers();
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    const onConsumePendingTarget = vi.fn();
    const onRefreshSystem = vi.fn(async () => {});
    const onExit = vi.fn();

    // Test saved fontSize & pcKeyboard = '0'
    localStorage.setItem('pd_term_font_size', '15');
    localStorage.setItem('pd_term_pc_kb', '0');

    const h = mount(
      createElement(TerminalTab, {
        api,
        serverInfo: sampleServerInfo,
        herdrStatus: sampleHerdr,
        activeCwd: '/workspace/app',
        pendingTarget: null,
        onConsumePendingTarget,
        onRefreshSystem,
        onExit,
        visible: true,
        theme: 'light',
      }),
    );

    const term = mockState.terms[0]!;
    expect(term.options.fontSize).toBe(15);
    expect(h.host.textContent).toContain('Claude Deck');

    // Back button exits
    const backBtn = h.host.querySelector('button[aria-label="返回上一页"]') as HTMLButtonElement;
    act(() => backBtn.click());
    expect(onExit).toHaveBeenCalledTimes(1);

    // Trigger latest useAndroidBack exit callback
    const lastExitHook = mockState.backHandlers.filter((b) => b.enabled).at(-1);
    act(() => lastExitHook?.cb());
    expect(onExit).toHaveBeenCalledTimes(2);

    // WS attach + ready + ping + output + malformed JSON + error + exit
    const ws1 = MockWebSocket.instances[0]!;
    act(() => ws1.openNow());
    const attach = JSON.parse(ws1.sent[0]!);
    expect(attach).toMatchObject({ type: 'attach', backend: 'herdr-agent', herdrTarget: 'w1:p1' });

    act(() => ws1.emitJson({ type: 'ready' }));
    expect(term.focus).toHaveBeenCalled();

    // Keepalive ping
    act(() => vi.advanceTimersByTime(20000));
    expect(ws1.sent.some((s) => JSON.parse(s).type === 'ping')).toBe(true);

    // Output & malformed JSON
    act(() => {
      ws1.emitJson({ type: 'output', data: 'hello claude' });
      ws1.onmessage?.({ data: '{not-json' });
    });
    expect(term.write).toHaveBeenCalledWith('hello claude');

    // xterm onData microtask batching
    act(() => {
      term._emitData('a');
      term._emitData('b');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(ws1.sent.some((s) => s.includes('"data":"ab"'))).toBe(true);

    // Touch scroll send & click suppression within 300ms
    act(() => {
      mockState.touchScrollSend?.('\x1b[A');
      mockState.touchScrollMark?.();
    });
    const canvasWrap = term.open.mock.calls[0]![0].parentElement as HTMLElement;
    const focusBeforeClick = term.focus.mock.calls.length;
    act(() => canvasWrap.click());
    expect(term.focus.mock.calls.length).toBe(focusBeforeClick);

    // Click after 300ms focuses xterm when PC keyboard closed
    act(() => vi.advanceTimersByTime(350));
    act(() => canvasWrap.click());
    expect(term.focus.mock.calls.length).toBe(focusBeforeClick + 1);

    // ResizeObserver & window resize & visualViewport resize
    act(() => {
      MockResizeObserver.latestCb?.();
      window.dispatchEvent(new Event('resize'));
    });

    // Theme dark switch
    h.rerender(
      createElement(TerminalTab, {
        api,
        serverInfo: sampleServerInfo,
        herdrStatus: sampleHerdr,
        activeCwd: '/workspace/app',
        pendingTarget: null,
        onConsumePendingTarget,
        onRefreshSystem,
        onExit,
        visible: true,
        theme: 'dark',
      }),
    );
    expect((term.options.theme as { background: string }).background).toBe('#111116');

    // Font zoom A- / A+
    const zoomOut = h.host.querySelector('button[aria-label="缩小字体"]') as HTMLButtonElement;
    const zoomIn = h.host.querySelector('button[aria-label="放大字体"]') as HTMLButtonElement;
    act(() => {
      zoomOut.click();
      zoomIn.click();
      zoomIn.click();
    });
    expect(term.options.fontSize).toBe(16);

    // Command input form: empty sends Enter, valid sends cmd + \r
    const input = h.host.querySelector('input[type="text"]') as HTMLInputElement;
    const form = h.host.querySelector('form') as HTMLFormElement;
    const sentBeforeEmpty = ws1.sent.length;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(ws1.sent.length).toBe(sentBeforeEmpty + 1);
    expect(ws1.sent.at(-1)).toContain('"data":"\\r"');

    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      inputSetter.call(input, 'ls -la');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(ws1.sent.some((s) => s.includes('ls -la\\r'))).toBe(true);

    // Server error & exit messages
    act(() => {
      ws1.emitJson({ type: 'error', message: 'boom' });
    });
    expect(term.writeln).toHaveBeenCalledWith('\r\n[错误] boom');

    act(() => {
      ws1.emitJson({ type: 'exit', code: null });
    });
    expect(term.writeln).toHaveBeenCalledWith('\r\n[终端已退出 code=null]');

    // Close after intentional exit should NOT schedule retry
    const wsCountBeforeClose = MockWebSocket.instances.length;
    act(() => {
      ws1.readyState = MockWebSocket.CLOSED;
      ws1.onclose?.();
      vi.advanceTimersByTime(10000);
    });
    expect(MockWebSocket.instances.length).toBe(wsCountBeforeClose);

    // Submitting cmd when WS is closed triggers reconnect
    act(() => {
      inputSetter.call(input, 'pwd');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(MockWebSocket.instances.length).toBe(wsCountBeforeClose + 1);

    // Unintentional close while visible & not hidden schedules auto-reconnect
    const ws2 = MockWebSocket.instances.at(-1)!;
    act(() => {
      ws2.openNow();
      ws2.readyState = MockWebSocket.CLOSED;
      ws2.onclose?.();
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(MockWebSocket.instances.length).toBe(wsCountBeforeClose + 2);

    // WS error & wake via online event when CLOSED
    const ws3 = MockWebSocket.instances.at(-1)!;
    act(() => {
      ws3.onerror?.();
      ws3.readyState = MockWebSocket.CLOSED;
      window.dispatchEvent(new Event('online'));
    });
    expect(MockWebSocket.instances.length).toBe(wsCountBeforeClose + 3);

    // When hidden, onWake does nothing; when toggled visible again while closed, reconnects
    const ws4 = MockWebSocket.instances.at(-1)!;
    act(() => {
      ws4.readyState = MockWebSocket.CLOSED;
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      ws4.onclose?.();
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    });
    h.rerender(
      createElement(TerminalTab, {
        api,
        serverInfo: sampleServerInfo,
        herdrStatus: sampleHerdr,
        activeCwd: '/workspace/app',
        pendingTarget: null,
        onConsumePendingTarget,
        onRefreshSystem,
        onExit,
        visible: false,
        theme: 'dark',
      }),
    );
    h.rerender(
      createElement(TerminalTab, {
        api,
        serverInfo: sampleServerInfo,
        herdrStatus: sampleHerdr,
        activeCwd: '/workspace/app',
        pendingTarget: null,
        onConsumePendingTarget,
        onRefreshSystem,
        onExit,
        visible: true,
        theme: 'dark',
      }),
    );
    expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(wsCountBeforeClose + 4);

    // Toggle PC keyboard open, verify ready doesn't steal focus, click canvas doesn't focus
    const kbToggle = h.host.querySelector('button[aria-label="展开电脑键盘"]') as HTMLButtonElement;
    act(() => kbToggle.click());
    expect(term.blur).toHaveBeenCalled();

    const wsOpenKb = MockWebSocket.instances.at(-1)!;
    act(() => {
      wsOpenKb.openNow();
      term.focus.mockClear();
      wsOpenKb.emitJson({ type: 'ready' });
    });
    expect(term.focus).not.toHaveBeenCalled();

    // Send data from PC keyboard, clear, paste clipboard success, paste fallback modal
    const escBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === 'Esc')!;
    act(() => escBtn.click());
    expect(wsOpenKb.sent.some((s) => s.includes('\\u001b'))).toBe(true);

    const clearBtn = h.host.querySelector('button[aria-label="清屏"]') as HTMLButtonElement;
    act(() => clearBtn.click());
    expect(term.clear).toHaveBeenCalled();

    // Clipboard paste succeeds
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: vi.fn(async () => 'clip-text') },
      configurable: true,
    });
    const pasteBtn = h.host.querySelector('button[aria-label="粘贴"]') as HTMLButtonElement;
    await act(async () => {
      pasteBtn.click();
      await Promise.resolve();
    });
    expect(wsOpenKb.sent.some((s) => s.includes('clip-text'))).toBe(true);

    // Clipboard throws -> fallback modal -> confirm non-empty -> close
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: vi.fn(async () => Promise.reject(new Error('denied'))) },
      configurable: true,
    });
    await act(async () => {
      pasteBtn.click();
      await Promise.resolve();
    });
    const pasteArea = h.host.querySelector('textarea') as HTMLTextAreaElement;
    const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => {
      taSetter.call(pasteArea, 'manual-paste');
      pasteArea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const sendModalBtn = Array.from(h.host.querySelectorAll('button')).find((b) => b.textContent === '发送')!;
    act(() => sendModalBtn.click());
    expect(wsOpenKb.sent.some((s) => s.includes('manual-paste'))).toBe(true);

    // Re-open paste modal and dismiss via Android back, then reopen and dismiss via close button
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    await act(async () => {
      pasteBtn.click();
      await Promise.resolve();
    });
    const pasteBack = mockState.backHandlers.filter((b) => b.enabled).at(-1);
    act(() => pasteBack?.cb());

    await act(async () => {
      pasteBtn.click();
      await Promise.resolve();
    });
    act(() => (h.host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());

    // Switch back to system IME via PC keyboard button
    const imeBtn = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('中文'),
    )!;
    act(() => imeBtn.click());
    expect(h.host.querySelector('input[type="text"]')).not.toBeNull();

    // Open PC keyboard again and collapse via button
    act(() => (h.host.querySelector('button[aria-label="展开电脑键盘"]') as HTMLButtonElement).click());
    act(() => (h.host.querySelector('button[aria-label="收起键盘"]') as HTMLButtonElement).click());

    // Target picker modal open -> refreshSystem -> back close -> reopen & pick codex
    const pickerTrigger = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Claude Deck'),
    )!;
    act(() => pickerTrigger.click());
    expect(onRefreshSystem).toHaveBeenCalled();
    const pickerBack = mockState.backHandlers.filter((b) => b.enabled).at(-1);
    act(() => pickerBack?.cb());

    // Open picker and close via X button
    act(() => pickerTrigger.click());
    act(() => (h.host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());

    act(() => pickerTrigger.click());
    const codexOpt = Array.from(h.host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('w2:p2 · codex'),
    )!;
    act(() => codexOpt.click());
    expect(h.host.textContent).toContain('w2:p2');

    // Manual reconnect button
    const reconnectBtn = h.host.querySelector('button[aria-label="重连"]') as HTMLButtonElement;
    act(() => reconnectBtn.click());

    // Disposed WS callbacks are safely ignored
    const latestWs = MockWebSocket.instances.at(-1)!;
    h.unmount();
    expect(mockState.touchScrollDetach).toHaveBeenCalled();
    expect(MockResizeObserver.disconnectSpy).toHaveBeenCalled();
    act(() => {
      latestWs.onopen?.();
      latestWs.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'late' }) });
      latestWs.onerror?.();
      latestWs.onclose?.();
    });
  });

  it('covers all describeTarget variants, storage errors, fit errors, default shell target, and exit code', () => {
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true, writable: true });

    const onConsume = vi.fn();
    const targets: TerminalAttachTarget[] = [
      { backend: 'herdr-agent' },
      { backend: 'herdr-shell' },
      { backend: 'herdr-session' },
      { backend: 'tmux' },
      { backend: 'ssh' },
      { backend: 'shell' },
    ];

    const h = mount(
      createElement(TerminalTab, {
        api,
        serverInfo: null,
        herdrStatus: null,
        activeCwd: '',
        pendingTarget: null,
        onConsumePendingTarget: onConsume,
        visible: true,
      }),
    );

    expect(h.host.textContent).toContain('Shell');
    expect(mockState.terms[0]!.options.fontSize).toBe(13);

    const expectedLabels = [
      'Herdr · default',
      'Herdr Shell',
      'Herdr Session · default',
      'tmux:main',
      'ssh ',
      'Shell',
    ];
    for (let i = 0; i < targets.length; i++) {
      h.rerender(
        createElement(TerminalTab, {
          api,
          serverInfo: null,
          herdrStatus: null,
          activeCwd: '',
          pendingTarget: targets[i]!,
          onConsumePendingTarget: onConsume,
          visible: true,
        }),
      );
      expect(h.host.textContent).toContain(expectedLabels[i]!);
    }

    // Exercise fit throwing paths, ping when WS closed, exit with numeric code
    mockState.fitShouldThrow = true;
    mockState.terms[0]!.cols = 0;
    mockState.terms[0]!.rows = 0;
    const ws = MockWebSocket.instances.at(-1)!;
    act(() => {
      ws.openNow();
      ws.emitJson({ type: 'exit', code: 0 });
      MockResizeObserver.latestCb?.();
    });
    expect(mockState.terms[0]!.writeln).toHaveBeenCalledWith('\r\n[终端已退出 code=0]');

    // Toggle visible false->true while fit throws, and toggle pcKeyboard while setItem throws
    h.rerender(
      createElement(TerminalTab, {
        api,
        serverInfo: null,
        herdrStatus: null,
        activeCwd: '',
        pendingTarget: null,
        onConsumePendingTarget: onConsume,
        visible: false,
      }),
    );
    h.rerender(
      createElement(TerminalTab, {
        api,
        serverInfo: null,
        herdrStatus: null,
        activeCwd: '',
        pendingTarget: null,
        onConsumePendingTarget: onConsume,
        visible: true,
      }),
    );
    act(() => (h.host.querySelector('button[aria-label="展开电脑键盘"]') as HTMLButtonElement).click());

    // Font size change with fit throwing
    const zoomIn = h.host.querySelector('button[aria-label="放大字体"]') as HTMLButtonElement;
    act(() => zoomIn.click());

    // Trigger ping interval while WS closed + online wake after intentional exit (no-op)
    vi.useFakeTimers();
    act(() => {
      ws.readyState = MockWebSocket.CLOSED;
      vi.advanceTimersByTime(20000);
      window.dispatchEvent(new Event('online'));
    });
    vi.useRealTimers();

    // pcKeyboard='1' branch and narrow width fontSize branch
    mockState.fitShouldThrow = false;
    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
    localStorage.setItem('pd_term_pc_kb', '1');
    Object.defineProperty(window, 'innerWidth', { value: 360, configurable: true, writable: true });
    const h2 = mount(
      createElement(TerminalTab, {
        api,
        serverInfo: null,
        herdrStatus: {
          available: true,
          running: true,
          sessions: [],
          workspaces: [],
          panes: [],
          agents: [
            {
              paneId: 'w9:p1',
              workspaceId: 'w9',
              tabId: 't1',
              agent: 'codex',
              agentStatus: 'idle',
              cwd: '/workspace/z',
              focused: false,
            },
          ],
        },
        activeCwd: '/workspace/z',
        pendingTarget: null,
        onConsumePendingTarget: vi.fn(),
        visible: false,
      }),
    );
    expect(h2.host.textContent).toContain('w9:p1');
    expect(mockState.terms[1]!.options.fontSize).toBe(11);
  });
});

describe('TerminalTab final branch closure', () => {
  it('covers dark initial theme, visualViewport resize listeners, defaultCwd fallback, error->close state, and wake when OPEN/intentionalExit', () => {
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    const vvRemove = vi.fn();
    Object.defineProperty(window, 'visualViewport', {
      value: { addEventListener: vi.fn(), removeEventListener: vvRemove },
      configurable: true,
    });

    const h = mount(
      createElement(TerminalTab, {
        api,
        serverInfo: sampleServerInfo,
        herdrStatus: null,
        activeCwd: '',
        pendingTarget: null,
        onConsumePendingTarget: vi.fn(),
        visible: true,
        theme: 'dark',
      }),
    );

    const term = mockState.terms.at(-1)!;
    expect((term.options.theme as { background: string }).background).toBe('#111116');

    const ws = MockWebSocket.instances.at(-1)!;
    act(() => {
      ws.openNow();
      // L468: wake while WS is OPEN is ignored
      window.dispatchEvent(new Event('online'));
      // L457: error followed by close preserves 'error' state
      ws.onerror?.();
      ws.readyState = MockWebSocket.CLOSED;
      ws.onclose?.();
    });

    // Trigger visualViewport remove on unmount (L298, L303)
    h.unmount();
    expect(vvRemove).toHaveBeenCalled();

    // Cover L194 (effectiveCwd === '') and serverInfo.defaultCwd fallback + intentionalExit wake no-op
    const h2 = mount(
      createElement(TerminalTab, {
        api,
        serverInfo: sampleServerInfo,
        herdrStatus: null,
        activeCwd: '',
        pendingTarget: { backend: 'shell' },
        onConsumePendingTarget: vi.fn(),
        visible: true,
        theme: 'light',
      }),
    );
    const ws2 = MockWebSocket.instances.at(-1)!;
    act(() => {
      ws2.openNow();
      ws2.emitJson({ type: 'exit', code: 0 });
      window.dispatchEvent(new Event('online'));
    });
    h2.unmount();

    const h3 = mount(
      createElement(TerminalTab, {
        api,
        serverInfo: null,
        herdrStatus: null,
        activeCwd: '',
        pendingTarget: { backend: 'shell' },
        onConsumePendingTarget: vi.fn(),
        visible: true,
        theme: 'light',
      }),
    );
    const ws3 = MockWebSocket.instances.at(-1)!;
    act(() => ws3.openNow());
    h3.unmount();
  });
});
