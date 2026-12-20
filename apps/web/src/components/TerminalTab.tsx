import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { ArrowLeft, ChevronDown, Keyboard, RefreshCw, Send } from 'lucide-react';
import type { HerdrStatus, ServerInfo, TerminalClientMsg, TerminalServerMsg } from '@pocket-deck/shared';
import { useAndroidBack } from '../lib/android-bridge';
import type { PocketDeckApi } from '../lib/api';
import { attachTerminalTouchScroll } from '../lib/terminal-scroll';
import type { ResolvedTheme } from '../lib/theme';
import { TerminalKeyboard } from './TerminalKeyboard';
import { TerminalPasteModal, TerminalTargetPickerModal } from './terminal/TerminalModals';

export interface TerminalAttachTarget {
  backend: 'tmux' | 'herdr-agent' | 'herdr-shell' | 'herdr-session' | 'ssh' | 'shell';
  tmuxSession?: string;
  herdrTarget?: string;
  sshHost?: string;
  cwd?: string;
  command?: string;
  label?: string;
}

interface TerminalTabProps {
  api: PocketDeckApi;
  serverInfo: ServerInfo | null;
  herdrStatus: HerdrStatus | null;
  activeCwd: string;
  pendingTarget: TerminalAttachTarget | null;
  onConsumePendingTarget: () => void;
  onRefreshSystem?: () => Promise<void>;
  onExit?: () => void;
  visible: boolean;
  theme?: ResolvedTheme;
}

const LIGHT_XTERM_THEME: ITheme = {
  background: '#faf6f3',
  foreground: '#26242a',
  cursor: '#4d669e',
  cursorAccent: '#faf6f3',
  selectionBackground: 'rgba(77, 102, 158, 0.22)',
  black: '#26242a',
  red: '#c95a5a',
  green: '#3f9a6b',
  yellow: '#c7852a',
  blue: '#4d669e',
  magenta: '#8c5e9b',
  cyan: '#3a7f8c',
  white: '#ebe5e2',
  brightBlack: '#77727d',
  brightRed: '#d96b6b',
  brightGreen: '#4db37d',
  brightYellow: '#d6973c',
  brightBlue: '#607bb5',
  brightMagenta: '#a272b0',
  brightCyan: '#4d96a3',
  brightWhite: '#ffffff',
};

const DARK_XTERM_THEME: ITheme = {
  background: '#111116',
  foreground: '#efedf0',
  cursor: '#9db4ee',
  cursorAccent: '#111116',
  selectionBackground: 'rgba(157, 180, 238, 0.28)',
  black: '#2d2c35',
  red: '#e07777',
  green: '#5cb88a',
  yellow: '#e2a84b',
  blue: '#9db4ee',
  magenta: '#c9a3e2',
  cyan: '#7ec4cf',
  white: '#dcd9e0',
  brightBlack: '#787482',
  brightRed: '#eb9393',
  brightGreen: '#7ad0a4',
  brightYellow: '#ecc072',
  brightBlue: '#b8caf5',
  brightMagenta: '#dcbeee',
  brightCyan: '#9ed7e0',
  brightWhite: '#ffffff',
};

function describeTarget(target: TerminalAttachTarget): string {
  if (target.label) return target.label;
  switch (target.backend) {
    case 'herdr-agent':
      return `Herdr · ${target.herdrTarget || 'default'}`;
    case 'herdr-shell':
      return `Herdr Shell`;
    case 'herdr-session':
      return `Herdr Session · ${target.herdrTarget || 'default'}`;
    case 'tmux':
      return `tmux:${target.tmuxSession || 'main'}`;
    case 'ssh':
      return `ssh ${target.sshHost || ''}`;
    case 'shell':
      return 'Shell';
  }
}

export function TerminalTab({
  api,
  serverInfo,
  herdrStatus,
  activeCwd,
  pendingTarget,
  onConsumePendingTarget,
  onRefreshSystem,
  onExit,
  visible,
  theme = 'light',
}: TerminalTabProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [target, setTarget] = useState<TerminalAttachTarget>(() => {
    const firstAgent = herdrStatus?.agents?.[0];
    if (firstAgent) {
      return {
        backend: 'herdr-agent',
        herdrTarget: firstAgent.paneId,
        cwd: firstAgent.cwd,
        label: firstAgent.workspaceLabel || firstAgent.paneId,
      };
    }
    return {
      backend: 'shell',
      cwd: activeCwd || serverInfo?.defaultCwd,
      label: 'Shell',
    };
  });
  const [wsState, setWsState] = useState<'connecting' | 'connected' | 'closed' | 'error'>('connecting');
  const wsStateRef = useRef(wsState);
  wsStateRef.current = wsState;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  useAndroidBack(visible && pickerOpen, () => setPickerOpen(false));
  useAndroidBack(visible && pasteModalOpen, () => setPasteModalOpen(false));
  useAndroidBack(visible && !pickerOpen && !pasteModalOpen && Boolean(onExit), () => onExit?.());
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [pcKeyboardOpen, setPcKeyboardOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('pd_term_pc_kb');
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch {
      // ignore
    }
    return typeof window !== 'undefined' && window.innerWidth < 768;
  });
  const [cmdInput, setCmdInput] = useState('');
  const cmdInputRef = useRef<HTMLInputElement>(null);
  const pcKeyboardOpenRef = useRef(pcKeyboardOpen);
  pcKeyboardOpenRef.current = pcKeyboardOpen;
  const lastTouchScrollTsRef = useRef(0);

  const togglePcKeyboard = useCallback((next?: boolean) => {
    const resolved = next !== undefined ? next : !pcKeyboardOpenRef.current;
    pcKeyboardOpenRef.current = resolved;
    setPcKeyboardOpen(resolved);
    try {
      localStorage.setItem('pd_term_pc_kb', resolved ? '1' : '0');
    } catch {
      // ignore
    }
    if (resolved) {
      termRef.current?.blur();
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
  }, []);

  const switchToSystemIme = useCallback(() => {
    flushSync(() => {
      togglePcKeyboard(false);
    });
    cmdInputRef.current?.focus();
  }, [togglePcKeyboard]);
  const [termFontSize, setTermFontSize] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('pd_term_font_size'));
      if (Number.isFinite(saved) && saved >= 9 && saved <= 18) return saved;
    } catch {
      // ignore
    }
    return typeof window !== 'undefined' && window.innerWidth < 430 ? 11 : 13;
  });

  const effectiveCwd = target.cwd || activeCwd || serverInfo?.defaultCwd || '';
  const effectiveCwdRef = useRef(effectiveCwd);
  effectiveCwdRef.current = effectiveCwd;

  const sendWs = useCallback((msg: TerminalClientMsg) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const sendInput = useCallback(
    (data: string, focusTerm = false) => {
      sendWs({ type: 'input', data });
      if (focusTerm) {
        termRef.current?.focus();
      }
    },
    [sendWs],
  );

  const handleSubmitCmd = (withEnter: boolean) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setReconnectSeq((n) => n + 1);
      return;
    }
    const payload = withEnter ? `${cmdInput}\r` : cmdInput;
    if (!payload) return;
    ws.send(JSON.stringify({ type: 'input', data: payload } satisfies TerminalClientMsg));
    setCmdInput('');
  };

  // Initialize xterm once
  // biome-ignore lint/correctness/useExhaustiveDependencies: initialize xterm once; theme and fontSize are synced by dedicated effects below
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: termFontSize,
      lineHeight: 1.28,
      scrollback: 4000,
      theme: theme === 'dark' ? DARK_XTERM_THEME : LIGHT_XTERM_THEME,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    let pendingInputBuf = '';
    let inputFlushScheduled = false;
    const flushPendingInput = () => {
      inputFlushScheduled = false;
      if (!pendingInputBuf) return;
      const chunk = pendingInputBuf;
      pendingInputBuf = '';
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data: chunk } satisfies TerminalClientMsg));
      }
    };

    const dataDisp = term.onData((data) => {
      pendingInputBuf += data;
      if (!inputFlushScheduled) {
        inputFlushScheduled = true;
        queueMicrotask(flushPendingInput);
      }
    });

    const detachTouchScroll = attachTerminalTouchScroll(
      el,
      term,
      (data) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data } satisfies TerminalClientMsg));
        }
      },
      () => {
        lastTouchScrollTsRef.current = Date.now();
      },
    );

    const doFit = () => {
      try {
        fit.fit();
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows } satisfies TerminalClientMsg),
          );
        }
      } catch {
        // ignore
      }
    };

    const resizeObserver = new ResizeObserver(doFit);
    resizeObserver.observe(el);
    window.addEventListener('resize', doFit);
    window.visualViewport?.addEventListener('resize', doFit);

    return () => {
      detachTouchScroll();
      window.removeEventListener('resize', doFit);
      window.visualViewport?.removeEventListener('resize', doFit);
      resizeObserver.disconnect();
      dataDisp.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  // Live theme sync on light/dark toggle
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = theme === 'dark' ? DARK_XTERM_THEME : LIGHT_XTERM_THEME;
    }
  }, [theme]);

  // Dynamic font-size zoom + PTY resize
  useEffect(() => {
    try {
      localStorage.setItem('pd_term_font_size', String(termFontSize));
    } catch {
      // ignore
    }
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    term.options.fontSize = termFontSize;
    requestAnimationFrame(() => {
      try {
        fit.fit();
        sendWs({ type: 'resize', cols: term.cols, rows: term.rows });
      } catch {
        // ignore
      }
    });
  }, [termFontSize, sendWs]);

  // Re-fit when visible & auto-reconnect if dropped
  useEffect(() => {
    if (!visible) return;
    if (wsStateRef.current === 'closed' || wsStateRef.current === 'error') {
      setReconnectSeq((n) => n + 1);
    }
    const id = requestAnimationFrame(() => {
      const fit = fitRef.current;
      const term = termRef.current;
      if (fit && term) {
        try {
          fit.fit();
          sendWs({ type: 'resize', cols: term.cols, rows: term.rows });
        } catch {
          // ignore
        }
      }
    });
    return () => cancelAnimationFrame(id);
  }, [visible, sendWs]);

  // Accept external attach target
  useEffect(() => {
    if (!pendingTarget) return;
    setTarget(pendingTarget);
    setReconnectSeq((n) => n + 1);
    onConsumePendingTarget();
  }, [pendingTarget, onConsumePendingTarget]);

  // Manage WS terminal session with automatic mobile reconnect on network/sleep drop
  const reconnectAttemptRef = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnectSeq is an intentional trigger to re-establish the WS session
  useEffect(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;

    let disposed = false;
    let intentionalExit = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    setWsState('connecting');
    const wsUrl = api.buildWsUrl('/ws/terminal');
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    let pingTimer: ReturnType<typeof setInterval> | null = null;

    ws.onopen = () => {
      if (disposed) {
        ws.close();
        return;
      }
      reconnectAttemptRef.current = 0;
      try {
        fit.fit();
      } catch {
        // ignore
      }
      const cols = Math.max(20, term.cols || 80);
      const rows = Math.max(8, term.rows || 24);
      const attachMsg: TerminalClientMsg = {
        type: 'attach',
        backend: target.backend,
        tmuxSession: target.tmuxSession,
        herdrTarget: target.herdrTarget,
        sshHost: target.sshHost,
        cwd: effectiveCwdRef.current || undefined,
        command: target.command,
        cols,
        rows,
      };
      ws.send(JSON.stringify(attachMsg));
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' } satisfies TerminalClientMsg));
        }
      }, 20000);
    };

    ws.onmessage = (ev) => {
      if (disposed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as TerminalServerMsg;
        if (msg.type === 'ready') {
          setWsState('connected');
          if (!pcKeyboardOpenRef.current) {
            term.focus();
          }
        } else if (msg.type === 'output') {
          term.write(msg.data);
        } else if (msg.type === 'exit') {
          intentionalExit = true;
          setWsState('closed');
          term.writeln(`\r\n[终端已退出 code=${msg.code ?? 'null'}]`);
        } else if (msg.type === 'error') {
          setWsState('error');
          term.writeln(`\r\n[错误] ${msg.message}`);
        }
      } catch {
        // ignore
      }
    };

    ws.onerror = () => {
      if (disposed) return;
      setWsState('error');
    };
    ws.onclose = () => {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (disposed) return;
      setWsState((prev) => (prev === 'error' ? 'error' : 'closed'));
      if (!intentionalExit && visibleRef.current && !(typeof document !== 'undefined' && document.hidden)) {
        const delay = Math.min(6000, 1000 * 1.7 ** reconnectAttemptRef.current);
        reconnectAttemptRef.current += 1;
        retryTimer = setTimeout(() => {
          if (!disposed) setReconnectSeq((n) => n + 1);
        }, delay);
      }
    };

    const onWake = () => {
      if (disposed || intentionalExit || !visibleRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        reconnectAttemptRef.current = 0;
        setReconnectSeq((n) => n + 1);
      }
    };
    window.addEventListener('online', onWake);
    document.addEventListener('visibilitychange', onWake);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (pingTimer) clearInterval(pingTimer);
      window.removeEventListener('online', onWake);
      document.removeEventListener('visibilitychange', onWake);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
    };
  }, [api, target, reconnectSeq]);

  const handlePaste = async () => {
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) {
          sendInput(text);
          return;
        }
      }
    } catch {
      // fall through
    }
    setPasteText('');
    setPasteModalOpen(true);
  };

  const selectTarget = (next: TerminalAttachTarget) => {
    termRef.current?.clear();
    setTarget(next);
    setPickerOpen(false);
    setReconnectSeq((n) => n + 1);
  };

  return (
    <div className="flex h-full flex-col bg-transparent">
      {/* Slim 1-Row Target Bar */}
      <div className="pd-bar flex items-center justify-between gap-1.5 border-b px-2.5 py-2 sm:px-3">
        {onExit && (
          <button
            type="button"
            onClick={onExit}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
            title="返回"
            aria-label="返回上一页"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            void onRefreshSystem?.();
            setPickerOpen(true);
          }}
          className="flex min-h-[36px] min-w-0 flex-1 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--entry)] px-3 text-left active:opacity-80"
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{
              backgroundColor:
                wsState === 'connected'
                  ? 'var(--ok)'
                  : wsState === 'connecting'
                    ? 'var(--warn)'
                    : 'var(--danger)',
            }}
          />
          <span className="truncate font-mono text-xs font-medium text-[var(--primary)]">
            {describeTarget(target)}
          </span>
          <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--secondary)]" />
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <div className="flex items-center overflow-hidden rounded-full border border-[var(--border)] bg-[var(--entry)]">
            <button
              type="button"
              onClick={() => setTermFontSize((s) => Math.max(9, s - 1))}
              className="flex h-8 w-8 items-center justify-center font-mono text-[11px] text-[var(--secondary)] active:text-[var(--primary)]"
              aria-label="缩小字体"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => setTermFontSize((s) => Math.min(18, s + 1))}
              className="flex h-8 w-8 items-center justify-center border-l border-[var(--border)] font-mono text-[11px] text-[var(--secondary)] active:text-[var(--primary)]"
              aria-label="放大字体"
            >
              A+
            </button>
          </div>
          <button
            type="button"
            onClick={() => togglePcKeyboard()}
            className="flex h-8 w-8 items-center justify-center rounded-full transition active:opacity-75"
            style={
              pcKeyboardOpen
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                : { color: 'var(--secondary)' }
            }
            title={pcKeyboardOpen ? '收起电脑键盘' : '展开电脑键盘'}
            aria-label={pcKeyboardOpen ? '收起电脑键盘' : '展开电脑键盘'}
          >
            <Keyboard className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              termRef.current?.clear();
              setReconnectSeq((n) => n + 1);
            }}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
            title="重连"
            aria-label="重连"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Maximized XTerm Canvas */}
      <div
        className="relative min-h-0 flex-1 overflow-hidden"
        style={{ backgroundColor: theme === 'dark' ? '#111116' : '#faf6f3' }}
        onClick={() => {
          if (Date.now() - lastTouchScrollTsRef.current < 300) return;
          if (!pcKeyboardOpen) {
            termRef.current?.focus();
          }
        }}
      >
        <div ref={containerRef} className="h-full w-full" />
      </div>

      {/* Either Full Desktop-style PC Keyboard OR Clean System IME Input (no extra virtual key strip) */}
      {pcKeyboardOpen ? (
        <TerminalKeyboard
          onSendData={(data) => sendInput(data)}
          onPaste={() => void handlePaste()}
          onClear={() => termRef.current?.clear()}
          onSwitchToSystemIme={switchToSystemIme}
          onCollapse={() => togglePcKeyboard(false)}
        />
      ) : (
        <div className="pd-bar border-t px-3 py-1.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmitCmd(true);
            }}
            className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--entry)] p-1 pl-3.5"
          >
            <input
              ref={cmdInputRef}
              type="text"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder={wsState === 'connected' ? '输入命令或中文回车发送…' : '终端重连中…'}
              enterKeyHint="send"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="min-h-[32px] min-w-0 flex-1 bg-transparent font-mono text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:outline-none"
            />
            <button
              type="submit"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--entry)] active:opacity-85"
              aria-label="发送命令"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      )}

      {/* Target Picker Modal */}
      <TerminalTargetPickerModal
        open={pickerOpen}
        herdrStatus={herdrStatus}
        onSelectTarget={selectTarget}
        onClose={() => setPickerOpen(false)}
      />

      {/* Paste Fallback Modal */}
      <TerminalPasteModal
        open={pasteModalOpen}
        text={pasteText}
        onChangeText={setPasteText}
        onConfirm={() => {
          if (pasteText) sendInput(pasteText);
          setPasteModalOpen(false);
        }}
        onClose={() => setPasteModalOpen(false)}
      />
    </div>
  );
}
