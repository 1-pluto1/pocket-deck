import type {
  AgentEngine,
  AgentMode,
  AttachmentRef,
  ChatEvent,
  ChatSession,
  ChatWsServerMsg,
  HerdrAgentInfo,
  HerdrAgentKind,
  HerdrStatus,
  HerdrTranscriptWsServerMsg,
  NativeSessionEntry,
  ServerInfo,
} from '@pocket-deck/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { detectAgentChoicePrompt, hasPendingQuestionTool } from '../lib/agent-choice';
import {
  type ConversationGroupId,
  computeViewedTimestamp,
  countHerdrAgentGroups,
  groupHerdrAgents,
  groupHerdrAgentsByProject,
  groupManagedSessions,
  isGroupCollapsedByDefault,
} from '../lib/agent-groups';
import { useAndroidBack } from '../lib/android-bridge';
import type { PocketDeckApi } from '../lib/api';
import {
  appendEventsToTimeline,
  buildChatTimelineState,
  type ChatTimelineState,
  reduceChatEvents,
} from '../lib/chat-reducer';
import {
  isTimelineOverflowing,
  resolveScrollStickState,
  resolveTouchEndStickState,
} from '../lib/chat-scroll';
import { resolvePermissionEngine } from '../lib/cli-permissions';
import { DEMO_BASE_URL, isDemoMode } from '../lib/demo-env';
import {
  type AgentGroupByMode,
  buildConversationDraftKey,
  loadAgentGroupBy,
  loadCollapsedGroups,
  loadDraftMap,
  loadViewedAtMap,
  markConversationViewed,
  saveAgentGroupBy,
  saveCollapsedGroups,
  saveConversationDraft,
} from '../lib/drafts';
import {
  type ClearedHerdrGuard,
  isClearContextCommand,
  resolveHerdrTranscriptLoadPlan,
} from '../lib/herdr-clear';
import {
  getMaxUserSeq,
  loadQueuedHerdrMsgs,
  reconcileQueuedMessages,
  saveQueuedHerdrMsgs,
} from '../lib/herdr-queue';
import { notifyAgentEvent, triggerHaptic } from '../lib/notifications';
import { formatStructuredNotification } from '../lib/notify-rules';
import { isInteractiveSlashPrompt, type SlashCommandDef } from '../lib/slash-commands';
import {
  buildWorkspaceSuggestions,
  loadRecentWorkspaces,
  pruneStaleRecentWorkspaces,
  recordRecentWorkspace,
} from '../lib/workspace-picker';
import {
  ImportNativeSessionsModal,
  type NativeSessionFilter,
  NewSessionModal,
  SpawnHerdrModal,
} from './chat/ChatModals';
import type { ChatToolsInitialView } from './chat/ChatToolsSheet';
import { ConversationListView } from './chat/ConversationListView';
import { HerdrChatView } from './chat/HerdrChatView';
import { ManagedChatView } from './chat/ManagedChatView';
import { QuickChatModal } from './chat/QuickChatModal';
import {
  detectModelFromTranscriptOrScreen,
  formatModelLabel,
  formatShortClock,
  type LocalConversationNotice,
  loadSelectedModels,
  type QueuedHerdrMessage,
  type StoredModelSelection,
  saveSelectedModels,
} from './chat/types';
import { DirectoryPickerSheet } from './DirectoryPicker';
import type { TerminalAttachTarget } from './TerminalTab';

const EMPTY_QUEUED_HERDR_MESSAGES: QueuedHerdrMessage[] = [];

const DEMO_WS_HOST = (() => {
  try {
    return new URL(DEMO_BASE_URL).host;
  } catch {
    return '';
  }
})();

interface ChatTabProps {
  api: PocketDeckApi;
  serverInfo: ServerInfo | null;
  herdrStatus: HerdrStatus | null;
  activeCwd: string;
  visible?: boolean;
  pendingAgentTarget?: string | null;
  onConsumePendingAgent?: () => void;
  pendingPromptDraft?: string | null;
  onConsumePendingPromptDraft?: () => void;
  onOpenWorkspace?: (cwd: string) => void;
  onOpenFileRef?: (filePath: string, preferredCwd?: string) => void;
  onOpenServers?: () => void;
  onToast?: (text: string, tone?: 'ok' | 'warn' | 'info') => void;
  onRefreshHerdr: (fresh?: boolean) => Promise<HerdrStatus | null>;
  onOpenTerminal: (target: TerminalAttachTarget) => void;
  onDetailModeChange?: (inDetail: boolean) => void;
  onActivePaneChange?: (paneId: string | null) => void;
}

export function ChatTab({
  api,
  serverInfo,
  herdrStatus,
  activeCwd,
  visible = true,
  pendingAgentTarget,
  onConsumePendingAgent,
  pendingPromptDraft,
  onConsumePendingPromptDraft,
  onOpenWorkspace,
  onOpenFileRef,
  onOpenServers,
  onToast,
  onRefreshHerdr,
  onOpenTerminal,
  onDetailModeChange,
  onActivePaneChange,
}: ChatTabProps) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Active view: either managed session, live Herdr agent, or list
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeHerdrTarget, setActiveHerdrTarget] = useState<string | null>(null);
  const activeHerdrTargetRef = useRef<string | null>(activeHerdrTarget);
  activeHerdrTargetRef.current = activeHerdrTarget;

  // Managed session chat state
  const [activeSession, setActiveSession] = useState<ChatSession | null>(null);
  const [timeline, setTimeline] = useState<ChatTimelineState>(() => buildChatTimelineState([]));
  const [wsState, setWsState] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const lastSeqRef = useRef(0);

  // Live Herdr chat state
  const [herdrEvents, setHerdrEvents] = useState<ChatEvent[]>([]);
  const herdrEventsRef = useRef<ChatEvent[]>(herdrEvents);
  herdrEventsRef.current = herdrEvents;
  const [herdrScreenText, setHerdrScreenText] = useState<string>('');
  const [herdrLoading, setHerdrLoading] = useState(false);
  const [herdrWatchLive, setHerdrWatchLive] = useState(false);
  const [managedOpen, setManagedOpen] = useState(false);
  const [dismissedChoiceSig, setDismissedChoiceSig] = useState<string | null>(null);
  const [choiceSubmitting, setChoiceSubmitting] = useState(false);
  const [interactiveMenuActive, setInteractiveMenuActive] = useState(false);
  const [interactiveMenuTitle, setInteractiveMenuTitle] = useState<string | undefined>(undefined);
  const interactiveMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false);
  const [editSessionMode, setEditSessionMode] = useState<AgentMode>('accept-edits');
  const [editSessionModel, setEditSessionModel] = useState('');
  const [savingSessionSettings, setSavingSessionSettings] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [toolsSheetOpen, setToolsSheetOpen] = useState(false);
  const [toolsSheetView, setToolsSheetView] = useState<ChatToolsInitialView>('main');
  const [customModelInput, setCustomModelInput] = useState('');
  const [switchingModelId, setSwitchingModelId] = useState<string | null>(null);
  const [selectedModels, setSelectedModels] = useState<Record<string, StoredModelSelection>>(() =>
    loadSelectedModels(),
  );
  const [localNoticesByKey, setLocalNoticesByKey] = useState<Record<string, LocalConversationNotice[]>>({});
  const [queuedHerdrMsgsByPane, setQueuedHerdrMsgsByPane] = useState<Record<string, QueuedHerdrMessage[]>>(
    () => (isDemoMode() ? {} : loadQueuedHerdrMsgs<QueuedHerdrMessage>()),
  );
  const queuedHerdrMsgsByPaneRef = useRef<Record<string, QueuedHerdrMessage[]>>(queuedHerdrMsgsByPane);
  const prevApiForQueueResetRef = useRef(api);
  const commitQueuedHerdrMsgs = useCallback(
    (updater: (prev: Record<string, QueuedHerdrMessage[]>) => Record<string, QueuedHerdrMessage[]>) => {
      const prev = queuedHerdrMsgsByPaneRef.current;
      const next = updater(prev);
      if (next === prev) return;
      queuedHerdrMsgsByPaneRef.current = next;
      setQueuedHerdrMsgsByPane(next);
      if (!isDemoMode()) {
        saveQueuedHerdrMsgs(next);
      }
    },
    [],
  );
  const herdrSendChainRef = useRef<Map<string, Promise<void>>>(new Map());
  const noticeTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const compactingPanesRef = useRef<
    Map<string, { convKey: string; noticeId: string; sawWorking: boolean; startedAt: number }>
  >(new Map());

  const dismissLocalNotice = useCallback((convKey: string, noticeId: string) => {
    const timer = noticeTimersRef.current.get(noticeId);
    if (timer) {
      clearTimeout(timer);
      noticeTimersRef.current.delete(noticeId);
    }
    setLocalNoticesByKey((prev) => {
      const list = prev[convKey];
      /* v8 ignore next -- defensive guard when notice key disappears before update */
      if (!list) return prev;
      const filtered = list.filter((n) => n.id !== noticeId);
      /* v8 ignore next -- defensive guard when notice id is already dismissed */
      if (filtered.length === list.length) return prev;
      const next = { ...prev };
      if (filtered.length === 0) {
        delete next[convKey];
      } else {
        next[convKey] = filtered;
      }
      return next;
    });
  }, []);

  const clearLocalNoticesForKey = useCallback((convKey: string) => {
    setLocalNoticesByKey((prev) => {
      const list = prev[convKey];
      if (!list || list.length === 0) return prev;
      for (const n of list) {
        const timer = noticeTimersRef.current.get(n.id);
        if (timer) {
          clearTimeout(timer);
          noticeTimersRef.current.delete(n.id);
        }
      }
      const next = { ...prev };
      delete next[convKey];
      return next;
    });
  }, []);

  const pushLocalNotice = useCallback(
    (
      convKey: string,
      kind: LocalConversationNotice['kind'],
      text: string,
      opts?: { pending?: boolean; autoDismissMs?: number },
    ): string => {
      const notice: LocalConversationNotice = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind,
        text,
        timeLabel: formatShortClock(),
        ...(opts?.pending ? { pending: true } : {}),
      };
      setLocalNoticesByKey((prev) => {
        const existing = prev[convKey] ?? [];
        for (const old of existing) {
          if (old.kind === kind) {
            const oldTimer = noticeTimersRef.current.get(old.id);
            if (oldTimer) {
              clearTimeout(oldTimer);
              noticeTimersRef.current.delete(old.id);
            }
          }
        }
        const kept = existing.filter((item) => item.kind !== kind);
        return {
          ...prev,
          [convKey]: [...kept.slice(-4), notice],
        };
      });
      const autoMs = opts?.autoDismissMs ?? (kind === 'model' ? 8000 : 0);
      if (autoMs > 0) {
        const timer = setTimeout(() => {
          noticeTimersRef.current.delete(notice.id);
          dismissLocalNotice(convKey, notice.id);
        }, autoMs);
        noticeTimersRef.current.set(notice.id, timer);
      }
      return notice.id;
    },
    [dismissLocalNotice],
  );

  useEffect(() => {
    const timers = noticeTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const recordSelectedModel = useCallback((convKey: string, id: string, label: string) => {
    setSelectedModels((prev) => {
      const next = { ...prev, [convKey]: { id, label } };
      saveSelectedModels(next);
      return next;
    });
  }, []);
  const herdrLastSeqRef = useRef(0);
  const herdrLoadedKeyRef = useRef('');
  const herdrLoadReqSeqRef = useRef(0);
  const herdrNonQuietSeqRef = useRef(0);
  const herdrEpochRef = useRef(0);
  const herdrInFlightKeyRef = useRef<string | null>(null);
  const herdrEventsCacheRef = useRef<Map<string, ChatEvent[]>>(new Map());
  const herdrHistoryMetaCacheRef = useRef<Map<string, { truncated: boolean; earliestSeq: number }>>(
    new Map(),
  );
  const [herdrHistoryMeta, setHerdrHistoryMeta] = useState<{
    key: string;
    truncated: boolean;
    earliestSeq: number;
    loadingMore: boolean;
  }>({ key: '', truncated: false, earliestSeq: 0, loadingMore: false });
  const herdrHistoryLoadingKeyRef = useRef<string | null>(null);
  const skipNextAutoScrollRef = useRef(false);
  const resetHerdrHistoryMeta = useCallback(() => {
    herdrHistoryLoadingKeyRef.current = null;
    setHerdrHistoryMeta({ key: '', truncated: false, earliestSeq: 0, loadingMore: false });
  }, []);
  const shouldFetchHerdrScreenRef = useRef(false);
  const clearedHerdrGuardRef = useRef<Map<string, ClearedHerdrGuard>>(new Map());
  const delayedRefreshTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const clearDelayedRefreshTimers = useCallback(() => {
    for (const timer of delayedRefreshTimersRef.current) {
      clearTimeout(timer);
    }
    delayedRefreshTimersRef.current.clear();
  }, []);

  const scheduleDelayedRefresh = useCallback((fn: () => void, delayMs: number) => {
    const timer = setTimeout(() => {
      delayedRefreshTimersRef.current.delete(timer);
      fn();
    }, delayMs);
    delayedRefreshTimersRef.current.add(timer);
  }, []);

  useEffect(() => clearDelayedRefreshTimers, [clearDelayedRefreshTimers]);

  const clearInteractiveMenuWindow = useCallback(() => {
    if (interactiveMenuTimerRef.current) {
      clearTimeout(interactiveMenuTimerRef.current);
      interactiveMenuTimerRef.current = null;
    }
    setInteractiveMenuActive(false);
    setInteractiveMenuTitle(undefined);
  }, []);

  const armInteractiveMenuWindow = useCallback((durationMs = 45000, title?: string) => {
    if (interactiveMenuTimerRef.current) {
      clearTimeout(interactiveMenuTimerRef.current);
    }
    setInteractiveMenuActive(true);
    if (title !== undefined) {
      setInteractiveMenuTitle(title);
    }
    interactiveMenuTimerRef.current = setTimeout(() => {
      interactiveMenuTimerRef.current = null;
      setInteractiveMenuActive(false);
      setInteractiveMenuTitle(undefined);
    }, durationMs);
  }, []);

  useEffect(() => clearInteractiveMenuWindow, [clearInteractiveMenuWindow]);

  // Spawn new Herdr native agent modal state
  const [spawnHerdrOpen, setSpawnHerdrOpen] = useState(false);
  const [spawnKind, setSpawnKind] = useState<HerdrAgentKind>('agy');
  const [spawnCwd, setSpawnCwd] = useState('');
  const [spawnLabel, setSpawnLabel] = useState('');
  const [spawningHerdr, setSpawningHerdr] = useState(false);
  const [spawnError, setSpawnError] = useState<string | null>(null);
  const [dirPickerTarget, setDirPickerTarget] = useState<'spawn' | 'session' | null>(null);
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>(() => loadRecentWorkspaces());

  useEffect(() => {
    if (!serverInfo) return;
    setRecentWorkspaces(
      pruneStaleRecentWorkspaces({
        defaultCwd: serverInfo.defaultCwd,
        allowedRoot: serverInfo.allowedRoot,
        workspaces: serverInfo.workspaces,
        agentCwds: (herdrStatus?.agents ?? []).map((a) => a.cwd),
      }),
    );
  }, [serverInfo, herdrStatus?.agents]);

  // Managed sessions search filter, triage grouping & unread
  const [sessionQuery, setSessionQuery] = useState('');
  const [agentQuery, setAgentQuery] = useState('');
  const [agentSearchOpen, setAgentSearchOpen] = useState(false);
  const [agentGroupBy, setAgentGroupBy] = useState<AgentGroupByMode>(() => loadAgentGroupBy());
  const [agentGroupFilter, setAgentGroupFilter] = useState<ConversationGroupId | 'all'>('all');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() =>
    loadCollapsedGroups(),
  );
  const [viewedAtMap, setViewedAtMap] = useState<Record<string, number>>(() => loadViewedAtMap());
  const [draftMap, setDraftMap] = useState<Record<string, string>>(() => loadDraftMap());
  const draftMapRef = useRef(draftMap);
  draftMapRef.current = draftMap;
  const [activeCwdDirtyCount, setActiveCwdDirtyCount] = useState<number | null>(null);

  const toggleGroupCollapsed = useCallback((groupKey: string) => {
    setCollapsedGroups((prev) => {
      const current = prev[groupKey] ?? isGroupCollapsedByDefault(groupKey);
      const next = { ...prev, [groupKey]: !current };
      saveCollapsedGroups(next);
      return next;
    });
  }, []);

  const changeAgentGroupBy = useCallback((mode: AgentGroupByMode) => {
    setAgentGroupBy(mode);
    saveAgentGroupBy(mode);
  }, []);

  // Composer shared state (backed by per-conversation drafts)
  const [promptText, setPromptTextState] = useState('');
  const activeDraftKey = activeSessionId
    ? buildConversationDraftKey('session', activeSessionId)
    : activeHerdrTarget
      ? buildConversationDraftKey('herdr', activeHerdrTarget)
      : null;
  const activeDraftKeyRef = useRef<string | null>(activeDraftKey);
  activeDraftKeyRef.current = activeDraftKey;

  const setPromptText = useCallback((next: string | ((prev: string) => string)) => {
    setPromptTextState((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      const key = activeDraftKeyRef.current;
      if (key) {
        setDraftMap((cur) => saveConversationDraft(cur, key, resolved));
      }
      return resolved;
    });
  }, []);
  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [attachmentPreviews, setAttachmentPreviews] = useState<Record<string, string>>({});
  const attachmentPreviewsRef = useRef<Record<string, string>>({});

  const clearAttachmentsWithUrls = useCallback(() => {
    for (const url of Object.values(attachmentPreviewsRef.current)) {
      URL.revokeObjectURL(url);
    }
    attachmentPreviewsRef.current = {};
    setAttachmentPreviews({});
    setAttachments([]);
  }, []);

  const removeAttachmentAt = useCallback((idx: number) => {
    const target = attachmentsRef.current[idx];
    if (target && attachmentPreviewsRef.current[target.path]) {
      URL.revokeObjectURL(attachmentPreviewsRef.current[target.path]!);
      const nextPreviews = { ...attachmentPreviewsRef.current };
      delete nextPreviews[target.path];
      attachmentPreviewsRef.current = nextPreviews;
      setAttachmentPreviews(nextPreviews);
    }
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  useEffect(() => {
    return () => {
      for (const url of Object.values(attachmentPreviewsRef.current)) {
        URL.revokeObjectURL(url);
      }
      attachmentPreviewsRef.current = {};
    };
  }, []);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  // Scroll tracking
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  const stickToBottomRef = useRef(true);
  const setStick = useCallback((next: boolean) => {
    stickToBottomRef.current = next;
    setStickToBottom(next);
  }, []);
  const prevScrollSigRef = useRef('');
  const lastScrollTopRef = useRef(0);
  const userDraggingScrollRef = useRef(false);
  const touchStartYRef = useRef<number | null>(null);

  // New session modal
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [newEngine, setNewEngine] = useState<AgentEngine>('agy');
  const [newCwd, setNewCwd] = useState('');
  const [newMode, setNewMode] = useState<AgentMode>('accept-edits');
  const [newModel, setNewModel] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [creatingSession, setCreatingSession] = useState(false);

  // Import native sessions drawer
  const [importOpen, setImportOpen] = useState(false);
  const [quickChatOpen, setQuickChatOpen] = useState(false);
  const [nativeSessions, setNativeSessions] = useState<NativeSessionEntry[]>([]);
  const [nativeLoading, setNativeLoading] = useState(false);
  const [nativeFilter, setNativeFilter] = useState<NativeSessionFilter>('all');
  const [nativeQuery, setNativeQuery] = useState('');
  const [importingId, setImportingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const list = await api.listSessions();
      setSessions(list);
    } catch {
      // ignore
    } finally {
      setSessionsLoading(false);
    }
  }, [api]);

  const engineInitializedRef = useRef(false);

  useEffect(() => {
    activeHerdrTargetRef.current = null;
    herdrEpochRef.current += 1;
    herdrLoadReqSeqRef.current += 1;
    herdrNonQuietSeqRef.current += 1;
    herdrInFlightKeyRef.current = null;
    herdrEventsCacheRef.current.clear();
    herdrHistoryMetaCacheRef.current.clear();
    skipNextAutoScrollRef.current = false;
    resetHerdrHistoryMeta();
    engineInitializedRef.current = false;
    clearDelayedRefreshTimers();
    clearInteractiveMenuWindow();
    clearAttachmentsWithUrls();
    setActiveSessionId(null);
    setActiveHerdrTarget(null);
    setHerdrEvents([]);
    setHerdrScreenText('');
    setHerdrLoading(false);
    setDismissedChoiceSig(null);
    setNewModalOpen(false);
    setSpawnHerdrOpen(false);
    setImportOpen(false);
    setQuickChatOpen(false);
    setSessionSettingsOpen(false);
    setModelPickerOpen(false);
    setToolsSheetOpen(false);
    setNewCwd('');
    setSpawnCwd('');
    setPromptTextState('');
    setComposerError(null);
    setAgentSearchOpen(false);
    setAgentQuery('');
    setAgentGroupFilter('all');
    setDirPickerTarget(null);
    setActiveCwdDirtyCount(null);
    herdrLastSeqRef.current = 0;
    herdrLoadedKeyRef.current = '';
    clearedHerdrGuardRef.current.clear();
    compactingPanesRef.current.clear();
    herdrSendChainRef.current.clear();
    setLocalNoticesByKey({});
    if (prevApiForQueueResetRef.current !== api) {
      prevApiForQueueResetRef.current = api;
      /* v8 ignore next -- defensive non-empty reset guard on server switch */
      commitQueuedHerdrMsgs((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
    void loadSessions();
  }, [
    api,
    loadSessions,
    clearDelayedRefreshTimers,
    clearInteractiveMenuWindow,
    clearAttachmentsWithUrls,
    commitQueuedHerdrMsgs,
    resetHerdrHistoryMeta,
  ]);

  // Default new session engine once per server when serverInfo loads
  useEffect(() => {
    if (!serverInfo?.engines || engineInitializedRef.current) return;
    const firstAvail =
      serverInfo.engines.find((e) => e.available && e.id !== 'shell') ??
      serverInfo.engines.find((e) => e.available);
    if (firstAvail) {
      setNewEngine(firstAvail.id);
      engineInitializedRef.current = true;
    }
  }, [serverInfo?.engines]);

  // Default new/spawn cwd when serverInfo or activeCwd changes (without overriding manual clearing)
  const defaultModalCwd = activeCwd || serverInfo?.defaultCwd || '';
  useEffect(() => {
    if (!defaultModalCwd) return;
    setNewCwd((prev) => prev || defaultModalCwd);
    setSpawnCwd((prev) => prev || defaultModalCwd);
  }, [defaultModalCwd]);

  // Managed session WebSocket stream + reconnect with afterSeq
  useEffect(() => {
    if (!activeSessionId) return;

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;
    lastSeqRef.current = 0;

    setTimeline(buildChatTimelineState([]));
    /* v8 ignore next -- defensive fallback when managed session is not yet in cache */
    setActiveSession(sessionsRef.current.find((s) => s.id === activeSessionId) ?? null);
    setWsState('connecting');

    const connect = () => {
      /* v8 ignore next -- WS reconnect cancellation race guard */
      if (cancelled) return;
      const url = api.buildWsUrl('/ws/chat', {
        sessionId: activeSessionId,
        afterSeq: lastSeqRef.current,
      });
      ws = new WebSocket(url);

      ws.onopen = () => {
        /* v8 ignore next -- WS open after unmount race guard */
        if (cancelled) return;
        attempt = 0;
        setWsState('connected');
        pingTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onmessage = (ev) => {
        /* v8 ignore next -- WS message after unmount race guard */
        if (cancelled) return;
        try {
          const msg = JSON.parse(String(ev.data)) as ChatWsServerMsg;
          if (msg.type === 'snapshot') {
            setActiveSession(msg.session);
            setTimeline((prev) => {
              const next =
                lastSeqRef.current === 0
                  ? buildChatTimelineState(msg.events)
                  : appendEventsToTimeline(prev, msg.events);
              lastSeqRef.current = next.lastSeq;
              return next;
            });
          } else if (msg.type === 'event') {
            setActiveSession(msg.session);
            setSessions((prev) => prev.map((s) => (s.id === msg.session.id ? msg.session : s)));
            setTimeline((prev) => {
              const next = appendEventsToTimeline(prev, [msg.event]);
              lastSeqRef.current = next.lastSeq;
              return next;
            });
            if (msg.event.payload.type === 'turn_end') {
              const kind = msg.event.payload.status === 'error' ? 'error' : 'done';
              const formatted = formatStructuredNotification({
                source: msg.session.engine,
                targetLabel: msg.session.title,
                reason: kind === 'error' ? '执行出错' : '任务完成',
                summary: msg.event.payload.error || msg.session.lastPreview,
                fallbackSummary: kind === 'error' ? '执行遇到异常，点击查看日志' : '点击查看结果',
              });
              void notifyAgentEvent({
                ...formatted,
                kind,
                forceWhenVisible: !visibleRef.current || kind === 'error',
              });
            }
          } else if (msg.type === 'session_update') {
            setActiveSession(msg.session);
            setSessions((prev) => prev.map((s) => (s.id === msg.session.id ? msg.session : s)));
          } else if (msg.type === 'error') {
            setComposerError(msg.message);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (cancelled) return;
        setWsState('reconnecting');
        const delay = Math.min(4000, 800 * 1.6 ** attempt);
        attempt += 1;
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [api, activeSessionId]);

  // Auto-clear background `/compact` notice once the agent finishes compacting (or after short idle fallback)
  useEffect(() => {
    const tracking = compactingPanesRef.current;
    if (tracking.size === 0) return;
    /* v8 ignore next -- defensive fallback when herdrStatus is cleared while compacting */
    const agents = herdrStatus?.agents ?? [];
    const now = Date.now();
    for (const [paneId, entry] of Array.from(tracking.entries())) {
      const agent = agents.find((a) => a.paneId === paneId);
      if (!agent) {
        tracking.delete(paneId);
        dismissLocalNotice(entry.convKey, entry.noticeId);
        continue;
      }
      if (agent.agentStatus === 'working') {
        entry.sawWorking = true;
      } else if (entry.sawWorking) {
        tracking.delete(paneId);
        dismissLocalNotice(entry.convKey, entry.noticeId);
        onToast?.('上下文压缩已完成', 'ok');
      } else if (now - entry.startedAt >= 6000) {
        tracking.delete(paneId);
        dismissLocalNotice(entry.convKey, entry.noticeId);
      }
    }
  }, [herdrStatus?.agents, dismissLocalNotice, onToast]);

  const activeHerdrAgent: HerdrAgentInfo | undefined = useMemo(
    () => herdrStatus?.agents.find((a) => a.paneId === activeHerdrTarget),
    [herdrStatus?.agents, activeHerdrTarget],
  );
  const activeHerdrAgentRef = useRef<HerdrAgentInfo | undefined>(activeHerdrAgent);
  activeHerdrAgentRef.current = activeHerdrAgent;
  const activeHerdrPaneId = activeHerdrAgent?.paneId;
  const activeHerdrAgentKind = activeHerdrAgent?.agent;
  const activeHerdrSessionId = activeHerdrAgent?.nativeSessionId;
  const activeHerdrStatus = activeHerdrAgent?.agentStatus;
  const herdrAgentsRef = useRef<HerdrAgentInfo[]>(herdrStatus?.agents ?? []);
  herdrAgentsRef.current = herdrStatus?.agents ?? [];

  const inConversationDetail = Boolean(activeSessionId || activeHerdrTarget);
  useEffect(() => {
    onDetailModeChange?.(inConversationDetail);
  }, [inConversationDetail, onDetailModeChange]);
  useEffect(() => {
    onActivePaneChange?.(activeHerdrTarget);
  }, [activeHerdrTarget, onActivePaneChange]);

  const closeAllConversationModals = useCallback(() => {
    setNewModalOpen(false);
    setSpawnHerdrOpen(false);
    setImportOpen(false);
    setQuickChatOpen(false);
    setDirPickerTarget(null);
    setSessionSettingsOpen(false);
    setModelPickerOpen(false);
    setToolsSheetOpen(false);
  }, []);

  const exitConversationDetail = useCallback(() => {
    const wasManaged = Boolean(activeSessionId);
    const currentHerdrTarget = activeHerdrTargetRef.current;
    if (currentHerdrTarget) {
      const agent = herdrAgentsRef.current.find((a) => a.paneId === currentHerdrTarget);
      setViewedAtMap((prev) =>
        markConversationViewed(prev, `herdr:${currentHerdrTarget}`, computeViewedTimestamp(agent)),
      );
    }
    activeHerdrTargetRef.current = null;
    herdrEpochRef.current += 1;
    herdrLoadReqSeqRef.current += 1;
    herdrNonQuietSeqRef.current += 1;
    herdrInFlightKeyRef.current = null;
    skipNextAutoScrollRef.current = false;
    resetHerdrHistoryMeta();
    clearDelayedRefreshTimers();
    clearInteractiveMenuWindow();
    clearAttachmentsWithUrls();
    closeAllConversationModals();
    setActiveSessionId(null);
    setActiveHerdrTarget(null);
    setHerdrEvents([]);
    setHerdrScreenText('');
    setHerdrLoading(false);
    setDismissedChoiceSig(null);
    setComposerError(null);
    herdrLastSeqRef.current = 0;
    herdrLoadedKeyRef.current = '';
    if (wasManaged) {
      void loadSessions();
    }
  }, [
    activeSessionId,
    clearDelayedRefreshTimers,
    clearInteractiveMenuWindow,
    clearAttachmentsWithUrls,
    closeAllConversationModals,
    loadSessions,
    resetHerdrHistoryMeta,
  ]);

  // Android back gesture: only active when ChatTab is visible
  useAndroidBack(visible && inConversationDetail, exitConversationDetail);
  useAndroidBack(visible && !inConversationDetail && agentSearchOpen, () => {
    setAgentSearchOpen(false);
    setAgentQuery('');
  });
  useAndroidBack(visible && !inConversationDetail && newModalOpen && !dirPickerTarget, () =>
    setNewModalOpen(false),
  );
  useAndroidBack(visible && !inConversationDetail && spawnHerdrOpen && !dirPickerTarget, () =>
    setSpawnHerdrOpen(false),
  );
  useAndroidBack(visible && !inConversationDetail && importOpen, () => setImportOpen(false));

  const switchHerdrAgent = useCallback(
    (paneId: string) => {
      const draftKey = buildConversationDraftKey('herdr', paneId);
      const agent = herdrAgentsRef.current.find((a) => a.paneId === paneId);
      const cacheKey = `${paneId}:${(agent?.nativeSessionId ?? '').trim()}`;
      const hasGuard = clearedHerdrGuardRef.current.has(paneId);
      const cachedEvents = !hasGuard ? herdrEventsCacheRef.current.get(cacheKey) : undefined;
      activeHerdrTargetRef.current = paneId;
      herdrEpochRef.current += 1;
      herdrLoadReqSeqRef.current += 1;
      herdrNonQuietSeqRef.current += 1;
      herdrInFlightKeyRef.current = null;
      skipNextAutoScrollRef.current = false;
      clearDelayedRefreshTimers();
      clearInteractiveMenuWindow();
      clearAttachmentsWithUrls();
      closeAllConversationModals();
      setActiveSessionId(null);
      setActiveHerdrTarget(paneId);
      setPromptTextState(draftMapRef.current[draftKey] ?? '');
      setViewedAtMap((prev) => markConversationViewed(prev, draftKey, computeViewedTimestamp(agent)));
      if (cachedEvents && cachedEvents.length > 0) {
        const cachedMeta = herdrHistoryMetaCacheRef.current.get(cacheKey);
        herdrHistoryLoadingKeyRef.current = null;
        setHerdrHistoryMeta({
          key: cacheKey,
          /* v8 ignore next -- cached meta fallback */
          truncated: cachedMeta?.truncated ?? false,
          /* v8 ignore next -- cached earliest seq fallback */
          earliestSeq: cachedMeta?.earliestSeq ?? cachedEvents[0]?.seq ?? 0,
          loadingMore: false,
        });
        setHerdrEvents(cachedEvents);
        setHerdrLoading(false);
        /* v8 ignore next -- cached last seq fallback */
        herdrLastSeqRef.current = cachedEvents[cachedEvents.length - 1]?.seq ?? 0;
        herdrLoadedKeyRef.current = cacheKey;
      } else {
        resetHerdrHistoryMeta();
        setHerdrEvents([]);
        setHerdrLoading(true);
        herdrLastSeqRef.current = 0;
        herdrLoadedKeyRef.current = '';
      }
      setHerdrScreenText('');
      setDismissedChoiceSig(null);
      setComposerError(null);
      setStick(true);
      prevScrollSigRef.current = '';
      lastScrollTopRef.current = 0;
    },
    [
      clearDelayedRefreshTimers,
      clearInteractiveMenuWindow,
      clearAttachmentsWithUrls,
      closeAllConversationModals,
      resetHerdrHistoryMeta,
      setStick,
    ],
  );

  const openManagedSession = useCallback(
    (sessionId: string) => {
      const draftKey = buildConversationDraftKey('session', sessionId);
      activeHerdrTargetRef.current = null;
      herdrEpochRef.current += 1;
      herdrLoadReqSeqRef.current += 1;
      herdrNonQuietSeqRef.current += 1;
      herdrInFlightKeyRef.current = null;
      skipNextAutoScrollRef.current = false;
      resetHerdrHistoryMeta();
      clearDelayedRefreshTimers();
      clearInteractiveMenuWindow();
      clearAttachmentsWithUrls();
      closeAllConversationModals();
      setActiveHerdrTarget(null);
      setHerdrEvents([]);
      setHerdrScreenText('');
      setHerdrLoading(false);
      setDismissedChoiceSig(null);
      setActiveSessionId(sessionId);
      setPromptTextState(draftMapRef.current[draftKey] ?? '');
      setComposerError(null);
      setStick(true);
      prevScrollSigRef.current = '';
      lastScrollTopRef.current = 0;
      herdrLastSeqRef.current = 0;
      herdrLoadedKeyRef.current = '';
    },
    [
      clearDelayedRefreshTimers,
      clearInteractiveMenuWindow,
      clearAttachmentsWithUrls,
      closeAllConversationModals,
      resetHerdrHistoryMeta,
      setStick,
    ],
  );

  // Honor deep-links (?agent=w1:p2) or top-bar blocked badge clicks
  useEffect(() => {
    if (!pendingAgentTarget) return;
    if (!herdrStatus) return;
    const match =
      herdrStatus.agents.find((a) => a.paneId === pendingAgentTarget) ??
      herdrStatus.agents.find(
        (a) => a.workspaceLabel === pendingAgentTarget || a.agentName === pendingAgentTarget,
      );
    switchHerdrAgent(match ? match.paneId : pendingAgentTarget);
    onConsumePendingAgent?.();
  }, [pendingAgentTarget, herdrStatus, switchHerdrAgent, onConsumePendingAgent]);

  // Honor draft text injected from WorkspaceTab ("发给 Agent")
  useEffect(() => {
    if (!pendingPromptDraft) return;
    let targetKey = activeDraftKeyRef.current;
    if (!activeHerdrTarget && !activeSessionId && herdrStatus?.agents[0]) {
      const firstPane = herdrStatus.agents[0].paneId;
      targetKey = buildConversationDraftKey('herdr', firstPane);
      switchHerdrAgent(firstPane);
    }
    const existing = targetKey ? (draftMapRef.current[targetKey] ?? '') : '';
    const merged = existing ? `${existing}\n${pendingPromptDraft}` : pendingPromptDraft;
    setPromptTextState(merged);
    if (targetKey) {
      setDraftMap((cur) => saveConversationDraft(cur, targetKey!, merged));
    }
    onConsumePendingPromptDraft?.();
    setTimeout(() => textareaRef.current?.focus(), 80);
  }, [
    pendingPromptDraft,
    activeHerdrTarget,
    activeSessionId,
    herdrStatus,
    switchHerdrAgent,
    onConsumePendingPromptDraft,
  ]);

  const loadHerdrTranscript = useCallback(
    async (agent: HerdrAgentInfo, quiet = false, fetchScreen = false, forceFull = false) => {
      if (activeHerdrTargetRef.current !== agent.paneId) return;
      const guard = clearedHerdrGuardRef.current.get(agent.paneId);
      const plan = resolveHerdrTranscriptLoadPlan({
        paneId: agent.paneId,
        nativeSessionId: agent.nativeSessionId,
        loadedKey: herdrLoadedKeyRef.current,
        currentLastSeq: herdrLastSeqRef.current,
        forceFull,
        guard,
      });
      if (quiet && !forceFull && herdrInFlightKeyRef.current === plan.loadKey) {
        return;
      }

      const myEpoch = herdrEpochRef.current;
      const reqSeq = ++herdrLoadReqSeqRef.current;
      const nonQuietSeq = quiet ? 0 : ++herdrNonQuietSeqRef.current;
      herdrInFlightKeyRef.current = plan.loadKey;
      if (!quiet) setHerdrLoading(true);
      if (plan.kind === 'normal' && plan.clearGuard) {
        clearedHerdrGuardRef.current.delete(agent.paneId);
      }
      const prevLoadedKey = herdrLoadedKeyRef.current;
      const screenSource: 'visible' | 'recent' =
        agent.agentStatus === 'blocked' || herdrEventsRef.current.length > 0 ? 'visible' : 'recent';
      const screenLines = screenSource === 'recent' ? 60 : 44;
      try {
        const [res, screenRes] = await Promise.all([
          api.getHerdrTranscript(agent.paneId, {
            engine: agent.agent,
            nativeSessionId: agent.nativeSessionId,
            afterSeq: plan.sinceSeq,
            ...(plan.sinceSeq === 0 ? { limit: 250 } : {}),
          }),
          fetchScreen
            ? api.getHerdrScreen(agent.paneId, screenLines, screenSource).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (activeHerdrTargetRef.current !== agent.paneId || herdrEpochRef.current !== myEpoch) {
          return;
        }
        if (quiet && herdrLoadReqSeqRef.current !== reqSeq) {
          return;
        }
        const incoming = res.events ?? [];
        herdrLoadedKeyRef.current = plan.loadKey;
        const updateCache = (nextEvents: ChatEvent[]) => {
          if (nextEvents.length === 0) return;
          if (herdrEventsCacheRef.current.size >= 24) {
            const firstKey = herdrEventsCacheRef.current.keys().next().value;
            if (firstKey) herdrEventsCacheRef.current.delete(firstKey);
          }
          herdrEventsCacheRef.current.set(plan.loadKey, nextEvents);
        };
        if (plan.kind === 'guarded_old_session') {
          if (incoming.length > 0) {
            /* v8 ignore next -- strict TS fallback for non-empty incoming */
            const maxSeq = incoming[incoming.length - 1]?.seq ?? plan.sinceSeq;
            if (maxSeq > herdrLastSeqRef.current) {
              herdrLastSeqRef.current = maxSeq;
            }
            setHerdrEvents((prev) => {
              const seen = new Set(prev.map((e) => e.seq));
              const fresh = incoming.filter((e) => !seen.has(e.seq));
              /* v8 ignore next -- no-op when guarded poll returns only duplicate seqs */
              const next = fresh.length > 0 ? [...prev, ...fresh] : prev;
              updateCache(next);
              return next;
            });
          } else if (prevLoadedKey !== plan.loadKey) {
            resetHerdrHistoryMeta();
            setHerdrEvents([]);
          }
        } else if (plan.sinceSeq === 0) {
          const nextEarliestSeq = res.earliestSeq ?? incoming[0]?.seq ?? 0;
          const nextTruncated = Boolean(res.truncated);
          herdrLastSeqRef.current = incoming[incoming.length - 1]?.seq ?? 0;
          herdrHistoryLoadingKeyRef.current = null;
          setHerdrHistoryMeta({
            key: plan.loadKey,
            truncated: nextTruncated,
            earliestSeq: nextEarliestSeq,
            loadingMore: false,
          });
          if (incoming.length > 0) {
            if (herdrHistoryMetaCacheRef.current.size >= 24) {
              const firstKey = herdrHistoryMetaCacheRef.current.keys().next().value;
              if (firstKey) herdrHistoryMetaCacheRef.current.delete(firstKey);
            }
            herdrHistoryMetaCacheRef.current.set(plan.loadKey, {
              truncated: nextTruncated,
              earliestSeq: nextEarliestSeq,
            });
          } else {
            herdrHistoryMetaCacheRef.current.delete(plan.loadKey);
          }
          setHerdrEvents(incoming);
          updateCache(incoming);
        } else if (incoming.length > 0) {
          /* v8 ignore next -- strict TS fallback for non-empty incoming */
          const maxSeq = incoming[incoming.length - 1]?.seq ?? plan.sinceSeq;
          if (maxSeq > herdrLastSeqRef.current) {
            herdrLastSeqRef.current = maxSeq;
          }
          setHerdrEvents((prev) => {
            const seen = new Set(prev.map((e) => e.seq));
            const fresh = incoming.filter((e) => !seen.has(e.seq));
            const next = fresh.length > 0 ? [...prev, ...fresh] : prev;
            updateCache(next);
            return next;
          });
        }
        if (screenRes?.ok) {
          setHerdrScreenText(screenRes.text || '');
        }
      } catch {
        // ignore transient polling errors
      } finally {
        if (herdrInFlightKeyRef.current === plan.loadKey && herdrLoadReqSeqRef.current === reqSeq) {
          herdrInFlightKeyRef.current = null;
        }
        if (!quiet && herdrEpochRef.current === myEpoch && herdrNonQuietSeqRef.current === nonQuietSeq) {
          setHerdrLoading(false);
        }
      }
    },
    [api, resetHerdrHistoryMeta],
  );

  const loadMoreHerdrHistory = useCallback(async () => {
    const agent = activeHerdrAgentRef.current;
    /* v8 ignore next -- defensive guard when no active pane is selected */
    if (!agent || activeHerdrTargetRef.current !== agent.paneId) return;
    const loadedKey = herdrLoadedKeyRef.current;
    /* v8 ignore next -- defensive guard when history key is not loaded */
    if (!loadedKey || herdrHistoryMeta.key !== loadedKey) return;
    /* v8 ignore next -- defensive guard when history is not truncated */
    if (!herdrHistoryMeta.truncated || herdrHistoryMeta.earliestSeq <= 1) return;
    /* v8 ignore next -- concurrent pagination guard */
    if (herdrHistoryMeta.loadingMore || herdrHistoryLoadingKeyRef.current === loadedKey) return;

    const myEpoch = herdrEpochRef.current;
    const beforeSeq = herdrHistoryMeta.earliestSeq;
    const paneId = agent.paneId;
    herdrHistoryLoadingKeyRef.current = loadedKey;
    setHerdrHistoryMeta((prev) => ({ ...prev, loadingMore: true }));

    const el = scrollContainerRef.current;
    /* v8 ignore next -- null scroll ref fallback */
    const prevHeight = el?.scrollHeight ?? 0;
    /* v8 ignore next -- null scroll ref fallback */
    const prevTop = el?.scrollTop ?? 0;

    try {
      const res = await api.getHerdrTranscript(paneId, {
        engine: agent.agent,
        nativeSessionId: agent.nativeSessionId,
        beforeSeq,
        limit: 250,
      });
      if (
        activeHerdrTargetRef.current !== paneId ||
        herdrEpochRef.current !== myEpoch ||
        herdrLoadedKeyRef.current !== loadedKey
      ) {
        return;
      }
      /* v8 ignore next -- defensive fallback when API omits events */
      const older = res.events ?? [];
      const nextTruncated = older.length > 0 ? Boolean(res.truncated) : false;
      /* v8 ignore next -- strict TS fallback for non-empty older events */
      const nextEarliestSeq = older.length > 0 ? (res.earliestSeq ?? older[0]?.seq ?? beforeSeq) : beforeSeq;
      if (older.length > 0) {
        const existingSeqs = new Set(herdrEventsRef.current.map((e) => e.seq));
        const hasNewOlder = older.some((ev) => !existingSeqs.has(ev.seq));
        if (hasNewOlder) {
          skipNextAutoScrollRef.current = true;
          setHerdrEvents((prev) => {
            const bySeq = new Map<number, ChatEvent>();
            for (const ev of older) bySeq.set(ev.seq, ev);
            for (const ev of prev) bySeq.set(ev.seq, ev);
            const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
            /* v8 ignore next -- strict TS fallback for non-empty merged events */
            const lastMergedSeq = merged[merged.length - 1]?.seq ?? 0;
            if (lastMergedSeq > herdrLastSeqRef.current) {
              herdrLastSeqRef.current = lastMergedSeq;
            }
            if (herdrEventsCacheRef.current.size >= 24) {
              const firstKey = herdrEventsCacheRef.current.keys().next().value;
              if (firstKey) herdrEventsCacheRef.current.delete(firstKey);
            }
            herdrEventsCacheRef.current.set(loadedKey, merged);
            return merged;
          });
          requestAnimationFrame(() => {
            const container = scrollContainerRef.current;
            if (!container || activeHerdrTargetRef.current !== paneId || herdrEpochRef.current !== myEpoch) {
              return;
            }
            container.scrollTop = prevTop + (container.scrollHeight - prevHeight);
            lastScrollTopRef.current = container.scrollTop;
          });
        }
      }
      if (herdrHistoryMetaCacheRef.current.size >= 24) {
        const firstKey = herdrHistoryMetaCacheRef.current.keys().next().value;
        if (firstKey) herdrHistoryMetaCacheRef.current.delete(firstKey);
      }
      herdrHistoryMetaCacheRef.current.set(loadedKey, {
        truncated: nextTruncated,
        earliestSeq: nextEarliestSeq,
      });
      setHerdrHistoryMeta({
        key: loadedKey,
        truncated: nextTruncated,
        earliestSeq: nextEarliestSeq,
        loadingMore: false,
      });
    } catch {
      if (
        activeHerdrTargetRef.current === paneId &&
        herdrEpochRef.current === myEpoch &&
        herdrLoadedKeyRef.current === loadedKey
      ) {
        setHerdrHistoryMeta((prev) => ({ ...prev, loadingMore: false }));
        onToast?.('加载更早历史失败', 'warn');
      }
    } finally {
      if (herdrHistoryLoadingKeyRef.current === loadedKey) {
        herdrHistoryLoadingKeyRef.current = null;
      }
    }
  }, [api, herdrHistoryMeta, onToast]);

  const herdrItems = useMemo(() => reduceChatEvents(herdrEvents), [herdrEvents]);
  const herdrItemsRef = useRef(herdrItems);
  herdrItemsRef.current = herdrItems;
  const pendingQuestionTool = useMemo(() => hasPendingQuestionTool(herdrItems), [herdrItems]);

  // Auto-reconcile queued Herdr user messages once matching new transcript entries arrive
  useEffect(() => {
    if (!activeHerdrPaneId || activeHerdrTarget !== activeHerdrPaneId) return;
    if (!herdrLoadedKeyRef.current.startsWith(`${activeHerdrPaneId}:`)) return;
    commitQueuedHerdrMsgs((prev) => {
      const list = prev[activeHerdrPaneId];
      if (!list || list.length === 0) return prev;
      const nextList = reconcileQueuedMessages(list, herdrItems, {
        nowMs: Date.now(),
        /* v8 ignore next -- empty native session id treated as undefined */
        activeSessionId: activeHerdrSessionId || undefined,
      });
      /* v8 ignore next -- unchanged queue reference early return */
      if (nextList === list) return prev;
      const next = { ...prev };
      if (nextList.length === 0) {
        delete next[activeHerdrPaneId];
      } else {
        next[activeHerdrPaneId] = nextList;
      }
      return next;
    });
  }, [activeHerdrPaneId, activeHerdrTarget, activeHerdrSessionId, herdrItems, commitQueuedHerdrMsgs]);
  const shouldFetchHerdrScreen =
    activeHerdrAgent?.agentStatus === 'blocked' ||
    pendingQuestionTool ||
    interactiveMenuActive ||
    herdrEvents.length === 0;
  shouldFetchHerdrScreenRef.current = shouldFetchHerdrScreen;

  const activeChoicePrompt = useMemo(
    () =>
      activeHerdrTarget
        ? detectAgentChoicePrompt({
            items: herdrItems,
            screenText: herdrScreenText,
            agentStatus: activeHerdrAgent?.agentStatus,
            forceParseScreen: interactiveMenuActive,
            interactiveTitle: interactiveMenuTitle,
          })
        : null,
    [
      activeHerdrTarget,
      herdrItems,
      herdrScreenText,
      activeHerdrAgent?.agentStatus,
      interactiveMenuActive,
      interactiveMenuTitle,
    ],
  );

  useEffect(() => {
    if (!activeChoicePrompt && dismissedChoiceSig !== null) {
      setDismissedChoiceSig(null);
    }
  }, [activeChoicePrompt, dismissedChoiceSig]);

  const choiceModalOpen = Boolean(
    visible && activeHerdrTarget && activeChoicePrompt && dismissedChoiceSig !== activeChoicePrompt.signature,
  );

  useAndroidBack(visible && Boolean(activeSessionId) && sessionSettingsOpen, () =>
    setSessionSettingsOpen(false),
  );
  useAndroidBack(visible && Boolean(activeHerdrTarget) && modelPickerOpen, () => setModelPickerOpen(false));
  useAndroidBack(visible && inConversationDetail && toolsSheetOpen, () => setToolsSheetOpen(false));
  useAndroidBack(choiceModalOpen, () => {
    if (activeChoicePrompt) {
      setDismissedChoiceSig(activeChoicePrompt.signature);
    }
  });

  // Real-time Herdr transcript push via authenticated /ws/herdr-transcript (fs.watch on daemon)
  useEffect(() => {
    setHerdrWatchLive(false);
    if (!visible || !activeHerdrPaneId || !activeHerdrSessionId || isDemoMode()) return;
    if (typeof WebSocket === 'undefined') return;
    const WsCtor = WebSocket;

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;
    const backoffMs = [1500, 3000, 6000];

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const scheduleReconnect = () => {
      /* v8 ignore next -- WS reconnect dedup/unmount guard */
      if (cancelled || reconnectTimer) return;
      /* v8 ignore next -- strict TS fallback for bounded backoff index */
      const delay = backoffMs[Math.min(attempt, backoffMs.length - 1)] ?? 6000;
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      /* v8 ignore next -- WS reconnect cancellation race guard */
      if (cancelled) return;
      let url: string;
      try {
        url = api.buildWsUrl('/ws/herdr-transcript', {
          target: activeHerdrPaneId,
          /* v8 ignore next -- defensive engine fallback when agent kind is unset */
          engine: activeHerdrAgentKind || activeHerdrAgentRef.current?.agent || 'agy',
          nativeSessionId: activeHerdrSessionId,
        });
        if (!url.startsWith('ws://') && !url.startsWith('wss://')) return;
        if (DEMO_WS_HOST && new URL(url).host === DEMO_WS_HOST) return;
      } catch {
        return;
      }

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        setHerdrWatchLive(false);
        scheduleReconnect();
        return;
      }
      ws = socket;

      socket.onopen = () => {
        /* v8 ignore next -- stale WS socket race guard */
        if (cancelled || ws !== socket) return;
        attempt = 0;
        /* v8 ignore next -- clear previous ping timer defensively */
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      socket.onmessage = (ev) => {
        /* v8 ignore next -- stale WS socket race guard */
        if (cancelled || ws !== socket) return;
        try {
          const msg = JSON.parse(String(ev.data)) as HerdrTranscriptWsServerMsg;
          if (msg.type === 'ready') {
            setHerdrWatchLive(Boolean(msg.watching));
          } else if (msg.type === 'dirty') {
            const latest = activeHerdrAgentRef.current;
            if (
              latest &&
              latest.paneId === activeHerdrPaneId &&
              (typeof document === 'undefined' || !document.hidden)
            ) {
              void loadHerdrTranscript(latest, true, shouldFetchHerdrScreenRef.current);
            }
          } else if (msg.type === 'error') {
            setHerdrWatchLive(false);
          }
        } catch {
          // ignore malformed messages
        }
      };

      socket.onclose = (ev) => {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (cancelled || ws !== socket) return;
        setHerdrWatchLive(false);
        if (ev.code === 4400) return;
        scheduleReconnect();
      };

      socket.onerror = () => {
        /* v8 ignore next -- stale WS socket race guard */
        if (cancelled || ws !== socket) return;
        setHerdrWatchLive(false);
        socket.close();
      };
    };

    connect();

    return () => {
      cancelled = true;
      clearTimers();
      setHerdrWatchLive(false);
      if (ws && (ws.readyState === WsCtor.OPEN || ws.readyState === WsCtor.CONNECTING)) {
        ws.close();
      }
      ws = null;
    };
  }, [api, visible, activeHerdrPaneId, activeHerdrAgentKind, activeHerdrSessionId, loadHerdrTranscript]);

  // Adaptive visibility-aware polling: relaxed to 15s fallback when /ws/herdr-transcript push is live
  useEffect(() => {
    if (!visible || !activeHerdrTarget || !activeHerdrPaneId) return;
    const currentAgent = activeHerdrAgentRef.current;
    /* v8 ignore next -- defensive guard when active agent vanishes before effect runs */
    if (!currentAgent) return;
    /* v8 ignore next -- defensive trim fallback */
    const expectedKey = `${activeHerdrPaneId}:${(activeHerdrSessionId ?? '').trim()}`;
    const alreadyLoadedThisKey =
      herdrLoadedKeyRef.current === expectedKey && herdrEventsRef.current.length > 0;
    void loadHerdrTranscript(currentAgent, alreadyLoadedThisKey, shouldFetchHerdrScreenRef.current);
    const isBusy =
      activeHerdrStatus === 'working' ||
      activeHerdrStatus === 'blocked' ||
      pendingQuestionTool ||
      interactiveMenuActive;
    const intervalMs = herdrWatchLive ? 15_000 : isBusy ? 1800 : 4000;

    const poll = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const latest = activeHerdrAgentRef.current;
      /* v8 ignore next -- defensive guard when active agent vanishes between ticks */
      if (!latest) return;
      void loadHerdrTranscript(latest, true, shouldFetchHerdrScreenRef.current);
      void onRefreshHerdr();
    };
    const timer = setInterval(poll, intervalMs);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('online', poll);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('online', poll);
    };
  }, [
    visible,
    activeHerdrTarget,
    activeHerdrPaneId,
    activeHerdrSessionId,
    activeHerdrStatus,
    pendingQuestionTool,
    interactiveMenuActive,
    herdrWatchLive,
    loadHerdrTranscript,
    onRefreshHerdr,
  ]);

  const handleSpawnHerdrAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSpawnError(null);
    setSpawningHerdr(true);
    try {
      const targetCwd = spawnCwd.trim() || serverInfo?.defaultCwd || '.';
      const res = await api.spawnHerdrAgent({
        kind: spawnKind,
        cwd: targetCwd,
        label: spawnLabel.trim() || undefined,
      });
      if (!res.ok) {
        setSpawnError(res.error || '启动 Herdr 原生 Agent 失败');
        return;
      }
      setRecentWorkspaces(recordRecentWorkspace(targetCwd));
      await onRefreshHerdr();
      setSpawnHerdrOpen(false);
      setSpawnLabel('');
      if (res.paneId) {
        switchHerdrAgent(res.paneId);
      }
    } catch (err) {
      setSpawnError(err instanceof Error ? err.message : '启动 Herdr Agent 失败');
    } finally {
      setSpawningHerdr(false);
    }
  };

  // Auto-scroll to bottom ONLY when new events arrive and user is actively following the bottom
  const activeNoticeCount = activeDraftKey ? (localNoticesByKey[activeDraftKey]?.length ?? 0) : 0;
  const activeQueuedCount = activeHerdrTarget ? (queuedHerdrMsgsByPane[activeHerdrTarget]?.length ?? 0) : 0;
  const scrollSig = `${timeline.events.length}:${timeline.lastSeq}:${herdrEvents.length}:${herdrEvents[herdrEvents.length - 1]?.seq ?? 0}:${activeNoticeCount}:${activeQueuedCount}`;
  useEffect(() => {
    /* v8 ignore next -- duplicate scroll signature skip guard */
    if (prevScrollSigRef.current === scrollSig) return;
    prevScrollSigRef.current = scrollSig;
    if (skipNextAutoScrollRef.current) {
      skipNextAutoScrollRef.current = false;
      return;
    }
    if (!stickToBottomRef.current || userDraggingScrollRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, [scrollSig]);

  const getTimelineMetrics = () => {
    const el = scrollContainerRef.current;
    /* v8 ignore next -- null scroll container ref guard */
    if (!el) return null;
    return {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
  };

  const handleTimelineTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const metrics = getTimelineMetrics();
    if (!metrics || !isTimelineOverflowing(metrics)) return;
    userDraggingScrollRef.current = true;
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTimelineTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const metrics = getTimelineMetrics();
    if (!metrics || !isTimelineOverflowing(metrics)) return;
    const startY = touchStartYRef.current;
    const curY = e.touches[0]?.clientY;
    // Finger moving downward means scrolling UP toward earlier history -> pause auto-stick via ref
    // (avoid triggering a synchronous React re-render mid-touch drag!)
    if (startY !== null && curY !== undefined && curY - startY > 6) {
      stickToBottomRef.current = false;
    }
  };

  const handleTimelineTouchEnd = () => {
    userDraggingScrollRef.current = false;
    touchStartYRef.current = null;
    const metrics = getTimelineMetrics();
    /* v8 ignore next -- null metrics guard */
    if (!metrics) return;
    const nextStick = resolveTouchEndStickState({
      metrics,
      currentStickRef: stickToBottomRef.current,
    });
    if (nextStick !== stickToBottomRef.current || nextStick !== stickToBottom) {
      setStick(nextStick);
    }
  };

  const handleTimelineWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const metrics = getTimelineMetrics();
    if (!metrics || !isTimelineOverflowing(metrics)) return;
    if (e.deltaY < 0) {
      stickToBottomRef.current = false;
    }
  };

  const handleTimelineScroll = () => {
    const metrics = getTimelineMetrics();
    /* v8 ignore next -- null metrics guard */
    if (!metrics) return;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = metrics.scrollTop;
    const nextStick = resolveScrollStickState({
      metrics,
      prevScrollTop: prevTop,
      userDragging: userDraggingScrollRef.current,
    });
    if (nextStick === null) return;
    if (userDraggingScrollRef.current) {
      // Defer React state sync until touchend to avoid jank mid-drag
      stickToBottomRef.current = nextStick;
      return;
    }
    if (nextStick !== stickToBottomRef.current || nextStick !== stickToBottom) {
      setStick(nextStick);
    }
  };

  const handleScrollToBottom = () => {
    setStick(true);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      lastScrollTopRef.current = scrollContainerRef.current.scrollTop;
    }
  };

  // Auto-grow textarea
  // biome-ignore lint/correctness/useExhaustiveDependencies: promptText triggers height recalculation from DOM scrollHeight
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, Math.max(36, el.scrollHeight))}px`;
  }, [promptText]);

  const currentCwdForUpload =
    activeSession?.cwd || activeHerdrAgent?.cwd || activeCwd || serverInfo?.defaultCwd || '';

  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (!currentCwdForUpload) {
        setComposerError('尚未获取当前工作目录，请稍后重试');
        return;
      }

      setComposerError(null);
      setUploadingCount((c) => c + files.length);
      try {
        for (const file of files) {
          const ref = await api.uploadFile(currentCwdForUpload, file);
          setAttachments((prev) => [...prev, ref]);
          if (file.type.startsWith('image/')) {
            const prevUrl = attachmentPreviewsRef.current[ref.path];
            if (prevUrl) URL.revokeObjectURL(prevUrl);
            const objUrl = URL.createObjectURL(file);
            const nextPreviews = { ...attachmentPreviewsRef.current, [ref.path]: objUrl };
            attachmentPreviewsRef.current = nextPreviews;
            setAttachmentPreviews(nextPreviews);
          }
        }
        await triggerHaptic('light');
        onToast?.(`已上传 ${files.length} 个附件`, 'info');
      } catch (err) {
        setComposerError(err instanceof Error ? err.message : '文件上传失败');
      } finally {
        setUploadingCount((c) => Math.max(0, c - files.length));
      }
    },
    [api, currentCwdForUpload, onToast],
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    /* v8 ignore next -- null FileList fallback */
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    void uploadFiles(files);
  };

  const openManagedSessionSettings = useCallback((session: ChatSession) => {
    setEditSessionMode(session.mode);
    setEditSessionModel(session.model ?? '');
    setSessionSettingsOpen(true);
  }, []);

  const handleSaveSessionSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    /* v8 ignore next -- defensive double-submit / missing session guard */
    if (!activeSession || savingSessionSettings) return;
    setSavingSessionSettings(true);
    try {
      const updated = await api.updateSession(activeSession.id, {
        mode: editSessionMode,
        model: editSessionModel.trim(),
      });
      setActiveSession(updated);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setSessionSettingsOpen(false);
      const modelLabel = updated.model || '默认模型';
      pushLocalNotice(
        buildConversationDraftKey('session', updated.id),
        'model',
        `已更新会话设置 · 模型：${modelLabel} · 权限：${updated.mode}`,
      );
      onToast?.(`已切换模型：${modelLabel}`, 'ok');
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSavingSessionSettings(false);
    }
  };

  const handleSendManaged = async (overrideText?: string) => {
    /* v8 ignore next -- defensive double-submit / missing session guard */
    if (!activeSession || sending) return;
    const text = (overrideText !== undefined ? overrideText : promptText).trim();
    /* v8 ignore next -- defensive empty-submit guard */
    if (!text && attachments.length === 0) return;

    // Bare `/permissions` or `/perm` opens the native Permissions rule manager directly
    if (
      attachments.length === 0 &&
      /^\/(?:permissions?|perms?)$/i.test(text) &&
      resolvePermissionEngine(activeSession.engine)
    ) {
      setPromptText('');
      setToolsSheetView('permissions');
      setToolsSheetOpen(true);
      return;
    }

    // `/model <id>` updates the managed session model directly with a status notice pill
    if (attachments.length === 0 && activeSession.engine !== 'shell' && /^\/model\s+\S+/i.test(text)) {
      const cleanSlug = text
        .replace(/^\/model\s+/i, '')
        .trim()
        .split(/\s+/)[0]!;
      setSending(true);
      setComposerError(null);
      try {
        const updated = await api.updateSession(activeSession.id, { model: cleanSlug });
        setActiveSession(updated);
        setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        setPromptText('');
        const resolvedLabel = formatModelLabel(cleanSlug, activeSession.engine);
        pushLocalNotice(
          buildConversationDraftKey('session', updated.id),
          'model',
          `已切换模型 → ${resolvedLabel}`,
        );
        await triggerHaptic('light');
        onToast?.(`已切换模型：${resolvedLabel}`, 'ok');
      } catch (err) {
        setComposerError(err instanceof Error ? err.message : '切换模型失败');
      } finally {
        setSending(false);
      }
      return;
    }

    // Intercept local settings slash commands for managed sessions
    if (
      attachments.length === 0 &&
      /^\/(?:settings|setting|config|approvals|models?|permissions?)\b/i.test(text)
    ) {
      setPromptText('');
      openManagedSessionSettings(activeSession);
      return;
    }

    // Bare `/clear` or `/new` spins up a fresh managed session immediately with the same config
    if (attachments.length === 0 && isClearContextCommand(text)) {
      if (activeSession.status === 'running') {
        onToast?.('当前会话运行中，请先中断后再清空', 'warn');
        return;
      }
      setSending(true);
      setComposerError(null);
      try {
        const created = await api.createSession({
          engine: activeSession.engine,
          cwd: activeSession.cwd,
          mode: activeSession.mode,
          model: activeSession.model,
        });
        setPromptText('');
        clearAttachmentsWithUrls();
        setSessions((prev) => [created, ...prev]);
        setActiveSessionId(created.id);
        setActiveSession(created);
        setTimeline(buildChatTimelineState([]));
        setStick(true);
        await triggerHaptic('light');
        onToast?.('已开启新对话', 'ok');
      } catch (err) {
        setComposerError(err instanceof Error ? err.message : '新建对话失败');
      } finally {
        setSending(false);
      }
      return;
    }

    setSending(true);
    setComposerError(null);
    try {
      const res = await api.sendPrompt(activeSession.id, {
        text: text || '请查看附件内容',
        attachments: attachments.length > 0 ? attachments : undefined,
        mode: activeSession.mode,
        model: activeSession.model,
      });
      setActiveSession(res.session);
      setPromptText('');
      clearAttachmentsWithUrls();
      clearLocalNoticesForKey(buildConversationDraftKey('session', activeSession.id));
      setStick(true);
      await triggerHaptic('light');
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleSwitchHerdrModel = async (slug: string, displayLabel?: string) => {
    /* v8 ignore next -- defensive double-submit / missing agent guard */
    if (!activeHerdrAgent || switchingModelId) return;
    /* v8 ignore next -- strict TS fallback */
    const cleanSlug = slug.trim().split(/\s+/)[0] ?? '';
    /* v8 ignore next -- defensive empty model slug guard */
    if (!cleanSlug) return;
    setSwitchingModelId(cleanSlug);
    setComposerError(null);
    try {
      await triggerHaptic('light');
      const res = await api.sendHerdrPrompt(activeHerdrAgent.paneId, {
        text: `/model ${cleanSlug}`,
      });
      if (!res.ok) {
        setComposerError(res.error || '切换模型失败');
      } else {
        const resolvedLabel = displayLabel || formatModelLabel(cleanSlug, activeHerdrAgent.agent);
        const convKey = buildConversationDraftKey('herdr', activeHerdrAgent.paneId);
        recordSelectedModel(convKey, cleanSlug, resolvedLabel);
        pushLocalNotice(convKey, 'model', `已切换模型 → ${resolvedLabel}`);
        clearInteractiveMenuWindow();
        setModelPickerOpen(false);
        setCustomModelInput('');
        setStick(true);
        onToast?.(`已切换模型：${resolvedLabel}`, 'ok');
        scheduleDelayedRefresh(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, false);
          void onRefreshHerdr();
        }, 500);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '切换模型失败');
    } finally {
      setSwitchingModelId(null);
    }
  };

  const refreshFreshHerdrAgent = useCallback(
    async (paneId: string, fetchScreen: boolean, fresh = true) => {
      const latestStatus = await onRefreshHerdr(fresh);
      /* v8 ignore next -- pane switched while refresh was in flight */
      if (activeHerdrTargetRef.current !== paneId) return;
      const latestAgent =
        latestStatus?.agents.find((a) => a.paneId === paneId) ??
        herdrAgentsRef.current.find((a) => a.paneId === paneId);
      if (latestAgent) {
        await loadHerdrTranscript(latestAgent, true, fetchScreen);
      }
    },
    [onRefreshHerdr, loadHerdrTranscript],
  );

  const handleCompactHerdr = async () => {
    /* v8 ignore next -- defensive double-submit / missing agent guard */
    if (!activeHerdrAgent || sending) return;
    const paneId = activeHerdrAgent.paneId;
    setSending(true);
    setComposerError(null);
    try {
      await triggerHaptic('light');
      const res = await api.sendHerdrPrompt(paneId, { text: '/compact' });
      if (!res.ok) {
        setComposerError(res.error || '执行 /compact 失败');
      } else {
        setPromptText('');
        clearInteractiveMenuWindow();
        const convKey = buildConversationDraftKey('herdr', paneId);
        const noticeId = pushLocalNotice(convKey, 'compact', '正在后台压缩上下文 (/compact)…', {
          pending: true,
        });
        compactingPanesRef.current.set(paneId, {
          convKey,
          noticeId,
          sawWorking: activeHerdrAgent.agentStatus === 'working',
          startedAt: Date.now(),
        });
        // Fallback auto-clear if CLI completes compaction instantaneously without entering `working`
        const fallbackTimer = setTimeout(() => {
          noticeTimersRef.current.delete(noticeId);
          const cur = compactingPanesRef.current.get(paneId);
          if (cur && cur.noticeId === noticeId && !cur.sawWorking) {
            compactingPanesRef.current.delete(paneId);
            dismissLocalNotice(convKey, noticeId);
          }
        }, 6500);
        noticeTimersRef.current.set(noticeId, fallbackTimer);

        setStick(true);
        onToast?.('已触发上下文压缩 (/compact)', 'ok');
        for (const delayMs of [350, 1200]) {
          scheduleDelayedRefresh(() => {
            /* v8 ignore next -- pane switched before compact probe fired */
            if (activeHerdrTargetRef.current !== paneId) return;
            void refreshFreshHerdrAgent(paneId, false, true);
          }, delayMs);
        }
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '执行 /compact 失败');
    } finally {
      setSending(false);
    }
  };

  const handleClearHerdr = async (command = '/clear') => {
    /* v8 ignore next -- defensive double-submit / missing agent guard */
    if (!activeHerdrAgent || sending) return;
    const paneId = activeHerdrAgent.paneId;
    /* v8 ignore next -- defensive empty session id fallback */
    const oldSessionId = (activeHerdrAgent.nativeSessionId ?? '').trim();
    const baselineSeq = herdrLastSeqRef.current;

    setSending(true);
    setComposerError(null);
    try {
      await triggerHaptic('light');
      const res = await api.sendHerdrPrompt(paneId, { text: command });
      if (!res.ok) {
        setComposerError(res.error || `执行 ${command} 失败`);
        return;
      }

      // Immediately reset the chat canvas and guard against stale-session resurrection while
      // the terminal CLI / herdr finishes rotating `nativeSessionId`.
      herdrEpochRef.current += 1;
      herdrLoadReqSeqRef.current += 1;
      herdrInFlightKeyRef.current = null;
      for (const k of Array.from(herdrEventsCacheRef.current.keys())) {
        if (k.startsWith(`${paneId}:`)) herdrEventsCacheRef.current.delete(k);
      }
      for (const k of Array.from(herdrHistoryMetaCacheRef.current.keys())) {
        if (k.startsWith(`${paneId}:`)) herdrHistoryMetaCacheRef.current.delete(k);
      }
      skipNextAutoScrollRef.current = false;
      resetHerdrHistoryMeta();
      clearDelayedRefreshTimers();
      clearedHerdrGuardRef.current.set(paneId, {
        oldSessionId,
        baselineSeq,
        clearedAtMs: Date.now(),
      });
      setPromptText('');
      clearAttachmentsWithUrls();
      clearInteractiveMenuWindow();
      setDismissedChoiceSig(null);
      setHerdrScreenText('');
      setHerdrEvents([]);
      herdrLastSeqRef.current = 0;
      herdrLoadedKeyRef.current = '';
      const convKey = buildConversationDraftKey('herdr', paneId);
      compactingPanesRef.current.delete(paneId);
      clearLocalNoticesForKey(convKey);
      commitQueuedHerdrMsgs((prev) => {
        if (!prev[paneId]) return prev;
        const next = { ...prev };
        delete next[paneId];
        return next;
      });
      setStick(true);
      onToast?.('已清空对话，开始新上下文', 'ok');

      // Rapid fresh probes pick up the rotated nativeSessionId as soon as the CLI emits it
      for (const delayMs of [250, 750, 1500, 2800]) {
        scheduleDelayedRefresh(() => {
          /* v8 ignore next -- pane switched before clear probe fired */
          if (activeHerdrTargetRef.current !== paneId) return;
          /* v8 ignore next -- guard already released by earlier probe */
          if (!clearedHerdrGuardRef.current.has(paneId)) return;
          void refreshFreshHerdrAgent(paneId, false, true);
        }, delayMs);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : `执行 ${command} 失败`);
    } finally {
      setSending(false);
    }
  };

  const updateQueuedHerdrMessage = useCallback(
    (paneId: string, msgId: string, patch: Partial<Pick<QueuedHerdrMessage, 'status' | 'error'>>) => {
      commitQueuedHerdrMsgs((prev) => {
        const list = prev[paneId];
        /* v8 ignore next -- defensive guard when queue vanished before patch */
        if (!list) return prev;
        const idx = list.findIndex((m) => m.id === msgId);
        /* v8 ignore next -- defensive guard when message vanished before patch */
        if (idx === -1) return prev;
        const nextList = list.slice();
        nextList[idx] = { ...list[idx]!, ...patch };
        return { ...prev, [paneId]: nextList };
      });
    },
    [commitQueuedHerdrMsgs],
  );

  const dispatchQueuedHerdrMessage = useCallback(
    (paneId: string, msg: QueuedHerdrMessage, hadClearGuard: boolean, wasWorking: boolean) => {
      const dispatchEpoch = herdrEpochRef.current;
      const prevChain = herdrSendChainRef.current.get(paneId) ?? Promise.resolve();
      const nextChain = prevChain
        .catch(() => {})
        .then(async () => {
          // Skip dispatching if user removed the bubble while it was waiting behind another send
          /* v8 ignore next -- defensive empty queue fallback */
          const stillPresent = (queuedHerdrMsgsByPaneRef.current[paneId] ?? []).some((m) => m.id === msg.id);
          /* v8 ignore next -- race guard when queued bubble is removed while chained */
          if (!stillPresent) return;

          try {
            const res = await api.sendHerdrPrompt(paneId, {
              text: msg.text,
              attachments: msg.attachments,
            });
            /* v8 ignore next -- defensive empty queue fallback */
            const stillTracked = (queuedHerdrMsgsByPaneRef.current[paneId] ?? []).some(
              (m) => m.id === msg.id,
            );
            /* v8 ignore next -- race guard when queued bubble is removed mid-flight */
            if (!stillTracked) return;
            if (!res.ok) {
              updateQueuedHerdrMessage(paneId, msg.id, {
                status: 'failed',
                error: res.error || '发送至 Herdr Agent 失败',
              });
              return;
            }
            updateQueuedHerdrMessage(paneId, msg.id, {
              status: 'queued',
              error: undefined,
            });
            if (activeHerdrTargetRef.current === paneId && herdrEpochRef.current === dispatchEpoch) {
              clearInteractiveMenuWindow();
            }
            compactingPanesRef.current.delete(paneId);
            clearLocalNoticesForKey(buildConversationDraftKey('herdr', paneId));
            if (wasWorking && activeHerdrTargetRef.current === paneId) {
              onToast?.('已加入队列', 'info');
            }
            // Always fetch fresh status before reading transcript so newly rotated session IDs appear immediately
            const probeDelays = hadClearGuard ? [250, 750, 1500, 2800] : [350];
            for (const delayMs of probeDelays) {
              scheduleDelayedRefresh(() => {
                /* v8 ignore next -- pane switched before post-send probe fired */
                if (activeHerdrTargetRef.current !== paneId) return;
                void refreshFreshHerdrAgent(paneId, shouldFetchHerdrScreenRef.current, true);
              }, delayMs);
            }
          } catch (err) {
            updateQueuedHerdrMessage(paneId, msg.id, {
              status: 'failed',
              error: err instanceof Error ? err.message : '发送失败',
            });
          }
        });
      herdrSendChainRef.current.set(paneId, nextChain);
      void nextChain.finally(() => {
        if (herdrSendChainRef.current.get(paneId) === nextChain) {
          herdrSendChainRef.current.delete(paneId);
        }
      });
    },
    [
      api,
      clearInteractiveMenuWindow,
      clearLocalNoticesForKey,
      onToast,
      refreshFreshHerdrAgent,
      scheduleDelayedRefresh,
      updateQueuedHerdrMessage,
    ],
  );

  const handleRemoveQueuedHerdrMessage = useCallback(
    (id: string) => {
      const paneId = activeHerdrTargetRef.current;
      /* v8 ignore next -- defensive guard when no active pane is open */
      if (!paneId) return;
      commitQueuedHerdrMsgs((prev) => {
        const list = prev[paneId];
        /* v8 ignore next -- defensive guard when queue vanished */
        if (!list) return prev;
        const filtered = list.filter((m) => m.id !== id);
        /* v8 ignore next -- defensive guard when message id is already gone */
        if (filtered.length === list.length) return prev;
        const next = { ...prev };
        if (filtered.length === 0) {
          delete next[paneId];
        } else {
          next[paneId] = filtered;
        }
        return next;
      });
    },
    [commitQueuedHerdrMsgs],
  );

  const handleRecallQueuedHerdrMessage = useCallback(
    (id: string) => {
      const paneId = activeHerdrTargetRef.current;
      /* v8 ignore next -- defensive guard when no active pane is open */
      if (!paneId) return;
      /* v8 ignore next -- defensive empty queue fallback */
      const item = (queuedHerdrMsgsByPaneRef.current[paneId] ?? []).find((m) => m.id === id);
      /* v8 ignore next -- defensive guard when message is already gone */
      if (!item) return;
      commitQueuedHerdrMsgs((prev) => {
        const list = prev[paneId];
        /* v8 ignore next -- defensive guard when queue vanished */
        if (!list) return prev;
        const filtered = list.filter((m) => m.id !== id);
        /* v8 ignore next -- defensive guard when message id is already gone */
        if (filtered.length === list.length) return prev;
        const next = { ...prev };
        if (filtered.length === 0) {
          delete next[paneId];
        } else {
          next[paneId] = filtered;
        }
        return next;
      });
      const restoredText =
        item.attachments && item.attachments.length > 0 && item.text === '请查看附件内容' ? '' : item.text;
      if (restoredText) {
        setPromptText((prev) => (prev.trim() ? `${prev}\n${restoredText}` : restoredText));
      }
      if (item.attachments && item.attachments.length > 0) {
        setAttachments((prev) => {
          const seen = new Set(prev.map((a) => a.path));
          const merged = [...prev];
          for (const att of item.attachments!) {
            if (!seen.has(att.path)) {
              seen.add(att.path);
              merged.push(att);
            }
          }
          return merged;
        });
      }
      setTimeout(() => textareaRef.current?.focus(), 30);
    },
    [commitQueuedHerdrMsgs, setPromptText],
  );

  const handleRetryQueuedHerdrMessage = useCallback(
    (id: string) => {
      const paneId = activeHerdrTargetRef.current;
      /* v8 ignore next -- defensive guard when no active pane is open */
      if (!paneId) return;
      /* v8 ignore next -- defensive empty queue fallback */
      const targetMsg = (queuedHerdrMsgsByPaneRef.current[paneId] ?? []).find((m) => m.id === id);
      /* v8 ignore next -- defensive double-tap / missing message guard */
      if (!targetMsg || targetMsg.status === 'sending') return;
      const hadClearGuard = clearedHerdrGuardRef.current.has(paneId);
      const wasWorking = activeHerdrAgentRef.current?.agentStatus === 'working';
      setComposerError(null);
      updateQueuedHerdrMessage(paneId, id, { status: 'sending', error: undefined });
      setStick(true);
      void triggerHaptic('light');
      dispatchQueuedHerdrMessage(paneId, targetMsg, hadClearGuard, wasWorking);
    },
    [dispatchQueuedHerdrMessage, setStick, updateQueuedHerdrMessage],
  );

  const handleSendHerdr = async (overrideText?: string) => {
    /* v8 ignore next -- defensive guard when active agent is unset */
    if (!activeHerdrAgent) return;
    const text = (overrideText !== undefined ? overrideText : promptText).trim();
    /* v8 ignore next -- defensive empty-submit guard */
    if (!text && attachments.length === 0) return;

    // Bare `/model` opens the native 1-tap model selector directly
    if (attachments.length === 0 && /^\/models?$/i.test(text)) {
      setPromptText('');
      setCustomModelInput('');
      setModelPickerOpen(true);
      return;
    }

    // Bare `/compact` runs compact directly in the background
    if (attachments.length === 0 && /^\/compact$/i.test(text)) {
      await handleCompactHerdr();
      return;
    }

    // Bare `/permissions` opens the native Permissions rule manager directly (AGY / Claude / Codex)
    if (
      attachments.length === 0 &&
      /^\/(?:permissions?|perms?)$/i.test(text) &&
      resolvePermissionEngine(activeHerdrAgent.agent)
    ) {
      setPromptText('');
      setToolsSheetView('permissions');
      setToolsSheetOpen(true);
      return;
    }

    // Bare `/clear` or `/new` resets the chat view immediately and syncs the rotated session fast
    if (attachments.length === 0 && isClearContextCommand(text)) {
      await handleClearHerdr(text);
      return;
    }

    const paneId = activeHerdrAgent.paneId;
    const hadClearGuard = clearedHerdrGuardRef.current.has(paneId);
    const expectsInteractiveMenu = attachments.length === 0 && isInteractiveSlashPrompt(text);
    const isModelSwitchCmd = attachments.length === 0 && /^\/model\s+\S+/i.test(text);

    // Normal prompts go through optimistic per-pane queued bubbles (never swallowed while agent works)
    if (!expectsInteractiveMenu && !isModelSwitchCmd) {
      const prevAttachments = attachments;
      const baseUserSeq = getMaxUserSeq(herdrItemsRef.current);
      const nowMs = Date.now();
      const msgId = `q_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
      const wasWorking = activeHerdrAgent.agentStatus === 'working';
      const queuedMsg: QueuedHerdrMessage = {
        id: msgId,
        paneId,
        text: text || '请查看附件内容',
        attachments: prevAttachments.length > 0 ? prevAttachments : undefined,
        createdAt: nowMs,
        baseUserSeq,
        ...(activeHerdrAgent.nativeSessionId ? { nativeSessionId: activeHerdrAgent.nativeSessionId } : {}),
        status: 'sending',
      };

      setComposerError(null);
      if (overrideText === undefined) setPromptText('');
      if (prevAttachments.length > 0) clearAttachmentsWithUrls();
      commitQueuedHerdrMsgs((prev) => ({
        ...prev,
        [paneId]: [...(prev[paneId] ?? []), queuedMsg],
      }));
      setStick(true);
      void triggerHaptic('light');
      dispatchQueuedHerdrMessage(paneId, queuedMsg, hadClearGuard, wasWorking);
      return;
    }

    /* v8 ignore next -- defensive double-submit guard */
    if (sending) return;
    const prevPrompt = overrideText === undefined ? promptText : null;

    setSending(true);
    setComposerError(null);
    // Optimistically clear the composer immediately so sending feels instant (restore on failure).
    if (prevPrompt !== null) setPromptText('');
    setStick(true);
    void triggerHaptic('light');
    try {
      const res = await api.sendHerdrPrompt(paneId, { text });
      if (!res.ok) {
        if (prevPrompt !== null) setPromptText((cur) => cur || prevPrompt);
        setComposerError(res.error || '发送至 Herdr Agent 失败');
      } else {
        clearAttachmentsWithUrls();
        if (expectsInteractiveMenu) {
          const cmdName = text.split(/\s+/)[0]!;
          setHerdrScreenText('');
          setDismissedChoiceSig(null);
          armInteractiveMenuWindow(45000, cmdName);
          onToast?.(`已打开 ${cmdName}，正在读取选项…`, 'info');
          scheduleDelayedRefresh(() => {
            void refreshFreshHerdrAgent(paneId, true, true);
          }, 300);
          scheduleDelayedRefresh(() => {
            void refreshFreshHerdrAgent(paneId, true, true);
          }, 850);
          scheduleDelayedRefresh(() => {
            void refreshFreshHerdrAgent(paneId, true, true);
          }, 1500);
        } else {
          clearInteractiveMenuWindow();
          const targetModel = text.replace(/^\/model\s+/i, '').trim();
          const resolvedLabel = formatModelLabel(targetModel, activeHerdrAgent.agent);
          const convKey = buildConversationDraftKey('herdr', paneId);
          recordSelectedModel(convKey, targetModel, resolvedLabel);
          pushLocalNotice(convKey, 'model', `已切换模型 → ${resolvedLabel}`);
          onToast?.(`已切换模型：${resolvedLabel}`, 'ok');
          // Always fetch fresh status before reading transcript so newly rotated session IDs appear immediately
          const probeDelays = hadClearGuard ? [250, 750, 1500, 2800] : [350];
          for (const delayMs of probeDelays) {
            scheduleDelayedRefresh(() => {
              /* v8 ignore next -- pane switched before model probe fired */
              if (activeHerdrTargetRef.current !== paneId) return;
              void refreshFreshHerdrAgent(paneId, shouldFetchHerdrScreen, true);
            }, delayMs);
          }
        }
      }
    } catch (err) {
      if (prevPrompt !== null) setPromptText((cur) => cur || prevPrompt);
      setComposerError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleSwitchManagedModeQuick = async (nextMode: AgentMode) => {
    /* v8 ignore next -- defensive guard when active session is unset */
    if (!activeSession) return;
    try {
      const updated = await api.updateSession(activeSession.id, { mode: nextMode });
      setActiveSession(updated);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      onToast?.(`已切换模式：${nextMode}`, 'ok');
    } catch {
      onToast?.('切换模式失败', 'warn');
    }
  };

  const handleSelectSlashCommand = async (cmd: SlashCommandDef, mode: 'managed' | 'herdr') => {
    if (mode === 'managed' && activeSession) {
      if (cmd.directAction === 'open_permissions' && resolvePermissionEngine(activeSession.engine)) {
        setPromptText('');
        setToolsSheetView('permissions');
        setToolsSheetOpen(true);
        return;
      }
      if (cmd.managedAction === 'open_settings' || cmd.directAction === 'open_model_picker') {
        setPromptText('');
        openManagedSessionSettings(activeSession);
        return;
      }
      if (cmd.managedAction === 'mode_plan') {
        setPromptText('');
        await handleSwitchManagedModeQuick('plan');
        return;
      }
      if (cmd.takesArgs) {
        setPromptText(`${cmd.command} `);
        setTimeout(() => textareaRef.current?.focus(), 30);
        return;
      }
      await handleSendManaged(cmd.command);
      return;
    }

    if (mode === 'herdr') {
      if (cmd.directAction === 'open_model_picker') {
        setPromptText('');
        setCustomModelInput('');
        setModelPickerOpen(true);
        return;
      }
      if (cmd.directAction === 'open_permissions') {
        setPromptText('');
        setToolsSheetView('permissions');
        setToolsSheetOpen(true);
        return;
      }
      if (cmd.directAction === 'run_compact') {
        await handleCompactHerdr();
        return;
      }
      if (cmd.directAction === 'clear_chat') {
        await handleClearHerdr(cmd.command);
        return;
      }
      if (cmd.takesArgs) {
        setPromptText(`${cmd.command} `);
        setTimeout(() => textareaRef.current?.focus(), 30);
        return;
      }
      await handleSendHerdr(cmd.command);
    }
  };

  const handleHerdrKeys = async (keys: string[]) => {
    /* v8 ignore next -- defensive guard when active agent is unset */
    if (!activeHerdrAgent) return;
    setComposerError(null);
    try {
      await triggerHaptic('medium');
      const res = await api.sendHerdrKeys(activeHerdrAgent.paneId, keys);
      if (!res.ok) {
        setComposerError(res.error || '发送按键失败');
      } else {
        onToast?.(
          `已发送 ${keys.join(' ')} → ${activeHerdrAgent.workspaceLabel || activeHerdrAgent.paneId}`,
          'ok',
        );
        scheduleDelayedRefresh(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 350);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '按键发送失败');
    }
  };

  const handleChoiceStepKey = async (keys: string[]) => {
    /* v8 ignore next -- defensive double-submit / missing agent guard */
    if (!activeHerdrAgent || choiceSubmitting) return;
    setChoiceSubmitting(true);
    setComposerError(null);
    try {
      await triggerHaptic('light');
      const res = await api.sendHerdrKeys(activeHerdrAgent.paneId, keys);
      if (!res.ok) {
        setComposerError(res.error || '发送按键失败');
      } else {
        if (interactiveMenuActive) {
          armInteractiveMenuWindow(45000);
        }
        scheduleDelayedRefresh(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
        }, 180);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '发送按键失败');
    } finally {
      setChoiceSubmitting(false);
    }
  };

  const handleChoiceSelectKeys = async (keys: string[], label: string) => {
    /* v8 ignore next -- defensive double-submit / missing agent guard */
    if (!activeHerdrAgent || choiceSubmitting) return;
    setChoiceSubmitting(true);
    setComposerError(null);
    try {
      await triggerHaptic('medium');
      const res = await api.sendHerdrKeys(activeHerdrAgent.paneId, keys);
      if (!res.ok) {
        setComposerError(res.error || '发送选择失败');
      } else {
        if (keys.length === 1 && keys[0] === 'esc') {
          clearInteractiveMenuWindow();
        } else if (interactiveMenuActive) {
          armInteractiveMenuWindow(15000);
        }
        if (activeChoicePrompt) {
          setDismissedChoiceSig(activeChoicePrompt.signature);
        }
        const shortLabel = label.length > 26 ? `${label.slice(0, 25)}…` : label;
        onToast?.(`已选择：${shortLabel}`, 'ok');
        scheduleDelayedRefresh(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 280);
        scheduleDelayedRefresh(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 900);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '发送选择失败');
    } finally {
      setChoiceSubmitting(false);
    }
  };

  const handleChoiceSubmitCustomText = async (focusKeys: string[], text: string) => {
    /* v8 ignore next -- defensive double-submit / missing agent guard */
    if (!activeHerdrAgent || choiceSubmitting) return;
    const clean = text.trim();
    /* v8 ignore next -- defensive empty custom text guard */
    if (!clean) return;
    setChoiceSubmitting(true);
    setComposerError(null);
    try {
      await triggerHaptic('light');
      if (focusKeys.length > 0) {
        const navRes = await api.sendHerdrKeys(activeHerdrAgent.paneId, focusKeys);
        if (!navRes.ok) {
          setComposerError(navRes.error || '切换自定义选项失败');
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 140));
      }
      const res = await api.sendHerdrPrompt(activeHerdrAgent.paneId, { text: clean });
      if (!res.ok) {
        setComposerError(res.error || '发送自定义回复失败');
      } else {
        if (activeChoicePrompt) {
          setDismissedChoiceSig(activeChoicePrompt.signature);
        }
        onToast?.('已发送回复', 'ok');
        scheduleDelayedRefresh(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 320);
        scheduleDelayedRefresh(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 950);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '发送自定义回复失败');
    } finally {
      setChoiceSubmitting(false);
    }
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingSession(true);
    try {
      const targetCwd = newCwd.trim() || activeCwd || serverInfo?.defaultCwd;
      const created = await api.createSession({
        engine: newEngine,
        cwd: targetCwd,
        mode: newMode,
        model: newModel.trim() || undefined,
        title: newTitle.trim() || undefined,
      });
      if (targetCwd) {
        setRecentWorkspaces(recordRecentWorkspace(targetCwd));
      }
      setSessions((prev) => [created, ...prev]);
      setNewModalOpen(false);
      setNewTitle('');
      setNewModel('');
      openManagedSession(created.id);
    } finally {
      setCreatingSession(false);
    }
  };

  const openImportDrawer = useCallback(async () => {
    setImportOpen(true);
    setNativeLoading(true);
    try {
      const list = await api.listNativeSessions(40);
      setNativeSessions(list);
    } catch {
      setNativeSessions([]);
    } finally {
      setNativeLoading(false);
    }
  }, [api]);

  const handleImportNative = async (entry: NativeSessionEntry) => {
    setImportingId(entry.nativeSessionId);
    try {
      const res = await api.importNativeSession({
        engine: entry.engine,
        nativeSessionId: entry.nativeSessionId,
        cwd: entry.cwd,
        title: entry.title,
      });
      setSessions((prev) => [res.session, ...prev]);
      setImportOpen(false);
      openManagedSession(res.session.id);
    } finally {
      setImportingId(null);
    }
  };

  const filteredNative = useMemo(() => {
    const q = nativeQuery.trim().toLowerCase();
    return nativeSessions.filter((n) => {
      if (nativeFilter !== 'all' && n.engine !== nativeFilter) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        (n.cwd ?? '').toLowerCase().includes(q) ||
        n.nativeSessionId.toLowerCase().includes(q)
      );
    });
  }, [nativeSessions, nativeFilter, nativeQuery]);

  const liveAgents = useMemo(() => herdrStatus?.agents ?? [], [herdrStatus?.agents]);
  const workspaceSuggestions = useMemo(
    () =>
      buildWorkspaceSuggestions({
        activeCwd,
        defaultCwd: serverInfo?.defaultCwd,
        workspaces: serverInfo?.workspaces,
        agentCwds: liveAgents.map((a) => a.cwd),
        recentCwds: recentWorkspaces,
      }),
    [activeCwd, serverInfo?.defaultCwd, serverInfo?.workspaces, liveAgents, recentWorkspaces],
  );
  const searchedLiveAgents = useMemo(() => {
    const q = agentQuery.trim().toLowerCase();
    if (!q) return liveAgents;
    return liveAgents.filter(
      (a) =>
        (a.workspaceLabel || '').toLowerCase().includes(q) ||
        a.paneId.toLowerCase().includes(q) ||
        a.agent.toLowerCase().includes(q) ||
        a.cwd.toLowerCase().includes(q) ||
        (a.lastPreview || '').toLowerCase().includes(q),
    );
  }, [liveAgents, agentQuery]);
  const agentGroupCounts = useMemo(
    () => countHerdrAgentGroups(searchedLiveAgents, viewedAtMap),
    [searchedLiveAgents, viewedAtMap],
  );
  const effectiveAgentFilter: ConversationGroupId | 'all' =
    agentGroupFilter === 'all' || agentGroupCounts.some((g) => g.meta.id === agentGroupFilter)
      ? agentGroupFilter
      : 'all';
  useEffect(() => {
    if (agentGroupFilter !== 'all' && !agentGroupCounts.some((g) => g.meta.id === agentGroupFilter)) {
      setAgentGroupFilter('all');
    }
  }, [agentGroupFilter, agentGroupCounts]);
  const groupedLiveAgents = useMemo(
    () => groupHerdrAgents(searchedLiveAgents, effectiveAgentFilter, viewedAtMap),
    [searchedLiveAgents, effectiveAgentFilter, viewedAtMap],
  );
  const projectGroupedLiveAgents = useMemo(
    () => groupHerdrAgentsByProject(searchedLiveAgents, effectiveAgentFilter, viewedAtMap),
    [searchedLiveAgents, effectiveAgentFilter, viewedAtMap],
  );

  // Fetch lightweight dirty file count for View B direct Git/Diff button (strictly gated by visible)
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeHerdrAgent?.agentStatus triggers git dirty-count refresh on agent status transitions
  useEffect(() => {
    const cwd = activeHerdrAgent?.cwd;
    if (!visible || !activeHerdrTarget || !cwd) {
      setActiveCwdDirtyCount(null);
      return;
    }
    let cancelled = false;
    void api
      .getGitStatus(cwd)
      .then((st) => {
        if (!cancelled) {
          setActiveCwdDirtyCount(st.isGitRepo ? st.files.length : null);
        }
      })
      .catch(() => {
        if (!cancelled) setActiveCwdDirtyCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, visible, activeHerdrTarget, activeHerdrAgent?.cwd, activeHerdrAgent?.agentStatus]);

  const filteredSessions = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        s.engine.toLowerCase().includes(q)
      );
    });
  }, [sessions, sessionQuery]);
  const groupedManagedSessions = useMemo(() => groupManagedSessions(filteredSessions), [filteredSessions]);

  const herdrRunning = Boolean(herdrStatus?.running);
  const handleMarkAgentRead = useCallback((agent: HerdrAgentInfo) => {
    const key = buildConversationDraftKey('herdr', agent.paneId);
    setViewedAtMap((prev) => markConversationViewed(prev, key, computeViewedTimestamp(agent)));
    void triggerHaptic('light');
  }, []);
  const handleToggleAgentSearch = useCallback(() => {
    setAgentSearchOpen((v) => {
      if (v) setAgentQuery('');
      return !v;
    });
  }, []);
  const handleCloseAgentSearch = useCallback(() => {
    setAgentSearchOpen(false);
    setAgentQuery('');
  }, []);
  const handleOpenNew = useCallback(() => {
    if (herdrRunning) {
      setSpawnError(null);
      setSpawnHerdrOpen(true);
    } else {
      setNewModalOpen(true);
    }
  }, [herdrRunning]);
  const handleOpenQuickChat = useCallback(() => setQuickChatOpen(true), []);
  const handleCloseQuickChat = useCallback(() => setQuickChatOpen(false), []);
  const handleToggleManagedOpen = useCallback(() => {
    setManagedOpen((v) => !v);
  }, []);
  const handleOpenImportDrawer = useCallback(() => {
    void openImportDrawer();
  }, [openImportDrawer]);
  const handleConfirmDeleteSession = useCallback(
    (sessionId: string) => {
      void (async () => {
        await api.deleteSession(sessionId);
        setSessions((prev) => prev.filter((item) => item.id !== sessionId));
        setConfirmDeleteId(null);
      })();
    },
    [api],
  );

  const managedFileRefCwd = activeSession?.cwd || activeCwd;
  const handleOpenManagedFileRef = useMemo(() => {
    if (!onOpenFileRef) return undefined;
    return (filePath: string) => onOpenFileRef(filePath, managedFileRefCwd);
  }, [onOpenFileRef, managedFileRefCwd]);

  const herdrFileRefCwd = activeHerdrAgent?.cwd || activeCwd;
  const handleOpenHerdrFileRef = useMemo(() => {
    if (!onOpenFileRef) return undefined;
    return (filePath: string) => onOpenFileRef(filePath, herdrFileRefCwd);
  }, [onOpenFileRef, herdrFileRefCwd]);

  const detectedHerdrModel = useMemo(
    () =>
      activeHerdrTarget
        ? detectModelFromTranscriptOrScreen(herdrItems, herdrScreenText, activeHerdrAgentKind)
        : undefined,
    [activeHerdrTarget, herdrItems, herdrScreenText, activeHerdrAgentKind],
  );

  // ---------------------------------------------------------------------------
  // VIEW A: Managed Session Chat View
  // ---------------------------------------------------------------------------
  if (activeSessionId) {
    return (
      <ManagedChatView
        api={api}
        session={activeSession}
        wsState={wsState}
        timelineItems={timeline.items}
        notices={localNoticesByKey[buildConversationDraftKey('session', activeSessionId)] ?? []}
        onDismissNotice={(noticeId) =>
          dismissLocalNotice(buildConversationDraftKey('session', activeSessionId), noticeId)
        }
        scrollContainerRef={scrollContainerRef}
        stickToBottom={stickToBottom}
        onScroll={handleTimelineScroll}
        onTouchStart={handleTimelineTouchStart}
        onTouchMove={handleTimelineTouchMove}
        onTouchEnd={handleTimelineTouchEnd}
        onWheel={handleTimelineWheel}
        onScrollToBottom={handleScrollToBottom}
        promptText={promptText}
        setPromptText={setPromptText}
        attachments={attachments}
        attachmentPreviews={attachmentPreviews}
        removeAttachment={removeAttachmentAt}
        uploadingCount={uploadingCount}
        sending={sending}
        composerError={composerError}
        textareaRef={textareaRef}
        fileInputRef={fileInputRef}
        onFileChange={handleFileChange}
        onUploadFiles={(files) => void uploadFiles(files)}
        onSelectSlashCommand={(cmd) => void handleSelectSlashCommand(cmd, 'managed')}
        onSend={() => void handleSendManaged()}
        onAbort={() => {
          if (activeSession) void api.abortSession(activeSession.id);
        }}
        toolsSheetOpen={toolsSheetOpen}
        toolsSheetView={toolsSheetView}
        onOpenTools={(v = 'main') => {
          setToolsSheetView(v);
          setToolsSheetOpen(true);
        }}
        onCloseTools={() => setToolsSheetOpen(false)}
        onRunClear={() => {
          const permEngine = resolvePermissionEngine(activeSession?.engine);
          void handleSendManaged(permEngine === 'agy' || permEngine === 'claude' ? '/clear' : '/new');
        }}
        onSwitchManagedMode={(nextMode) => void handleSwitchManagedModeQuick(nextMode)}
        onToast={onToast}
        sessionSettingsOpen={sessionSettingsOpen}
        editSessionMode={editSessionMode}
        editSessionModel={editSessionModel}
        savingSessionSettings={savingSessionSettings}
        onOpenSettings={openManagedSessionSettings}
        onChangeEditSessionMode={setEditSessionMode}
        onChangeEditSessionModel={setEditSessionModel}
        onSaveSessionSettings={(e) => void handleSaveSessionSettings(e)}
        onCloseSessionSettings={() => setSessionSettingsOpen(false)}
        onBack={exitConversationDetail}
        onOpenFileRef={handleOpenManagedFileRef}
        onHandoffTmux={() => {
          void (async () => {
            /* v8 ignore next -- defensive guard when managed session is still loading */
            if (!activeSession) return;
            try {
              const res = await api.handoffTmux(activeSession.id);
              onOpenTerminal({
                backend: 'tmux',
                tmuxSession: res.tmuxSession,
                cwd: res.cwd,
                label: `tmux:${res.tmuxSession}`,
              });
            } catch (err) {
              setComposerError(err instanceof Error ? err.message : '热切 tmux 失败');
            }
          })();
        }}
      />
    );
  }

  // ---------------------------------------------------------------------------
  // VIEW B: Live Herdr Agent Chat View
  // ---------------------------------------------------------------------------
  if (activeHerdrTarget) {
    const herdrConvKey = buildConversationDraftKey('herdr', activeHerdrTarget);
    const activeHerdrLoadedKey = activeHerdrPaneId
      ? `${activeHerdrPaneId}:${(activeHerdrSessionId ?? '').trim()}`
      : '';
    const historyMetaMatches = Boolean(activeHerdrLoadedKey) && herdrHistoryMeta.key === activeHerdrLoadedKey;
    const openHerdrTerminal = () =>
      onOpenTerminal({
        backend: 'herdr-agent',
        herdrTarget: activeHerdrTarget,
        cwd: activeHerdrAgent?.cwd,
        label: `Herdr · ${activeHerdrAgent?.workspaceLabel || activeHerdrTarget}`,
      });

    return (
      <HerdrChatView
        api={api}
        target={activeHerdrTarget}
        agent={activeHerdrAgent}
        items={herdrItems}
        hasMoreHistory={historyMetaMatches && herdrHistoryMeta.truncated && herdrHistoryMeta.earliestSeq > 1}
        loadingMoreHistory={historyMetaMatches && herdrHistoryMeta.loadingMore}
        onLoadMoreHistory={() => void loadMoreHerdrHistory()}
        queuedMessages={queuedHerdrMsgsByPane[activeHerdrTarget] ?? EMPTY_QUEUED_HERDR_MESSAGES}
        onRetryQueuedMessage={handleRetryQueuedHerdrMessage}
        onRemoveQueuedMessage={handleRemoveQueuedHerdrMessage}
        onRecallQueuedMessage={handleRecallQueuedHerdrMessage}
        loading={herdrLoading}
        screenText={herdrScreenText}
        notices={localNoticesByKey[herdrConvKey] ?? []}
        onDismissNotice={(noticeId) => {
          compactingPanesRef.current.delete(activeHerdrTarget);
          dismissLocalNotice(herdrConvKey, noticeId);
        }}
        currentSelectedModel={selectedModels[herdrConvKey] ?? detectedHerdrModel}
        activeCwdDirtyCount={activeCwdDirtyCount}
        scrollContainerRef={scrollContainerRef}
        stickToBottom={stickToBottom}
        onScroll={handleTimelineScroll}
        onTouchStart={handleTimelineTouchStart}
        onTouchMove={handleTimelineTouchMove}
        onTouchEnd={handleTimelineTouchEnd}
        onWheel={handleTimelineWheel}
        onScrollToBottom={handleScrollToBottom}
        promptText={promptText}
        setPromptText={setPromptText}
        attachments={attachments}
        attachmentPreviews={attachmentPreviews}
        removeAttachment={removeAttachmentAt}
        uploadingCount={uploadingCount}
        sending={sending}
        composerError={composerError}
        textareaRef={textareaRef}
        fileInputRef={fileInputRef}
        onFileChange={handleFileChange}
        onUploadFiles={(files) => void uploadFiles(files)}
        onSelectSlashCommand={(cmd) => void handleSelectSlashCommand(cmd, 'herdr')}
        onSend={() => void handleSendHerdr()}
        onInterrupt={() => void handleHerdrKeys(['esc'])}
        toolsSheetOpen={toolsSheetOpen}
        toolsSheetView={toolsSheetView}
        onOpenTools={(v = 'main') => {
          setToolsSheetView(v);
          setToolsSheetOpen(true);
        }}
        onCloseTools={() => setToolsSheetOpen(false)}
        onRunCompact={() => void handleCompactHerdr()}
        onRunClear={() => {
          const permEngine = resolvePermissionEngine(activeHerdrAgent?.agent);
          void handleClearHerdr(permEngine === 'agy' || permEngine === 'claude' ? '/clear' : '/new');
        }}
        onToast={onToast}
        modelPickerOpen={modelPickerOpen}
        switchingModelId={switchingModelId}
        customModelInput={customModelInput}
        onOpenModelPicker={() => {
          setCustomModelInput('');
          setModelPickerOpen(true);
        }}
        onChangeCustomModelInput={setCustomModelInput}
        onSelectModel={(modelId, label) => void handleSwitchHerdrModel(modelId, label)}
        onCloseModelPicker={() => setModelPickerOpen(false)}
        activeChoicePrompt={activeChoicePrompt}
        choiceModalOpen={choiceModalOpen}
        choiceSubmitting={choiceSubmitting}
        interactiveMenuActive={interactiveMenuActive}
        onReopenChoiceModal={() => setDismissedChoiceSig(null)}
        onChoiceSelectKeys={handleChoiceSelectKeys}
        onChoiceStepKey={handleChoiceStepKey}
        onRefreshChoiceScreen={async () => {
          if (activeHerdrAgent) {
            await loadHerdrTranscript(activeHerdrAgent, true, true);
          }
        }}
        onChoiceSubmitCustomText={handleChoiceSubmitCustomText}
        onChoiceCancel={() => handleChoiceSelectKeys(['esc'], '取消')}
        onChoiceDismiss={() => {
          if (activeChoicePrompt) {
            setDismissedChoiceSig(activeChoicePrompt.signature);
          }
        }}
        onChoiceOpenTerminal={() => {
          if (activeChoicePrompt) {
            setDismissedChoiceSig(activeChoicePrompt.signature);
          }
          openHerdrTerminal();
        }}
        onBack={exitConversationDetail}
        onQuickKeys={(keys) => void handleHerdrKeys(keys)}
        onOpenWorkspace={onOpenWorkspace}
        onOpenFileRef={handleOpenHerdrFileRef}
        onOpenTerminal={openHerdrTerminal}
      />
    );
  }

  // ---------------------------------------------------------------------------
  // VIEW C: Pluto Editorial Minimalist Agent List (Status / Project Grouped)
  // ---------------------------------------------------------------------------
  void onOpenServers;

  return (
    <div className="scrollbar-thin h-full overflow-y-auto bg-transparent px-4 py-4 pb-8 md:px-6 md:py-6">
      <ConversationListView
        herdrStatus={herdrStatus}
        liveAgents={liveAgents}
        searchedLiveAgents={searchedLiveAgents}
        agentGroupCounts={agentGroupCounts}
        effectiveAgentFilter={effectiveAgentFilter}
        groupedLiveAgents={groupedLiveAgents}
        projectGroupedLiveAgents={projectGroupedLiveAgents}
        agentGroupBy={agentGroupBy}
        agentSearchOpen={agentSearchOpen}
        agentQuery={agentQuery}
        collapsedGroups={collapsedGroups}
        draftMap={draftMap}
        viewedAtMap={viewedAtMap}
        sessions={sessions}
        sessionsLoading={sessionsLoading}
        filteredSessions={filteredSessions}
        groupedManagedSessions={groupedManagedSessions}
        managedOpen={managedOpen}
        sessionQuery={sessionQuery}
        confirmDeleteId={confirmDeleteId}
        onMarkAgentRead={handleMarkAgentRead}
        onToggleAgentSearch={handleToggleAgentSearch}
        onChangeAgentQuery={setAgentQuery}
        onCloseAgentSearch={handleCloseAgentSearch}
        onOpenNew={handleOpenNew}
        onOpenQuickChat={handleOpenQuickChat}
        onChangeAgentGroupBy={changeAgentGroupBy}
        onChangeAgentGroupFilter={setAgentGroupFilter}
        onToggleGroupCollapsed={toggleGroupCollapsed}
        onOpenHerdrAgent={switchHerdrAgent}
        onToggleManagedOpen={handleToggleManagedOpen}
        onChangeSessionQuery={setSessionQuery}
        onOpenImportDrawer={handleOpenImportDrawer}
        onOpenManagedSession={openManagedSession}
        onRequestDeleteSession={setConfirmDeleteId}
        onConfirmDeleteSession={handleConfirmDeleteSession}
      />

      {/* New Session Modal */}
      <NewSessionModal
        open={newModalOpen}
        serverInfo={serverInfo}
        engine={newEngine}
        cwd={newCwd}
        mode={newMode}
        title={newTitle}
        model={newModel}
        creating={creatingSession}
        workspaceSuggestions={workspaceSuggestions}
        onChangeEngine={setNewEngine}
        onChangeCwd={setNewCwd}
        onChangeMode={setNewMode}
        onChangeTitle={setNewTitle}
        onChangeModel={setNewModel}
        onOpenDirBrowser={() => setDirPickerTarget('session')}
        onSubmit={(e) => void handleCreateSession(e)}
        onClose={() => setNewModalOpen(false)}
      />

      {/* Spawn New Herdr Native Agent Modal */}
      <SpawnHerdrModal
        open={spawnHerdrOpen}
        kind={spawnKind}
        engines={serverInfo?.engines}
        cwd={spawnCwd}
        label={spawnLabel}
        spawning={spawningHerdr}
        error={spawnError}
        workspaceSuggestions={workspaceSuggestions}
        onChangeKind={setSpawnKind}
        onChangeCwd={setSpawnCwd}
        onChangeLabel={setSpawnLabel}
        onOpenDirBrowser={() => setDirPickerTarget('spawn')}
        onSubmit={(e) => void handleSpawnHerdrAgent(e)}
        onClose={() => setSpawnHerdrOpen(false)}
      />

      {/* Full Sketch-Paper Directory Picker Sheet */}
      <DirectoryPickerSheet
        api={api}
        open={dirPickerTarget !== null}
        visible={visible}
        value={dirPickerTarget === 'session' ? newCwd : spawnCwd}
        browseRoot={serverInfo?.allowedRoot || serverInfo?.defaultCwd || ''}
        suggestions={workspaceSuggestions}
        onSelect={(nextPath) => {
          if (dirPickerTarget === 'session') {
            setNewCwd(nextPath);
          } else {
            setSpawnCwd(nextPath);
          }
          setRecentWorkspaces(recordRecentWorkspace(nextPath));
        }}
        onClose={() => setDirPickerTarget(null)}
      />

      {/* Import Native Sessions Drawer */}
      <ImportNativeSessionsModal
        open={importOpen}
        loading={nativeLoading}
        query={nativeQuery}
        filter={nativeFilter}
        entries={filteredNative}
        importingId={importingId}
        onChangeQuery={setNativeQuery}
        onChangeFilter={setNativeFilter}
        onImport={(entry) => void handleImportNative(entry)}
        onClose={() => setImportOpen(false)}
      />

      {/* Disposable Pure-Chat Modal */}
      <QuickChatModal open={quickChatOpen} visible={visible} api={api} onClose={handleCloseQuickChat} />
    </div>
  );
}
