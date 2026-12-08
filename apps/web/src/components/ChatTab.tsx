import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentEngine,
  AgentMode,
  AttachmentRef,
  ChatEvent,
  ChatSession,
  ChatWsServerMsg,
  HerdrAgentInfo,
  HerdrStatus,
  NativeSessionEntry,
  ServerInfo,
} from '@pocket-deck/shared';
import { useAndroidBack } from '../lib/android-bridge';
import type { PocketDeckApi } from '../lib/api';
import {
  appendEventsToTimeline,
  buildChatTimelineState,
  reduceChatEvents,
  type ChatTimelineState,
} from '../lib/chat-reducer';
import {
  classifyHerdrAgentGroup,
  computeViewedTimestamp,
  countHerdrAgentGroups,
  countUnreadDoneAgents,
  groupHerdrAgents,
  groupHerdrAgentsByProject,
  groupManagedSessions,
  isGroupCollapsedByDefault,
  type ConversationGroupId,
} from '../lib/agent-groups';
import { detectAgentChoicePrompt, hasPendingQuestionTool } from '../lib/agent-choice';
import {
  getModelPresetsForEngine,
  isInteractiveSlashPrompt,
  type SlashCommandDef,
} from '../lib/slash-commands';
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
  type AgentGroupByMode,
} from '../lib/drafts';
import { sanitizeDisplayText } from '../lib/timeline-groups';
import {
  buildWorkspaceSuggestions,
  loadRecentWorkspaces,
  pruneStaleRecentWorkspaces,
  recordRecentWorkspace,
} from '../lib/workspace-picker';
import { notifyAgentEvent, triggerHaptic } from '../lib/notifications';
import { DirectoryPickerSheet } from './DirectoryPicker';
import type { TerminalAttachTarget } from './TerminalTab';
import { ImportNativeSessionsModal, NewSessionModal, SpawnHerdrModal } from './chat/ChatModals';
import { ConversationListView } from './chat/ConversationListView';
import { HerdrChatView } from './chat/HerdrChatView';
import { ManagedChatView } from './chat/ManagedChatView';
import {
  formatShortClock,
  loadSelectedModels,
  saveSelectedModels,
  type LocalConversationNotice,
  type StoredModelSelection,
} from './chat/types';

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
  onOpenServers?: () => void;
  onToast?: (text: string, tone?: 'ok' | 'warn' | 'info') => void;
  onRefreshHerdr: () => Promise<void>;
  onOpenTerminal: (target: TerminalAttachTarget) => void;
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
  onOpenServers,
  onToast,
  onRefreshHerdr,
  onOpenTerminal,
}: ChatTabProps) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Active view: either managed session, live Herdr agent, or list
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeHerdrTarget, setActiveHerdrTarget] = useState<string | null>(null);

  // Managed session chat state
  const [activeSession, setActiveSession] = useState<ChatSession | null>(null);
  const [timeline, setTimeline] = useState<ChatTimelineState>(() => buildChatTimelineState([]));
  const [wsState, setWsState] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const lastSeqRef = useRef(0);

  // Live Herdr chat state
  const [herdrEvents, setHerdrEvents] = useState<ChatEvent[]>([]);
  const [herdrScreenText, setHerdrScreenText] = useState<string>('');
  const [herdrLoading, setHerdrLoading] = useState(false);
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
  const [customModelInput, setCustomModelInput] = useState('');
  const [switchingModelId, setSwitchingModelId] = useState<string | null>(null);
  const [selectedModels, setSelectedModels] = useState<Record<string, StoredModelSelection>>(() =>
    loadSelectedModels(),
  );
  const [localNoticesByKey, setLocalNoticesByKey] = useState<Record<string, LocalConversationNotice[]>>({});

  const pushLocalNotice = useCallback(
    (convKey: string, kind: LocalConversationNotice['kind'], text: string) => {
      const notice: LocalConversationNotice = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind,
        text,
        timeLabel: formatShortClock(),
      };
      setLocalNoticesByKey((prev) => ({
        ...prev,
        [convKey]: [...(prev[convKey] ?? []).slice(-9), notice],
      }));
    },
    [],
  );

  const recordSelectedModel = useCallback((convKey: string, id: string, label: string) => {
    setSelectedModels((prev) => {
      const next = { ...prev, [convKey]: { id, label } };
      saveSelectedModels(next);
      return next;
    });
  }, []);
  const herdrLastSeqRef = useRef(0);
  const herdrLoadedKeyRef = useRef('');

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
  const [spawnKind, setSpawnKind] = useState<'agy' | 'claude' | 'codex' | 'opencode'>('agy');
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
  const [blockedPreviews, setBlockedPreviews] = useState<Record<string, string>>({});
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
  const [attachmentPreviews, setAttachmentPreviews] = useState<Record<string, string>>({});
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
  const lastUpwardIntentAtRef = useRef(0);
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
  const [nativeSessions, setNativeSessions] = useState<NativeSessionEntry[]>([]);
  const [nativeLoading, setNativeLoading] = useState(false);
  const [nativeFilter, setNativeFilter] = useState<'all' | 'agy' | 'claude' | 'codex'>('all');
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

  useEffect(() => {
    setActiveSessionId(null);
    setActiveHerdrTarget(null);
    setPromptTextState('');
    setAgentSearchOpen(false);
    setAgentQuery('');
    setAgentGroupFilter('all');
    setDirPickerTarget(null);
    setBlockedPreviews({});
    setActiveCwdDirtyCount(null);
    void loadSessions();
  }, [loadSessions]);

  // Default new session engine & cwd when serverInfo loads
  useEffect(() => {
    if (!newCwd) {
      setNewCwd(activeCwd || serverInfo?.defaultCwd || '');
    }
    if (!spawnCwd) {
      setSpawnCwd(activeCwd || serverInfo?.defaultCwd || '');
    }
    if (serverInfo?.engines) {
      const firstAvail =
        serverInfo.engines.find((e) => e.available && e.id !== 'shell') ??
        serverInfo.engines.find((e) => e.available);
      if (firstAvail) {
        setNewEngine(firstAvail.id);
      }
    }
  }, [serverInfo, activeCwd, newCwd, spawnCwd]);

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
    setActiveSession(sessions.find((s) => s.id === activeSessionId) ?? null);
    setWsState('connecting');

    const connect = () => {
      if (cancelled) return;
      const url = api.buildWsUrl('/ws/chat', {
        sessionId: activeSessionId,
        afterSeq: lastSeqRef.current,
      });
      ws = new WebSocket(url);

      ws.onopen = () => {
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
              void notifyAgentEvent({
                title: kind === 'error' ? `${msg.session.title} 出错` : `${msg.session.title} 已完成`,
                body: msg.event.payload.error || msg.session.lastPreview || '点击查看结果',
                kind,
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
  }, [api, activeSessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeHerdrAgent: HerdrAgentInfo | undefined = useMemo(
    () => herdrStatus?.agents.find((a) => a.paneId === activeHerdrTarget),
    [herdrStatus?.agents, activeHerdrTarget],
  );
  const herdrAgentsRef = useRef<HerdrAgentInfo[]>(herdrStatus?.agents ?? []);
  herdrAgentsRef.current = herdrStatus?.agents ?? [];

  // Android back gesture: only active when ChatTab is visible
  useAndroidBack(visible && Boolean(activeSessionId || activeHerdrTarget), () => {
    if (activeHerdrTarget) {
      const agent = herdrAgentsRef.current.find((a) => a.paneId === activeHerdrTarget);
      setViewedAtMap((prev) =>
        markConversationViewed(prev, `herdr:${activeHerdrTarget}`, computeViewedTimestamp(agent)),
      );
    }
    setActiveSessionId(null);
    setActiveHerdrTarget(null);
  });
  useAndroidBack(visible && !activeSessionId && !activeHerdrTarget && agentSearchOpen, () => {
    setAgentSearchOpen(false);
    setAgentQuery('');
  });
  useAndroidBack(visible && newModalOpen && !dirPickerTarget, () => setNewModalOpen(false));
  useAndroidBack(visible && spawnHerdrOpen && !dirPickerTarget, () => setSpawnHerdrOpen(false));
  useAndroidBack(visible && importOpen, () => setImportOpen(false));

  const switchHerdrAgent = useCallback((paneId: string) => {
    const draftKey = buildConversationDraftKey('herdr', paneId);
    const agent = herdrAgentsRef.current.find((a) => a.paneId === paneId);
    setActiveSessionId(null);
    setActiveHerdrTarget(paneId);
    setPromptTextState(draftMapRef.current[draftKey] ?? '');
    setViewedAtMap((prev) => markConversationViewed(prev, draftKey, computeViewedTimestamp(agent)));
    setHerdrEvents([]);
    setHerdrScreenText('');
    setDismissedChoiceSig(null);
    clearInteractiveMenuWindow();
    setComposerError(null);
    setStick(true);
    prevScrollSigRef.current = '';
    lastScrollTopRef.current = 0;
    herdrLastSeqRef.current = 0;
    herdrLoadedKeyRef.current = '';
  }, []);

  const openManagedSession = useCallback((sessionId: string) => {
    const draftKey = buildConversationDraftKey('session', sessionId);
    setActiveHerdrTarget(null);
    setActiveSessionId(sessionId);
    setPromptTextState(draftMapRef.current[draftKey] ?? '');
    setStick(true);
    prevScrollSigRef.current = '';
    lastScrollTopRef.current = 0;
  }, []);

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
      if (!quiet) setHerdrLoading(true);
      const loadKey = `${agent.paneId}:${agent.nativeSessionId ?? ''}`;
      const isSameTarget = !forceFull && herdrLoadedKeyRef.current === loadKey;
      const sinceSeq = isSameTarget ? herdrLastSeqRef.current : 0;
      try {
        const [res, screenRes] = await Promise.all([
          api.getHerdrTranscript(agent.paneId, {
            engine: agent.agent,
            nativeSessionId: agent.nativeSessionId,
            afterSeq: sinceSeq,
          }),
          fetchScreen
            ? api.getHerdrScreen(agent.paneId, 44, 'visible').catch(() => null)
            : Promise.resolve(null),
        ]);
        const incoming = res.events ?? [];
        herdrLoadedKeyRef.current = loadKey;
        if (sinceSeq === 0) {
          herdrLastSeqRef.current = incoming[incoming.length - 1]?.seq ?? 0;
          setHerdrEvents(incoming);
        } else if (incoming.length > 0) {
          const maxSeq = incoming[incoming.length - 1]?.seq ?? sinceSeq;
          if (maxSeq > herdrLastSeqRef.current) {
            herdrLastSeqRef.current = maxSeq;
          }
          setHerdrEvents((prev) => {
            const seen = new Set(prev.map((e) => e.seq));
            const fresh = incoming.filter((e) => !seen.has(e.seq));
            return fresh.length > 0 ? [...prev, ...fresh] : prev;
          });
        }
        if (screenRes?.ok) {
          setHerdrScreenText(screenRes.text || '');
        }
      } catch {
        // ignore transient polling errors
      } finally {
        if (!quiet) setHerdrLoading(false);
      }
    },
    [api],
  );

  const herdrItems = useMemo(() => reduceChatEvents(herdrEvents), [herdrEvents]);
  const pendingQuestionTool = useMemo(() => hasPendingQuestionTool(herdrItems), [herdrItems]);
  const shouldFetchHerdrScreen =
    activeHerdrAgent?.agentStatus === 'blocked' || pendingQuestionTool || interactiveMenuActive;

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

  useAndroidBack(visible && sessionSettingsOpen, () => setSessionSettingsOpen(false));
  useAndroidBack(visible && modelPickerOpen, () => setModelPickerOpen(false));
  useAndroidBack(choiceModalOpen, () => {
    if (activeChoicePrompt) {
      setDismissedChoiceSig(activeChoicePrompt.signature);
    }
  });

  // Adaptive visibility-aware polling: paused when tab is hidden or screen locked, instant resume when visible
  useEffect(() => {
    if (!visible || !activeHerdrTarget || !activeHerdrAgent) return;
    void loadHerdrTranscript(activeHerdrAgent, false, shouldFetchHerdrScreen);
    const isBusy =
      activeHerdrAgent.agentStatus === 'working' ||
      activeHerdrAgent.agentStatus === 'blocked' ||
      pendingQuestionTool ||
      interactiveMenuActive;
    const intervalMs = isBusy ? 1800 : 4000;

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadHerdrTranscript(activeHerdrAgent, true, shouldFetchHerdrScreen);
      void onRefreshHerdr();
    }, intervalMs);

    const onResume = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadHerdrTranscript(activeHerdrAgent, true, shouldFetchHerdrScreen);
      void onRefreshHerdr();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('online', onResume);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('online', onResume);
    };
  }, [
    visible,
    activeHerdrTarget,
    activeHerdrAgent?.paneId,
    activeHerdrAgent?.nativeSessionId,
    activeHerdrAgent?.agentStatus,
    shouldFetchHerdrScreen,
    pendingQuestionTool,
    loadHerdrTranscript,
    onRefreshHerdr,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const scrollSig = `${timeline.events.length}:${timeline.lastSeq}:${herdrEvents.length}:${herdrEvents[herdrEvents.length - 1]?.seq ?? 0}:${activeNoticeCount}`;
  useEffect(() => {
    if (prevScrollSigRef.current === scrollSig) return;
    prevScrollSigRef.current = scrollSig;
    if (!stickToBottomRef.current || userDraggingScrollRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, [scrollSig]);

  const isTimelineScrollable = (): boolean => {
    const el = scrollContainerRef.current;
    return Boolean(el && el.scrollHeight - el.clientHeight > 24);
  };

  const handleTimelineTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isTimelineScrollable()) return;
    userDraggingScrollRef.current = true;
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTimelineTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isTimelineScrollable()) return;
    const startY = touchStartYRef.current;
    const curY = e.touches[0]?.clientY;
    // Finger moving downward means scrolling UP toward earlier history -> release auto-stick via ref
    // (avoid triggering a synchronous React re-render mid-touch drag!)
    if (startY !== null && curY !== undefined && curY - startY > 6) {
      lastUpwardIntentAtRef.current = Date.now();
      stickToBottomRef.current = false;
    }
  };

  const handleTimelineTouchEnd = () => {
    userDraggingScrollRef.current = false;
    touchStartYRef.current = null;
    if (!isTimelineScrollable()) {
      if (!stickToBottomRef.current || !stickToBottom) {
        setStick(true);
      }
      return;
    }
    if (!stickToBottomRef.current && stickToBottom) {
      setStickToBottom(false);
    }
  };

  const handleTimelineWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isTimelineScrollable()) return;
    if (e.deltaY < 0) {
      lastUpwardIntentAtRef.current = Date.now();
      if (stickToBottomRef.current) setStick(false);
    }
  };

  const handleTimelineScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (el.scrollHeight - el.clientHeight <= 24) {
      if (!stickToBottomRef.current || !stickToBottom) {
        setStick(true);
      }
      return;
    }
    const currentTop = el.scrollTop;
    const scrollingUp = currentTop < lastScrollTopRef.current - 2;
    const scrollingDown = currentTop > lastScrollTopRef.current + 2;
    lastScrollTopRef.current = currentTop;
    const distFromBottom = el.scrollHeight - currentTop - el.clientHeight;
    if (scrollingUp && distFromBottom > 8) {
      lastUpwardIntentAtRef.current = Date.now();
      if (stickToBottomRef.current) setStick(false);
      return;
    }
    if (
      !userDraggingScrollRef.current &&
      scrollingDown &&
      distFromBottom < 12 &&
      Date.now() - lastUpwardIntentAtRef.current > 700
    ) {
      if (!stickToBottomRef.current) setStick(true);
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
            const objUrl = URL.createObjectURL(file);
            setAttachmentPreviews((prev) => ({ ...prev, [ref.path]: objUrl }));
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
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    void uploadFiles(files);
  };

  const clearAttachmentsWithUrls = useCallback(() => {
    setAttachmentPreviews((prev) => {
      for (const url of Object.values(prev)) URL.revokeObjectURL(url);
      return {};
    });
    setAttachments([]);
  }, []);

  const removeAttachmentAt = useCallback((idx: number) => {
    setAttachments((prev) => {
      const target = prev[idx];
      if (target) {
        setAttachmentPreviews((p) => {
          if (p[target.path]) {
            URL.revokeObjectURL(p[target.path]!);
            const next = { ...p };
            delete next[target.path];
            return next;
          }
          return p;
        });
      }
      return prev.filter((_, i) => i !== idx);
    });
  }, []);

  const openManagedSessionSettings = useCallback((session: ChatSession) => {
    setEditSessionMode(session.mode);
    setEditSessionModel(session.model ?? '');
    setSessionSettingsOpen(true);
  }, []);

  const handleSaveSessionSettings = async (e: React.FormEvent) => {
    e.preventDefault();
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
    if (!activeSession || sending) return;
    const text = (overrideText !== undefined ? overrideText : promptText).trim();
    if (!text && attachments.length === 0) return;

    // Intercept local settings slash commands for managed sessions
    if (attachments.length === 0 && /^\/(?:settings|setting|config|model|permissions)\b/i.test(text)) {
      setPromptText('');
      openManagedSessionSettings(activeSession);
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
      setStick(true);
      await triggerHaptic('light');
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleSwitchHerdrModel = async (slug: string, displayLabel?: string) => {
    if (!activeHerdrAgent || switchingModelId) return;
    const cleanSlug = slug.trim().split(/\s+/)[0] ?? '';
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
        const resolvedLabel = displayLabel || cleanSlug;
        const convKey = buildConversationDraftKey('herdr', activeHerdrAgent.paneId);
        recordSelectedModel(convKey, cleanSlug, resolvedLabel);
        pushLocalNotice(convKey, 'model', `已切换模型 → ${resolvedLabel}`);
        clearInteractiveMenuWindow();
        setModelPickerOpen(false);
        setCustomModelInput('');
        setStick(true);
        onToast?.(`已切换模型：${resolvedLabel}`, 'ok');
        setTimeout(() => {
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

  const handleCompactHerdr = async () => {
    if (!activeHerdrAgent || sending) return;
    setSending(true);
    setComposerError(null);
    try {
      await triggerHaptic('light');
      const res = await api.sendHerdrPrompt(activeHerdrAgent.paneId, { text: '/compact' });
      if (!res.ok) {
        setComposerError(res.error || '执行 /compact 失败');
      } else {
        setPromptText('');
        clearInteractiveMenuWindow();
        const convKey = buildConversationDraftKey('herdr', activeHerdrAgent.paneId);
        pushLocalNotice(convKey, 'compact', '已在后台执行上下文压缩 (/compact)');
        setStick(true);
        onToast?.('已在后台触发上下文压缩 (/compact)', 'ok');
        setTimeout(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, false);
          void onRefreshHerdr();
        }, 600);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '执行 /compact 失败');
    } finally {
      setSending(false);
    }
  };

  const handleSendHerdr = async (overrideText?: string) => {
    if (!activeHerdrAgent || sending) return;
    const text = (overrideText !== undefined ? overrideText : promptText).trim();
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

    const expectsInteractiveMenu = attachments.length === 0 && isInteractiveSlashPrompt(text);

    setSending(true);
    setComposerError(null);
    try {
      const res = await api.sendHerdrPrompt(activeHerdrAgent.paneId, {
        text: text || '请查看附件内容',
        attachments: attachments.length > 0 ? attachments : undefined,
      });
      if (!res.ok) {
        setComposerError(res.error || '发送至 Herdr Agent 失败');
      } else {
        setPromptText('');
        clearAttachmentsWithUrls();
        setStick(true);
        await triggerHaptic('light');
        if (expectsInteractiveMenu) {
          const cmdName = text.split(/\s+/)[0] || '/settings';
          setHerdrScreenText('');
          setDismissedChoiceSig(null);
          armInteractiveMenuWindow(45000, cmdName);
          onToast?.(`已打开 ${cmdName}，正在读取选项…`, 'info');
          setTimeout(() => {
            void loadHerdrTranscript(activeHerdrAgent, true, true);
            void onRefreshHerdr();
          }, 300);
          setTimeout(() => {
            void loadHerdrTranscript(activeHerdrAgent, true, true);
            void onRefreshHerdr();
          }, 850);
          setTimeout(() => {
            void loadHerdrTranscript(activeHerdrAgent, true, true);
            void onRefreshHerdr();
          }, 1500);
        } else {
          clearInteractiveMenuWindow();
          if (/^\/model\s+\S+/i.test(text)) {
            const targetModel = text.replace(/^\/model\s+/i, '').trim();
            const presetMatch = getModelPresetsForEngine(activeHerdrAgent.agent).find(
              (p) => p.id.toLowerCase() === targetModel.toLowerCase(),
            );
            const resolvedLabel = presetMatch
              ? presetMatch.tier
                ? `${presetMatch.label} (${presetMatch.tier})`
                : presetMatch.label
              : targetModel;
            const convKey = buildConversationDraftKey('herdr', activeHerdrAgent.paneId);
            recordSelectedModel(convKey, targetModel, resolvedLabel);
            pushLocalNotice(convKey, 'model', `已切换模型 → ${resolvedLabel}`);
            onToast?.(`已切换模型：${resolvedLabel}`, 'ok');
          } else {
            onToast?.(`已发送至 ${activeHerdrAgent.workspaceLabel || activeHerdrAgent.paneId}`, 'ok');
          }
          setTimeout(() => {
            void loadHerdrTranscript(activeHerdrAgent, true, shouldFetchHerdrScreen);
            void onRefreshHerdr();
          }, 400);
        }
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleSelectSlashCommand = async (cmd: SlashCommandDef, mode: 'managed' | 'herdr') => {
    if (mode === 'managed' && activeSession) {
      if (cmd.managedAction === 'open_settings' || cmd.directAction === 'open_model_picker') {
        setPromptText('');
        openManagedSessionSettings(activeSession);
        return;
      }
      if (cmd.managedAction === 'mode_plan') {
        setPromptText('');
        try {
          const updated = await api.updateSession(activeSession.id, { mode: 'plan' });
          setActiveSession(updated);
          setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
          onToast?.('已切换为 Plan 规划模式', 'ok');
        } catch {
          // ignore
        }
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
      if (cmd.directAction === 'run_compact') {
        await handleCompactHerdr();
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
        setTimeout(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 350);
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : '按键发送失败');
    }
  };

  const handleChoiceStepKey = async (keys: string[]) => {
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
        setTimeout(() => {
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
        setTimeout(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 280);
        setTimeout(() => {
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
    if (!activeHerdrAgent || choiceSubmitting) return;
    const clean = text.trim();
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
        setTimeout(() => {
          void loadHerdrTranscript(activeHerdrAgent, true, true);
          void onRefreshHerdr();
        }, 320);
        setTimeout(() => {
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

  const openImportDrawer = async () => {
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
  };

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
  const groupedLiveAgents = useMemo(
    () => groupHerdrAgents(searchedLiveAgents, effectiveAgentFilter, viewedAtMap),
    [searchedLiveAgents, effectiveAgentFilter, viewedAtMap],
  );
  const projectGroupedLiveAgents = useMemo(
    () => groupHerdrAgentsByProject(searchedLiveAgents, effectiveAgentFilter, viewedAtMap),
    [searchedLiveAgents, effectiveAgentFilter, viewedAtMap],
  );
  const unreadDoneCount = useMemo(
    () => countUnreadDoneAgents(liveAgents, viewedAtMap),
    [liveAgents, viewedAtMap],
  );
  const unreviewedDoneCount = useMemo(
    () =>
      liveAgents.filter((a) => classifyHerdrAgentGroup(a, viewedAtMap[`herdr:${a.paneId}`]) === 'done')
        .length,
    [liveAgents, viewedAtMap],
  );

  const blockedPaneSig = useMemo(
    () =>
      liveAgents
        .filter((a) => a.agentStatus === 'blocked')
        .slice(0, 3)
        .map((a) => `${a.paneId}@${a.lastActivityAt ?? ''}`)
        .join('|'),
    [liveAgents],
  );

  // Lazily load compact live approval context for blocked agents in View C (strictly gated by visible)
  useEffect(() => {
    if (!visible || activeSessionId || activeHerdrTarget) return;
    if (!blockedPaneSig) {
      setBlockedPreviews({});
      return;
    }
    const blockedIds = blockedPaneSig
      .split('|')
      .map((s) => s.split('@')[0] ?? '')
      .filter(Boolean);
    if (blockedIds.length === 0) return;

    let cancelled = false;
    void Promise.all(
      blockedIds.map(async (paneId) => {
        try {
          const res = await api.getHerdrScreen(paneId, 14, 'visible');
          if (!res.ok || !res.text) return [paneId, ''] as const;
          const lines = sanitizeDisplayText(res.text)
            .split('\n')
            .map((l) => l.replace(/[│┃┌┐└┘├┤┬┴┼╭╮╰╯]+/g, ' ').trim())
            .filter((l) => l && !/^[-=_~─═━·•* ]+$/.test(l))
            .slice(-3);
          return [paneId, lines.join('\n')] as const;
        } catch {
          return [paneId, ''] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const [paneId, text] of entries) {
        if (text) next[paneId] = text;
      }
      setBlockedPreviews(next);
    });

    return () => {
      cancelled = true;
    };
  }, [api, visible, activeSessionId, activeHerdrTarget, blockedPaneSig]);

  // Fetch lightweight dirty file count for View B direct Git/Diff button (strictly gated by visible)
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

  // ---------------------------------------------------------------------------
  // VIEW A: Managed Session Chat View
  // ---------------------------------------------------------------------------
  if (activeSessionId) {
    return (
      <ManagedChatView
        session={activeSession}
        wsState={wsState}
        timelineItems={timeline.items}
        notices={localNoticesByKey[buildConversationDraftKey('session', activeSessionId)] ?? []}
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
        sessionSettingsOpen={sessionSettingsOpen}
        editSessionMode={editSessionMode}
        editSessionModel={editSessionModel}
        savingSessionSettings={savingSessionSettings}
        onOpenSettings={openManagedSessionSettings}
        onChangeEditSessionMode={setEditSessionMode}
        onChangeEditSessionModel={setEditSessionModel}
        onSaveSessionSettings={(e) => void handleSaveSessionSettings(e)}
        onCloseSessionSettings={() => setSessionSettingsOpen(false)}
        onBack={() => {
          setActiveSessionId(null);
          void loadSessions();
        }}
        onHandoffTmux={() => {
          void (async () => {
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
    const openHerdrTerminal = () =>
      onOpenTerminal({
        backend: 'herdr-agent',
        herdrTarget: activeHerdrTarget,
        cwd: activeHerdrAgent?.cwd,
        label: `Herdr · ${activeHerdrAgent?.workspaceLabel || activeHerdrTarget}`,
      });

    return (
      <HerdrChatView
        target={activeHerdrTarget}
        agent={activeHerdrAgent}
        items={herdrItems}
        loading={herdrLoading}
        notices={localNoticesByKey[herdrConvKey] ?? []}
        currentSelectedModel={selectedModels[herdrConvKey]}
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
        onBack={() => {
          setViewedAtMap((prev) =>
            markConversationViewed(
              prev,
              `herdr:${activeHerdrTarget}`,
              computeViewedTimestamp(activeHerdrAgent),
            ),
          );
          setActiveHerdrTarget(null);
          setHerdrEvents([]);
          setHerdrScreenText('');
          setDismissedChoiceSig(null);
          clearInteractiveMenuWindow();
        }}
        onOpenWorkspace={onOpenWorkspace}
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
        unreadDoneCount={unreadDoneCount}
        unreviewedDoneCount={unreviewedDoneCount}
        agentGroupBy={agentGroupBy}
        agentSearchOpen={agentSearchOpen}
        agentQuery={agentQuery}
        collapsedGroups={collapsedGroups}
        draftMap={draftMap}
        viewedAtMap={viewedAtMap}
        blockedPreviews={blockedPreviews}
        sessions={sessions}
        sessionsLoading={sessionsLoading}
        filteredSessions={filteredSessions}
        groupedManagedSessions={groupedManagedSessions}
        managedOpen={managedOpen}
        sessionQuery={sessionQuery}
        confirmDeleteId={confirmDeleteId}
        onMarkAllDoneRead={() => {
          const doneAgents = liveAgents.filter((a) => a.agentStatus === 'done');
          const maxTs = doneAgents.reduce(
            (acc, agent) => Math.max(acc, computeViewedTimestamp(agent)),
            Date.now(),
          );
          const doneKeys = doneAgents.map((a) => buildConversationDraftKey('herdr', a.paneId));
          setViewedAtMap((prev) => markManyConversationsViewed(prev, doneKeys, maxTs));
          onToast?.('已全部移至「已阅」', 'info');
        }}
        onMarkAgentRead={(agent) => {
          const key = buildConversationDraftKey('herdr', agent.paneId);
          setViewedAtMap((prev) => markConversationViewed(prev, key, computeViewedTimestamp(agent)));
          void triggerHaptic('light');
        }}
        onToggleAgentSearch={() => {
          setAgentSearchOpen((v) => {
            if (v) setAgentQuery('');
            return !v;
          });
        }}
        onChangeAgentQuery={setAgentQuery}
        onCloseAgentSearch={() => {
          setAgentSearchOpen(false);
          setAgentQuery('');
        }}
        onRefreshHerdr={() => void onRefreshHerdr()}
        onOpenNew={() => {
          if (herdrStatus?.running) {
            setSpawnError(null);
            setSpawnHerdrOpen(true);
          } else {
            setNewModalOpen(true);
          }
        }}
        onChangeAgentGroupBy={changeAgentGroupBy}
        onChangeAgentGroupFilter={setAgentGroupFilter}
        onToggleGroupCollapsed={toggleGroupCollapsed}
        onOpenHerdrAgent={switchHerdrAgent}
        onSendBlockedQuickKey={(paneId, keys, label) => {
          void (async () => {
            await triggerHaptic('medium');
            const res = await api.sendHerdrKeys(paneId, keys);
            if (res.ok) {
              onToast?.(`已发送 ${label}`, 'ok');
            } else {
              onToast?.(res.error || '发送失败', 'warn');
            }
            setTimeout(() => void onRefreshHerdr(), 400);
          })();
        }}
        onToggleManagedOpen={() => setManagedOpen((v) => !v)}
        onChangeSessionQuery={setSessionQuery}
        onOpenImportDrawer={() => void openImportDrawer()}
        onOpenManagedSession={openManagedSession}
        onRequestDeleteSession={setConfirmDeleteId}
        onConfirmDeleteSession={(sessionId) => {
          void (async () => {
            await api.deleteSession(sessionId);
            setSessions((prev) => prev.filter((item) => item.id !== sessionId));
            setConfirmDeleteId(null);
          })();
        }}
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
    </div>
  );
}
