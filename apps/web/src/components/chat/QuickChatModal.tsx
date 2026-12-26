import type { QuickChatEngine } from '@pocket-deck/shared';
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  History,
  MessageCircle,
  Send,
  Sparkles,
  Square,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAndroidBack } from '../../lib/android-bridge';
import type { PocketDeckApi } from '../../lib/api';
import { resolveScrollStickState, resolveTouchEndStickState } from '../../lib/chat-scroll';
import { isDemoMode } from '../../lib/demo-env';
import {
  deleteQuickChatThread,
  deriveQuickChatTitle,
  loadQuickChatState,
  type QuickChatStoreState,
  type QuickChatThread,
  saveQuickChatState,
  upsertQuickChatThread,
} from '../../lib/quick-chat-store';
import { getModelPresetsForEngine } from '../../lib/slash-commands';
import { MarkdownView } from '../MarkdownView';
import { ScrollToBottomPill } from './ChatTimelineChrome';
import { ModelPickerModal } from './ModelPickerModal';

export interface QuickChatModalProps {
  open: boolean;
  visible: boolean;
  api: PocketDeckApi;
  onClose: () => void;
}

interface LocalQuickMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
  error?: string;
}

const QUICK_CHAT_ENGINES: readonly QuickChatEngine[] = ['agy', 'claude', 'codex'];
const DEFAULT_ENGINE: QuickChatEngine = 'agy';
const DEFAULT_MODEL = 'gemini-helium-medium';

const STARTER_CHIPS: readonly string[] = ['帮我理一下思路', '用大白话解释一个概念', '帮我润色一段文字'];

function createEmptyStoreState(): QuickChatStoreState {
  return { activeId: null, threads: [] };
}

function sanitizeMessagesForPersist(list: LocalQuickMessage[]): LocalQuickMessage[] {
  return list.flatMap((msg) => {
    if (msg.role === 'assistant' && !msg.text.trim() && !msg.error) return [];
    if (msg.streaming) {
      const { streaming: _streaming, ...rest } = msg;
      return [rest];
    }
    return [msg];
  });
}

function formatModelLabel(engine: QuickChatEngine, model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return '默认模型';
  const preset = getModelPresetsForEngine(engine).find((p) => p.id === trimmed);
  if (preset) {
    return preset.tier ? `${preset.label} · ${preset.tier}` : preset.label;
  }
  return trimmed;
}

function formatThreadTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 172800) return '昨天';
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function QuickChatModal({ open, visible, api, onClose }: QuickChatModalProps) {
  const [initialHydration] = useState(() => {
    const initialStore = isDemoMode() ? createEmptyStoreState() : loadQuickChatState();
    const activeThread = initialStore.activeId
      ? /* v8 ignore next */ (initialStore.threads.find((t) => t.id === initialStore.activeId) ?? null)
      : null;
    return { initialStore, activeThread };
  });

  const [store, setStore] = useState<QuickChatStoreState>(initialHydration.initialStore);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    initialHydration.activeThread?.id ?? null,
  );
  const [messages, setMessages] = useState<LocalQuickMessage[]>(() =>
    initialHydration.activeThread ? [...initialHydration.activeThread.messages] : [],
  );
  const [engine, setEngine] = useState<QuickChatEngine>(
    initialHydration.activeThread?.engine ?? DEFAULT_ENGINE,
  );
  const [model, setModel] = useState<string>(initialHydration.activeThread?.model ?? DEFAULT_MODEL);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [customModelInput, setCustomModelInput] = useState('');
  const [stickToBottom, setStickToBottom] = useState(true);

  const storeRef = useRef<QuickChatStoreState>(initialHydration.initialStore);
  const activeThreadIdRef = useRef<string | null>(initialHydration.activeThread?.id ?? null);
  const messagesRef = useRef<LocalQuickMessage[]>(messages);
  const engineRef = useRef<QuickChatEngine>(engine);
  const modelRef = useRef<string>(model);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const seqRef = useRef(0);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottomRef = useRef(true);
  const prevScrollTopRef = useRef(0);
  const userDraggingRef = useRef(false);

  const makeId = useCallback((prefix: string) => {
    seqRef.current += 1;
    return `${prefix}-${Date.now()}-${seqRef.current}`;
  }, []);

  const persistStore = useCallback((next: QuickChatStoreState) => {
    storeRef.current = next;
    setStore(next);
    if (!isDemoMode()) {
      saveQuickChatState(next);
    }
  }, []);

  const replaceMessages = useCallback(
    (next: LocalQuickMessage[] | ((prev: LocalQuickMessage[]) => LocalQuickMessage[])) => {
      const resolved = typeof next === 'function' ? next(messagesRef.current) : next;
      messagesRef.current = resolved;
      setMessages(resolved);
      return resolved;
    },
    [],
  );

  const setActiveThread = useCallback((nextId: string | null) => {
    activeThreadIdRef.current = nextId;
    setActiveThreadId(nextId);
  }, []);

  const setEngineSynced = useCallback((nextEngine: QuickChatEngine) => {
    engineRef.current = nextEngine;
    setEngine(nextEngine);
  }, []);

  const setModelSynced = useCallback((nextModel: string) => {
    modelRef.current = nextModel;
    setModel(nextModel);
  }, []);

  const persistThreadSnapshot = useCallback(
    (params: {
      threadId: string | null;
      list: LocalQuickMessage[];
      threadEngine: QuickChatEngine;
      threadModel: string;
      touchUpdatedAt?: boolean;
    }): string | null => {
      const sanitized = sanitizeMessagesForPersist(params.list);
      /* v8 ignore next */
      if (sanitized.length === 0) return params.threadId;

      const now = Date.now();
      /* v8 ignore next */
      const targetId = params.threadId ?? makeId('qc-t');
      const existing = storeRef.current.threads.find((t) => t.id === targetId);
      const thread: QuickChatThread = {
        id: targetId,
        title: deriveQuickChatTitle(sanitized),
        engine: params.threadEngine,
        model: params.threadModel,
        messages: sanitized,
        createdAt: existing?.createdAt ?? now,
        updatedAt: params.touchUpdatedAt === false && existing ? existing.updatedAt : now,
      };
      const upserted = upsertQuickChatThread(storeRef.current, thread);
      const nextStore: QuickChatStoreState = {
        ...upserted,
        activeId: targetId,
      };
      persistStore(nextStore);
      return targetId;
    },
    [makeId, persistStore],
  );

  const cancelActiveStream = useCallback(() => {
    requestIdRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const abortAndKeepPartial = useCallback(
    (options?: { closeOverlays?: boolean }) => {
      const hadStream = abortRef.current !== null || messagesRef.current.some((msg) => msg.streaming);
      if (hadStream) {
        cancelActiveStream();
        const cleaned = replaceMessages((prev) =>
          prev.flatMap((msg) => {
            if (!msg.streaming) return [msg];
            if (!msg.text.trim() && !msg.error) return [];
            const { streaming: _streaming, ...rest } = msg;
            return [rest];
          }),
        );
        setStreaming(false);
        persistThreadSnapshot({
          threadId: activeThreadIdRef.current,
          list: cleaned,
          threadEngine: engineRef.current,
          threadModel: modelRef.current,
        });
      }
      if (options?.closeOverlays) {
        setHistoryOpen((prev) => (prev ? false : prev));
        setModelPickerOpen((prev) => (prev ? false : prev));
        setCustomModelInput((prev) => (prev === '' ? prev : ''));
      }
    },
    [cancelActiveStream, persistThreadSnapshot, replaceMessages],
  );

  const handleClose = useCallback(() => {
    abortAndKeepPartial({ closeOverlays: true });
    onClose();
  }, [abortAndKeepPartial, onClose]);

  // Abort any in-flight stream cleanly when modal closes from parent, keeping saved history intact.
  useEffect(() => {
    if (!open) {
      abortAndKeepPartial({ closeOverlays: true });
    }
  }, [open, abortAndKeepPartial]);

  // Abort any in-flight stream on unmount and persist already-streamed partial text via refs.
  useEffect(() => {
    return () => {
      const hadStream = abortRef.current !== null || messagesRef.current.some((msg) => msg.streaming);
      requestIdRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      if (!hadStream || isDemoMode()) return;

      const sanitized = sanitizeMessagesForPersist(messagesRef.current);
      /* v8 ignore next */
      if (sanitized.length === 0) return;
      const now = Date.now();
      /* v8 ignore next */
      const targetId = activeThreadIdRef.current ?? `qc-t-${now}-${seqRef.current + 1}`;
      const existing = storeRef.current.threads.find((t) => t.id === targetId);
      const thread: QuickChatThread = {
        id: targetId,
        title: deriveQuickChatTitle(sanitized),
        engine: engineRef.current,
        model: modelRef.current,
        messages: sanitized,
        /* v8 ignore next */
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      const nextStore: QuickChatStoreState = {
        ...upsertQuickChatThread(storeRef.current, thread),
        activeId: targetId,
      };
      saveQuickChatState(nextStore);
    };
  }, []);

  // Layered Android Back: close ModelPickerModal -> history drawer -> QuickChatModal.
  useAndroidBack(visible && open && modelPickerOpen, () => {
    setModelPickerOpen(false);
    setCustomModelInput('');
  });
  useAndroidBack(visible && open && !modelPickerOpen && historyOpen, () => {
    setHistoryOpen(false);
  });
  useAndroidBack(visible && open && !modelPickerOpen && !historyOpen, handleClose);

  // Close on Escape in the same layered order when visible.
  useEffect(() => {
    if (!open || !visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (modelPickerOpen) {
        setModelPickerOpen(false);
        setCustomModelInput('');
        return;
      }
      if (historyOpen) {
        setHistoryOpen(false);
        return;
      }
      handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, visible, modelPickerOpen, historyOpen, handleClose]);

  // Auto-grow composer textarea.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure height whenever input or open changes
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 130)}px`;
  }, [input, open]);

  // Stick-to-bottom scrolling for streaming tokens without hijacking manual scroll-up.
  const lastMsg = messages[messages.length - 1];
  const lastMsgTextLen = lastMsg?.text.length ?? 0;
  const lastMsgError = lastMsg?.error ?? '';
  const lastMsgStreaming = Boolean(lastMsg?.streaming);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow bottom when messages append, thread changes, or stream updates
  useEffect(() => {
    if (!open || !stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    /* v8 ignore next */
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    prevScrollTopRef.current = el.scrollTop;
  }, [open, activeThreadId, messages.length, lastMsgTextLen, lastMsgError, lastMsgStreaming]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    /* v8 ignore next */
    if (!el) return;
    const next = resolveScrollStickState({
      metrics: {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      },
      prevScrollTop: prevScrollTopRef.current,
      userDragging: userDraggingRef.current,
    });
    prevScrollTopRef.current = el.scrollTop;
    if (next !== null && next !== stickToBottomRef.current) {
      stickToBottomRef.current = next;
      setStickToBottom(next);
    }
  }, []);

  const handleTouchStart = useCallback(() => {
    userDraggingRef.current = true;
  }, []);

  const handleTouchEnd = useCallback(() => {
    userDraggingRef.current = false;
    const el = scrollContainerRef.current;
    /* v8 ignore next */
    if (!el) return;
    const next = resolveTouchEndStickState({
      metrics: {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      },
      currentStickRef: stickToBottomRef.current,
    });
    prevScrollTopRef.current = el.scrollTop;
    if (next !== stickToBottomRef.current) {
      stickToBottomRef.current = next;
      setStickToBottom(next);
    }
  }, []);

  const handleScrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    /* v8 ignore next */
    if (!el) return;
    stickToBottomRef.current = true;
    setStickToBottom(true);
    el.scrollTop = el.scrollHeight;
    prevScrollTopRef.current = el.scrollTop;
  }, []);

  const resetScrollStick = useCallback(() => {
    stickToBottomRef.current = true;
    prevScrollTopRef.current = 0;
    userDraggingRef.current = false;
    setStickToBottom(true);
  }, []);

  const handleSwitchEngine = useCallback(
    (nextEngine: QuickChatEngine) => {
      if (nextEngine === engineRef.current) return;
      const firstPreset = getModelPresetsForEngine(nextEngine)[0];
      /* v8 ignore next */
      const nextModel = firstPreset?.id ?? '';
      setEngineSynced(nextEngine);
      setModelSynced(nextModel);
      setCustomModelInput('');
      if (activeThreadIdRef.current && messagesRef.current.length > 0) {
        persistThreadSnapshot({
          threadId: activeThreadIdRef.current,
          list: messagesRef.current,
          threadEngine: nextEngine,
          threadModel: nextModel,
          touchUpdatedAt: false,
        });
      }
    },
    [persistThreadSnapshot, setEngineSynced, setModelSynced],
  );

  const handleSelectModel = useCallback(
    (modelId: string) => {
      setModelSynced(modelId);
      setCustomModelInput('');
      setModelPickerOpen(false);
      if (activeThreadIdRef.current && messagesRef.current.length > 0) {
        persistThreadSnapshot({
          threadId: activeThreadIdRef.current,
          list: messagesRef.current,
          threadEngine: engineRef.current,
          threadModel: modelId,
          touchUpdatedAt: false,
        });
      }
    },
    [persistThreadSnapshot, setModelSynced],
  );

  const handleNewChat = useCallback(() => {
    abortAndKeepPartial();
    setActiveThread(null);
    replaceMessages([]);
    setInput('');
    setStreaming(false);
    setHistoryOpen(false);
    setModelPickerOpen(false);
    setCustomModelInput('');
    resetScrollStick();
  }, [abortAndKeepPartial, replaceMessages, resetScrollStick, setActiveThread]);

  const handleSelectThread = useCallback(
    (thread: QuickChatThread) => {
      if (thread.id === activeThreadIdRef.current) {
        setHistoryOpen(false);
        return;
      }
      abortAndKeepPartial();
      /* v8 ignore next */
      const target = storeRef.current.threads.find((t) => t.id === thread.id) ?? thread;
      setActiveThread(target.id);
      replaceMessages([...target.messages]);
      setEngineSynced(target.engine);
      setModelSynced(target.model);
      setInput('');
      setStreaming(false);
      setHistoryOpen(false);
      setModelPickerOpen(false);
      setCustomModelInput('');
      resetScrollStick();
      persistStore({ ...storeRef.current, activeId: target.id });
    },
    [
      abortAndKeepPartial,
      persistStore,
      replaceMessages,
      resetScrollStick,
      setActiveThread,
      setEngineSynced,
      setModelSynced,
    ],
  );

  const handleDeleteThread = useCallback(
    (threadId: string) => {
      const deletingActive = threadId === activeThreadIdRef.current;
      if (deletingActive) {
        cancelActiveStream();
        setStreaming(false);
      }
      const deletedState = deleteQuickChatThread(storeRef.current, threadId);
      if (deletingActive) {
        persistStore(deletedState);
        const nextThread = deletedState.activeId
          ? /* v8 ignore next */ (deletedState.threads.find((t) => t.id === deletedState.activeId) ?? null)
          : null;
        if (nextThread) {
          setActiveThread(nextThread.id);
          replaceMessages([...nextThread.messages]);
          setEngineSynced(nextThread.engine);
          setModelSynced(nextThread.model);
        } else {
          setActiveThread(null);
          replaceMessages([]);
        }
        setInput('');
        resetScrollStick();
        return;
      }

      const activeStillExists =
        activeThreadIdRef.current !== null &&
        deletedState.threads.some((t) => t.id === activeThreadIdRef.current);
      persistStore({
        ...deletedState,
        activeId: activeStillExists ? activeThreadIdRef.current : deletedState.activeId,
      });
    },
    [
      cancelActiveStream,
      persistStore,
      replaceMessages,
      resetScrollStick,
      setActiveThread,
      setEngineSynced,
      setModelSynced,
    ],
  );

  const handleStop = useCallback(() => {
    abortAndKeepPartial();
  }, [abortAndKeepPartial]);

  const handleSend = useCallback(
    async (rawText?: string) => {
      const text = (rawText ?? input).trim();
      /* v8 ignore next */
      if (!text || streaming) return;

      const targetEngine = engineRef.current;
      const targetModel = modelRef.current;
      const targetThreadId = activeThreadIdRef.current ?? makeId('qc-t');
      if (activeThreadIdRef.current !== targetThreadId) {
        setActiveThread(targetThreadId);
      }

      const historyPayload = messagesRef.current
        .filter((m) => m.text.trim().length > 0 && !m.error)
        .map((m) => ({ role: m.role, text: m.text }));
      historyPayload.push({ role: 'user', text });

      const userMsg: LocalQuickMessage = { id: makeId('qc-u'), role: 'user', text };
      const assistantId = makeId('qc-a');
      const assistantMsg: LocalQuickMessage = {
        id: assistantId,
        role: 'assistant',
        text: '',
        streaming: true,
      };

      const nextMessages = replaceMessages((prev) => [...prev, userMsg, assistantMsg]);
      if (rawText === undefined) {
        setInput('');
      }
      setHistoryOpen(false);
      setStreaming(true);
      stickToBottomRef.current = true;
      setStickToBottom(true);

      // Persist immediately when the user sends a message.
      persistThreadSnapshot({
        threadId: targetThreadId,
        list: nextMessages,
        threadEngine: targetEngine,
        threadModel: targetModel,
      });

      cancelActiveStream();
      const reqId = requestIdRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      let finalized = false;

      const finalizeAssistant = (error?: string) => {
        if (finalized || reqId !== requestIdRef.current) return;
        finalized = true;
        abortRef.current = null;
        setStreaming(false);
        const completed = replaceMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, streaming: false, ...(error ? { error } : {}) } : m,
          ),
        );
        persistThreadSnapshot({
          threadId: targetThreadId,
          list: completed,
          threadEngine: targetEngine,
          threadModel: targetModel,
        });
      };

      try {
        await api.streamQuickChat(
          {
            engine: targetEngine,
            model: targetModel.trim() || undefined,
            messages: historyPayload,
          },
          {
            onDelta: (delta) => {
              if (reqId !== requestIdRef.current || !delta) return;
              replaceMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + delta } : m)),
              );
            },
            onDone: () => finalizeAssistant(),
            onError: (message) => finalizeAssistant(message || '生成失败，请稍后重试'),
          },
          controller.signal,
        );
        if (reqId === requestIdRef.current && !controller.signal.aborted) {
          finalizeAssistant();
        }
      } catch (err) {
        if (controller.signal.aborted || reqId !== requestIdRef.current) return;
        const message = err instanceof Error ? err.message : '请求失败，请稍后重试';
        finalizeAssistant(message);
      }
    },
    [
      api,
      cancelActiveStream,
      input,
      makeId,
      persistThreadSnapshot,
      replaceMessages,
      setActiveThread,
      streaming,
    ],
  );

  const modelLabel = useMemo(() => formatModelLabel(engine, model), [engine, model]);

  const currentModelSelection = useMemo(
    () => (model.trim() ? { id: model.trim(), label: modelLabel } : undefined),
    [model, modelLabel],
  );

  if (!open) return null;

  const threadCount = store.threads.length;

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-[var(--theme)]"
      role="dialog"
      aria-modal="true"
      aria-label="随口聊聊"
    >
      {/* Header */}
      <header className="pd-bar shrink-0 border-b px-3 py-2 md:px-6">
        <div className="mx-auto w-full max-w-3xl space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={handleClose}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                aria-label="关闭随口聊聊"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <div className="flex min-w-0 items-center gap-1.5">
                <h2 className="font-head truncate text-[16px] font-bold text-[var(--primary)]">随口聊聊</h2>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--code-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--secondary)]">
                  本地保存
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setHistoryOpen((prev) => !prev)}
                aria-expanded={historyOpen}
                aria-label="聊天历史"
                className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition ${
                  historyOpen
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--entry)] text-[var(--secondary)] active:border-[var(--accent)] active:text-[var(--accent)]'
                }`}
              >
                <History className="h-3.5 w-3.5 shrink-0" />
                <span>历史</span>
                {threadCount > 0 && (
                  <span
                    className={`rounded-full px-1 py-0 font-mono text-[10px] leading-4 ${
                      historyOpen
                        ? 'bg-[var(--accent)] text-[var(--entry)]'
                        : 'bg-[var(--code-bg)] text-[var(--secondary)]'
                    }`}
                  >
                    {threadCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={handleNewChat}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--entry)] px-2.5 text-xs font-medium text-[var(--secondary)] transition active:border-[var(--accent)] active:text-[var(--accent)]"
                aria-label="新聊"
              >
                <SquarePen className="h-3.5 w-3.5 shrink-0" />
                <span>新聊</span>
              </button>
            </div>
          </div>

          {/* Inline engine switcher + compact model picker button */}
          <div className="flex items-center justify-between gap-2">
            <div
              className="inline-flex h-7 shrink-0 items-center rounded-full border border-[var(--border)] bg-[var(--entry)] p-0.5 text-[11px]"
              role="group"
              aria-label="切换引擎"
            >
              {QUICK_CHAT_ENGINES.map((item) => {
                const active = item === engine;
                return (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSwitchEngine(item)}
                    className={`h-6 whitespace-nowrap rounded-full px-2.5 font-mono font-medium transition ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'text-[var(--secondary)] active:text-[var(--primary)]'
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setModelPickerOpen(true)}
              className="inline-flex h-7 min-w-0 max-w-[58%] items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--entry)] px-2.5 text-[11px] font-medium text-[var(--content)] transition active:border-[var(--accent)] active:text-[var(--accent)]"
              aria-label="切换模型"
            >
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
              <span className="truncate">{modelLabel}</span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
            </button>
          </div>
        </div>
      </header>

      {/* Timeline + in-modal history drawer */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          className="pd-chat-scroll scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6"
        >
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col">
            {messages.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-2 py-8 text-center">
                <div
                  className="mb-3 flex h-12 w-12 items-center justify-center rounded-full"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  <MessageCircle className="h-6 w-6" />
                </div>
                <h3 className="font-head text-[17px] font-bold text-[var(--primary)]">只想随便聊聊？</h3>
                <p className="mt-1 max-w-xs text-xs leading-relaxed text-[var(--secondary)]">
                  不创建项目、不修改文件，聊天记录自动保存在本地。
                </p>
                <div className="mt-5 flex max-w-sm flex-wrap justify-center gap-2">
                  {STARTER_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => void handleSend(chip)}
                      className="rounded-full border border-[var(--border)] bg-[var(--entry)] px-3.5 py-2 text-xs text-[var(--content)] transition active:border-[var(--accent)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3 pb-2">
                {messages.map((msg) =>
                  msg.role === 'user' ? (
                    <div key={msg.id} className="flex justify-end">
                      <div className="pd-user-bubble max-w-[86%] whitespace-pre-wrap break-words px-3.5 py-2 text-[14.5px] leading-relaxed">
                        {msg.text}
                      </div>
                    </div>
                  ) : (
                    <div key={msg.id} className="flex justify-start">
                      <div className="pd-assistant-bubble min-w-0 max-w-[94%] px-3.5 py-2.5 text-[14.5px] leading-relaxed">
                        {msg.text ? <MarkdownView text={msg.text} /> : null}
                        {msg.streaming && (
                          <div
                            className={msg.text ? 'mt-2 flex items-center' : 'flex min-h-[20px] items-center'}
                          >
                            <span
                              role="status"
                              aria-label="正在生成"
                              className="inline-block h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]"
                            />
                          </div>
                        )}
                        {msg.error && (
                          <div
                            className={`${msg.text ? 'mt-2' : ''} flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-xs`}
                            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                          >
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span className="break-words">{msg.error}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ),
                )}
              </div>
            )}
          </div>
        </div>

        <ScrollToBottomPill
          visible={!historyOpen && !stickToBottom && messages.length > 0}
          onClick={handleScrollToBottom}
        />

        {historyOpen && (
          <div
            className="absolute inset-0 z-20 flex flex-col bg-[var(--theme)]"
            role="region"
            aria-label="历史对话"
          >
            <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
              <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-4 py-2.5 md:px-6">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-[13.5px] font-semibold text-[var(--primary)]">历史对话</h3>
                  <span className="rounded-full bg-[var(--code-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--secondary)]">
                    {threadCount}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setHistoryOpen(false)}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
                  aria-label="关闭历史对话"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-3 md:px-6">
                {threadCount === 0 ? (
                  <div className="flex h-full min-h-[180px] flex-col items-center justify-center text-center">
                    <History className="mb-2 h-6 w-6 text-[var(--secondary)] opacity-60" />
                    <p className="text-xs font-medium text-[var(--content)]">暂无历史对话</p>
                    <p className="mt-1 text-[11px] text-[var(--secondary)]">发一条消息后会自动保存在本地。</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {store.threads.map((thread) => {
                      const isCurrent = thread.id === activeThreadId;
                      const threadModel = formatModelLabel(thread.engine, thread.model);
                      const timeLabel = formatThreadTime(thread.updatedAt);
                      return (
                        <div
                          key={thread.id}
                          className="flex items-center gap-2 rounded-2xl border p-1 transition"
                          style={{
                            borderColor: isCurrent ? 'var(--accent)' : 'var(--border)',
                            backgroundColor: isCurrent ? 'var(--accent-soft)' : 'var(--entry)',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectThread(thread)}
                            className="min-w-0 flex-1 px-2.5 py-2 text-left active:opacity-75"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[13.5px] font-semibold text-[var(--primary)]">
                                {thread.title}
                              </span>
                              {isCurrent && (
                                <span
                                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--accent)',
                                    color: 'var(--entry)',
                                  }}
                                >
                                  当前
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--secondary)]">
                              <span className="inline-flex max-w-[190px] items-center gap-1 rounded-full bg-[var(--code-bg)] px-2 py-0.5 font-mono text-[10px]">
                                <span className="shrink-0">{thread.engine}</span>
                                <span className="opacity-50">·</span>
                                <span className="truncate">{threadModel}</span>
                              </span>
                              <span className="shrink-0">{thread.messages.length} 条</span>
                              {timeLabel && <span className="shrink-0">{timeLabel}</span>}
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteThread(thread.id)}
                            className="mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] transition active:bg-[var(--danger-soft)] active:text-[var(--danger)]"
                            aria-label={`删除对话：${thread.title}`}
                            title="删除对话"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer Composer */}
      <footer className="pd-bar shrink-0 border-t px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <div className="flex items-end gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--entry)] p-1.5 md:shadow-sm">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              enterKeyHint="send"
              placeholder="随便聊点什么…"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key !== 'Enter' || e.shiftKey) return;
                e.preventDefault();
                if (!streaming && input.trim()) {
                  void handleSend();
                }
              }}
              className="max-h-[130px] min-h-[36px] min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-sm leading-5 text-[var(--primary)] placeholder:text-[var(--secondary)] focus:outline-none"
            />

            {streaming ? (
              <button
                type="button"
                onClick={handleStop}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--entry)] active:opacity-85"
                style={{ backgroundColor: 'var(--danger)' }}
                title="停止生成"
                aria-label="停止生成"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={!input.trim()}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--entry)] active:opacity-85 disabled:bg-[var(--code-bg)] disabled:text-[var(--secondary)]"
                title="发送"
                aria-label="发送"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </footer>

      <ModelPickerModal
        open={modelPickerOpen}
        engine={engine}
        currentModel={currentModelSelection}
        switchingModelId={null}
        customModelInput={customModelInput}
        onChangeCustomModelInput={setCustomModelInput}
        onSelectModel={handleSelectModel}
        onClose={() => {
          setModelPickerOpen(false);
          setCustomModelInput('');
        }}
      />
    </div>
  );
}
