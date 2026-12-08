import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Network } from '@capacitor/network';
import {
  AlertTriangle,
  BarChart3,
  ExternalLink,
  FolderGit2,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Moon,
  Server,
  Sun,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import type { HerdrAgentInfo, HerdrStatus, ServerInfo, ServerProfile } from '@pocket-deck/shared';
import { useAndroidBack } from './lib/android-bridge';
import { useBrowserFullscreen } from './lib/fullscreen';
import { DEMO_SERVER_PROFILE, isDemoMode } from './lib/demo-mode';
import { PocketDeckApi, detectSameOriginBaseUrl, parsePairingUri, probeHealth } from './lib/api';
import { notifyAgentEvent } from './lib/notifications';
import {
  evaluateHerdrNotificationEvents,
  evaluateSystemHealthAlerts,
  type TrackedAgentSnapshot,
} from './lib/notify-rules';
import { forceReloadWebApp } from './lib/pwa-update';
import { diagnoseConnectionError, type ConnectionDiagnosis } from './lib/connection-help';
import { applyTheme, loadThemePref, resolveTheme, type ResolvedTheme, type ThemePref } from './lib/theme';
import {
  getServerDisplayName,
  isMachineIpLike,
  loadActiveServerId,
  loadLocalNotifyPrefs,
  loadSelectedCwd,
  loadServers,
  removeServer,
  renameServer,
  saveActiveServerId,
  saveSelectedCwd,
  upsertServer,
} from './lib/storage';
import { isStaleWorkspacePath, pruneStaleRecentWorkspaces } from './lib/workspace-picker';
import { ChatTab } from './components/ChatTab';
import { PairingSheet } from './components/PairingSheet';
import { ServersTab } from './components/ServersTab';
import type { TerminalAttachTarget } from './components/TerminalTab';
import { UsageTab } from './components/UsageTab';
import { WorkspaceTab } from './components/WorkspaceTab';

const LazyTerminalTab = lazy(() =>
  import('./components/TerminalTab').then((m) => ({ default: m.TerminalTab })),
);

type MainTab = 'chat' | 'terminal' | 'workspace' | 'usage' | 'servers';

export function App() {
  const demoMode = useMemo(() => isDemoMode(), []);
  const [demoBannerDismissed, setDemoBannerDismissed] = useState(false);
  const [servers, setServers] = useState<ServerProfile[]>(() => {
    const loaded = loadServers();
    if (!demoMode) return loaded;
    if (loaded.some((s) => s.id === DEMO_SERVER_PROFILE.id)) return loaded;
    return [DEMO_SERVER_PROFILE, ...loaded];
  });
  const [activeServerId, setActiveServerId] = useState<string | null>(() => {
    if (demoMode) return DEMO_SERVER_PROFILE.id;
    return loadActiveServerId();
  });
  const [sameOriginUrl, setSameOriginUrl] = useState<string | null>(() => detectSameOriginBaseUrl());
  const [queryPair, setQueryPair] = useState<{ baseUrl: string; token: string; name?: string } | null>(null);
  const [themePref, setThemePref] = useState<ThemePref>(() => loadThemePref());
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => resolveTheme(loadThemePref()));
  const { supported: fullscreenSupported, isFullscreen, toggle: toggleFullscreen } = useBrowserFullscreen();

  useEffect(() => {
    setResolvedTheme(applyTheme(themePref));
    if (themePref !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolvedTheme(applyTheme('system'));
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [themePref]);

  const toggleThemeQuick = useCallback(() => {
    setThemePref((cur) => {
      const currentResolved = resolveTheme(cur);
      return currentResolved === 'dark' ? 'light' : 'dark';
    });
  }, []);

  const [activeTab, setActiveTab] = useState<MainTab>('chat');
  const [chatInDetail, setChatInDetail] = useState(false);
  const [workspaceInDetail, setWorkspaceInDetail] = useState(false);
  const lastNonTerminalTabRef = useRef<MainTab>('chat');
  if (activeTab !== 'terminal') {
    lastNonTerminalTabRef.current = activeTab;
  }
  const handleExitTerminal = useCallback(() => {
    setActiveTab(lastNonTerminalTabRef.current || 'chat');
  }, []);
  useAndroidBack(activeTab !== 'chat' && activeTab !== 'terminal', () => setActiveTab('chat'));
  const [focusAliasSeq, setFocusAliasSeq] = useState(0);

  // Hide bottom tab bar and sync #root height to visualViewport when virtual keyboard opens
  // in mobile web browsers / standalone PWAs (Android APK drives data-ime-open natively).
  useEffect(() => {
    if (typeof window === 'undefined' || window.PocketDeckAndroid || !window.visualViewport) return;
    const vv = window.visualViewport;
    let maxHeight = window.innerHeight;
    const onResize = () => {
      maxHeight = Math.max(maxHeight, window.innerHeight);
      const imeOpen = maxHeight - vv.height > 150;
      document.documentElement.dataset.imeOpen = imeOpen ? '1' : '0';
      const rootEl = document.getElementById('root');
      if (rootEl) {
        if (imeOpen && vv.height < window.innerHeight - 20) {
          rootEl.style.height = `${Math.round(vv.height)}px`;
        } else {
          rootEl.style.height = '';
        }
      }
      if (window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    };
    vv.addEventListener('resize', onResize);
    return () => {
      vv.removeEventListener('resize', onResize);
      delete document.documentElement.dataset.imeOpen;
      const rootEl = document.getElementById('root');
      if (rootEl) rootEl.style.height = '';
    };
  }, []);
  const [swUpdateReady, setSwUpdateReady] = useState(false);

  useEffect(() => {
    const onSwUpdated = () => setSwUpdateReady(true);
    window.addEventListener('pocketdeck:sw-updated', onSwUpdated);
    return () => window.removeEventListener('pocketdeck:sw-updated', onSwUpdated);
  }, []);

  // Clicking an Edge PWA system notification focuses the app and deep-links straight to the agent
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; agentTarget?: string } | null;
      if (data?.type === 'pocketdeck:open-agent' && data.agentTarget) {
        setPendingAgentTarget(data.agentTarget);
        setActiveTab('chat');
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, []);

  const [terminalMounted, setTerminalMounted] = useState(false);
  const [pendingTerminalTarget, setPendingTerminalTarget] = useState<TerminalAttachTarget | null>(null);
  const [pendingAgentTarget, setPendingAgentTarget] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('agent')?.trim() || null;
  });
  const [pendingPromptDraft, setPendingPromptDraft] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: number; text: string; tone: 'ok' | 'warn' | 'info' } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, tone: 'ok' | 'warn' | 'info' = 'ok') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, tone });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [herdrStatus, setHerdrStatus] = useState<HerdrStatus | null>(null);
  const [onlineState, setOnlineState] = useState<'checking' | 'online' | 'offline'>('checking');
  const [offlineDiag, setOfflineDiag] = useState<ConnectionDiagnosis | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [activeCwd, setActiveCwd] = useState<string>('');

  const prevHerdrStatesRef = useRef<Map<string, TrackedAgentSnapshot>>(new Map());
  const herdrBaselineReadyRef = useRef(false);
  const activeChatPaneIdRef = useRef<string | null>(null);
  const activeTabRef = useRef<MainTab>(activeTab);
  activeTabRef.current = activeTab;
  const systemAlertCooldownRef = useRef<Map<string, number>>(new Map());
  const consecutiveOfflineRef = useRef(0);
  const lastOfflineNotifyAtRef = useRef(0);
  const wasOnlineRef = useRef(false);
  const lastNotifyEventIdRef = useRef<number | null>(null);
  const notifyEventsInFlightRef = useRef(false);

  const handleActivePaneChange = useCallback((paneId: string | null) => {
    activeChatPaneIdRef.current = paneId;
  }, []);

  const dispatchHerdrTransitions = useCallback((agents: HerdrAgentInfo[]) => {
    const docHidden = typeof document !== 'undefined' && document.hidden;
    const viewedPane = activeTabRef.current === 'chat' ? activeChatPaneIdRef.current : null;
    const events = evaluateHerdrNotificationEvents({
      prevMap: prevHerdrStatesRef.current,
      nextAgents: agents,
      initialized: herdrBaselineReadyRef.current,
      documentHidden: docHidden,
      activeChatPaneId: viewedPane,
    });
    herdrBaselineReadyRef.current = true;
    for (const ev of events) {
      void notifyAgentEvent(ev);
    }
  }, []);

  // Handle URL query params (?pair=... or ?token=...) and same-origin auto-detect on boot
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pairParam = params.get('pair');
    const tokenParam = params.get('token');
    const agentParam = params.get('agent')?.trim();

    if (agentParam) {
      setPendingAgentTarget(agentParam);
      setActiveTab('chat');
      const cleaned = new URL(window.location.href);
      cleaned.searchParams.delete('agent');
      window.history.replaceState(window.history.state, '', `${cleaned.pathname}${cleaned.search}`);
    }

    if (pairParam) {
      const parsed = parsePairingUri(pairParam);
      if (parsed) {
        const res = upsertServer(parsed);
        setServers(res.servers);
        setActiveServerId(res.activeId);
        window.history.replaceState(window.history.state, '', window.location.pathname);
        return;
      }
    }

    if (demoMode) return;

    const origin = detectSameOriginBaseUrl();
    if (origin) {
      void probeHealth(origin, 2500).then((h) => {
        if (h?.ok) {
          setSameOriginUrl(origin);
          if (tokenParam) {
            const safeName = h.alias || (!isMachineIpLike(h.hostname) ? h.hostname : undefined);
            setQueryPair({ baseUrl: origin, token: tokenParam, name: safeName });
            window.history.replaceState(window.history.state, '', window.location.pathname);
          }
        }
      });
    }
  }, [demoMode]);

  const activeServer = useMemo(() => {
    if (servers.length === 0) return null;
    return servers.find((s) => s.id === activeServerId) ?? servers[0] ?? null;
  }, [servers, activeServerId]);

  const api = useMemo(() => {
    if (!activeServer) return null;
    return new PocketDeckApi(activeServer.baseUrl, activeServer.token);
  }, [activeServer]);

  // Keep terminal mounted once visited so switching tabs preserves PTY state
  useEffect(() => {
    if (activeTab === 'terminal') {
      setTerminalMounted(true);
    }
  }, [activeTab]);

  const latencySeqRef = useRef(0);
  const latencyInFlightSeqRef = useRef<number | null>(null);

  const measureLatency = useCallback(async () => {
    if (!api || latencyInFlightSeqRef.current !== null) return;
    const seq = ++latencySeqRef.current;
    latencyInFlightSeqRef.current = seq;
    try {
      const res = await api.health();
      if (latencySeqRef.current === seq) {
        setLatencyMs(res.latencyMs);
      }
    } catch {
      // Keep offline diagnostics driven by refreshServerInfo()
    } finally {
      if (latencyInFlightSeqRef.current === seq) {
        latencyInFlightSeqRef.current = null;
      }
    }
  }, [api]);

  // Restore saved cwd for current server
  useEffect(() => {
    if (!activeServer) return;
    latencySeqRef.current += 1;
    latencyInFlightSeqRef.current = null;
    setActiveCwd(loadSelectedCwd(activeServer.id));
    setServerInfo(null);
    setHerdrStatus(null);
    setOfflineDiag(null);
    setLatencyMs(null);
    prevHerdrStatesRef.current.clear();
    herdrBaselineReadyRef.current = false;
    consecutiveOfflineRef.current = 0;
    wasOnlineRef.current = false;
    lastNotifyEventIdRef.current = null;
  }, [activeServer?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleChangeCwd = useCallback(
    (cwd: string) => {
      setActiveCwd(cwd);
      if (activeServer) {
        saveSelectedCwd(cwd, activeServer.id);
      }
    },
    [activeServer],
  );

  const refreshServerInfo = useCallback(
    async (fresh = false) => {
      if (!api) return;
      try {
        const info = await api.getInfo(fresh);
        setOnlineState('online');
        wasOnlineRef.current = true;
        consecutiveOfflineRef.current = 0;
        setOfflineDiag(null);
        setServerInfo(info);
        setHerdrStatus(info.herdr);
        dispatchHerdrTransitions(info.herdr.agents);

        const nodeLabel = activeServer ? getServerDisplayName(activeServer, info.alias) : info.hostname;
        const sysAlerts = evaluateSystemHealthAlerts({
          serverInfo: info,
          nodeLabel,
          cooldownMap: systemAlertCooldownRef.current,
        });
        for (const alert of sysAlerts) {
          void notifyAgentEvent(alert);
        }
        // Measure true network RTT via lightweight /api/health over the warm connection
        void measureLatency();
        if (
          activeServer &&
          info.alias &&
          !isMachineIpLike(info.alias) &&
          (isMachineIpLike(activeServer.name) || activeServer.name === info.hostname)
        ) {
          setServers(renameServer(activeServer.id, info.alias));
        }
        const workspaceCtx = {
          defaultCwd: info.defaultCwd,
          allowedRoot: info.allowedRoot,
          workspaces: info.workspaces,
          agentCwds: info.herdr.agents.map((a) => a.cwd),
        };
        pruneStaleRecentWorkspaces(workspaceCtx);
        const savedCwd = loadSelectedCwd(activeServer?.id);
        if (!savedCwd || isStaleWorkspacePath(savedCwd, workspaceCtx)) {
          const fallbackCwd = info.herdr.agents[0]?.cwd || info.defaultCwd;
          setActiveCwd(fallbackCwd);
          if (activeServer) saveSelectedCwd(fallbackCwd, activeServer.id);
        }
      } catch (err) {
        setOnlineState('offline');
        setLatencyMs(null);
        const label = activeServer ? getServerDisplayName(activeServer) : '当前节点';
        const diag = diagnoseConnectionError(err, label);
        setOfflineDiag(diag);
        consecutiveOfflineRef.current += 1;
        const now = Date.now();
        if (
          wasOnlineRef.current &&
          consecutiveOfflineRef.current >= 2 &&
          now - lastOfflineNotifyAtRef.current >= 5 * 60 * 1000
        ) {
          lastOfflineNotifyAtRef.current = now;
          void notifyAgentEvent({
            title: `节点断连 · ${label}`,
            body: diag.title,
            kind: 'error',
            forceWhenVisible: true,
          });
        }
      }
    },
    [api, activeServer, measureLatency, dispatchHerdrTransitions],
  );

  const handleRefreshServerInfoForce = useCallback(() => refreshServerInfo(true), [refreshServerInfo]);

  const syncExternalNotifyInbox = useCallback(
    async (notifyEventSeq?: number) => {
      if (!api || typeof notifyEventSeq !== 'number') return;
      if (lastNotifyEventIdRef.current === null) {
        // First snapshot on boot: align baseline without replaying old pre-boot notifications
        lastNotifyEventIdRef.current = notifyEventSeq;
        return;
      }
      if (notifyEventSeq <= lastNotifyEventIdRef.current || notifyEventsInFlightRef.current) {
        return;
      }
      notifyEventsInFlightRef.current = true;
      try {
        const res = await api.getNotifyEvents(lastNotifyEventIdRef.current);
        lastNotifyEventIdRef.current = Math.max(lastNotifyEventIdRef.current, res.latestId);
        for (const ev of res.events) {
          const kind = ev.level === 'error' ? 'error' : ev.level === 'warn' ? 'blocked' : 'done';
          const title = ev.source && !ev.title.includes(ev.source) ? `${ev.title} · ${ev.source}` : ev.title;
          const body = ev.body || ev.source || '收到外部工具提醒';
          void notifyAgentEvent({
            title,
            body,
            kind,
            agentTarget: ev.agentTarget,
            forceWhenVisible: true,
          });
          if (typeof document !== 'undefined' && !document.hidden) {
            showToast(title, ev.level === 'error' || ev.level === 'warn' ? 'warn' : 'info');
          }
        }
      } catch {
        // ignore transient inbox fetch errors
      } finally {
        notifyEventsInFlightRef.current = false;
      }
    },
    [api, showToast],
  );

  const refreshHerdr = useCallback(async () => {
    if (!api) return;
    try {
      const next = await api.getHerdrStatus();
      consecutiveOfflineRef.current = 0;
      wasOnlineRef.current = true;
      setHerdrStatus(next);
      dispatchHerdrTransitions(next.agents);
      void syncExternalNotifyInbox(next.notifyEventSeq);
    } catch {
      consecutiveOfflineRef.current += 1;
      const now = Date.now();
      if (
        wasOnlineRef.current &&
        consecutiveOfflineRef.current >= 3 &&
        now - lastOfflineNotifyAtRef.current >= 5 * 60 * 1000
      ) {
        lastOfflineNotifyAtRef.current = now;
        const label = activeServer ? getServerDisplayName(activeServer) : '当前节点';
        void notifyAgentEvent({
          title: `节点断连 · ${label}`,
          body: '无法连接到服务器守护进程，请检查网络或隧道状态',
          kind: 'error',
          forceWhenVisible: true,
        });
      }
    }
  }, [api, activeServer, dispatchHerdrTransitions, syncExternalNotifyInbox]);

  // Initial load & visibility-aware Herdr polling + online/foreground instant wakeup
  useEffect(() => {
    if (!api) return;
    setOnlineState('checking');
    void refreshServerInfo();

    let lastBgPollTs = 0;
    const herdrTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        // When backgrounded, only do gentle 15s checks if the user explicitly enabled & granted
        // browser/PWA system notifications so background status transitions can fire alerts.
        const prefs = loadLocalNotifyPrefs();
        const canNotifyBg =
          prefs.enabled &&
          typeof window !== 'undefined' &&
          'Notification' in window &&
          Notification.permission === 'granted';
        if (!canNotifyBg) return;
        const now = Date.now();
        if (now - lastBgPollTs < 15_000) return;
        lastBgPollTs = now;
      }
      void refreshHerdr();
    }, 5000);

    const latencyTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void measureLatency();
    }, 20_000);

    let lastWakeTs = 0;
    const onWake = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      if (now - lastWakeTs < 1500) return;
      lastWakeTs = now;
      void refreshServerInfo();
    };
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    document.addEventListener('visibilitychange', onWake);

    let netSub: { remove: () => Promise<void> } | null = null;
    void Network.addListener('networkStatusChange', (status) => {
      if (status.connected) {
        void refreshServerInfo();
      }
    })
      .then((handle) => {
        netSub = handle;
      })
      .catch(() => {});

    return () => {
      clearInterval(herdrTimer);
      clearInterval(latencyTimer);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
      document.removeEventListener('visibilitychange', onWake);
      void netSub?.remove().catch(() => {});
    };
  }, [api, refreshServerInfo, refreshHerdr, measureLatency]);

  const handleUpsertServer = (profile: {
    id?: string;
    name: string;
    baseUrl: string;
    token: string;
    tailscaleIp?: string;
  }) => {
    const res = upsertServer(profile);
    setServers(res.servers);
    setActiveServerId(res.activeId);
    setQueryPair(null);
  };

  const handleDeleteServer = (id: string) => {
    const res = removeServer(id);
    setServers(res.servers);
    setActiveServerId(res.activeId);
  };

  const handleRenameServer = useCallback(
    async (id: string, nextAlias: string) => {
      const clean = nextAlias.trim();
      if (!clean) return;
      if (demoMode && id === DEMO_SERVER_PROFILE.id) {
        setServers((prev) => prev.map((srv) => (srv.id === id ? { ...srv, name: clean } : srv)));
      } else {
        setServers(renameServer(id, clean));
      }
      const target = servers.find((s) => s.id === id);
      try {
        if (id === activeServer?.id && api) {
          await api.updateNodeAlias(clean);
          setServerInfo((prev) => (prev ? { ...prev, alias: clean } : prev));
        } else if (target) {
          await new PocketDeckApi(target.baseUrl, target.token).updateNodeAlias(clean);
        }
      } catch {
        // local rename is already saved even if remote node is offline
      }
      showToast(`已设别名「${clean}」`, 'ok');
    },
    [activeServer?.id, api, demoMode, servers, showToast],
  );

  const handleSelectServer = (id: string) => {
    saveActiveServerId(id);
    setActiveServerId(id);
  };

  const handleOpenTerminal = useCallback((target: TerminalAttachTarget) => {
    setPendingTerminalTarget(target);
    setTerminalMounted(true);
    setActiveTab('terminal');
  }, []);

  const handleOpenWorkspace = useCallback(
    (cwd: string) => {
      handleChangeCwd(cwd);
      setActiveTab('workspace');
    },
    [handleChangeCwd],
  );

  const handleAskAgentFromWorkspace = useCallback((draft: string) => {
    setPendingPromptDraft(draft);
    setActiveTab('chat');
  }, []);

  const activeDisplayName = activeServer
    ? getServerDisplayName(activeServer, serverInfo?.alias)
    : 'PocketDeck';
  const activeNeedsAlias = Boolean(activeServer && isMachineIpLike(activeServer.name) && !serverInfo?.alias);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = activeServer ? `${activeDisplayName} · PocketDeck` : 'PocketDeck';
  }, [activeServer, activeDisplayName]);

  // Show onboarding when no server is configured yet
  if (!activeServer || !api) {
    return (
      <PairingSheet
        sameOriginUrl={sameOriginUrl}
        initialUrl={queryPair?.baseUrl}
        initialToken={queryPair?.token}
        initialName={queryPair?.name}
        onSuccess={handleUpsertServer}
      />
    );
  }

  const blockedAgentsCount = herdrStatus?.agents.filter((a) => a.agentStatus === 'blocked').length ?? 0;
  const firstBlockedPaneId = herdrStatus?.agents.find((a) => a.agentStatus === 'blocked')?.paneId ?? null;
  const workingAgentsCount = herdrStatus?.agents.filter((a) => a.agentStatus === 'working').length ?? 0;
  const firstWorkingPaneId = herdrStatus?.agents.find((a) => a.agentStatus === 'working')?.paneId ?? null;
  const immersiveMode =
    activeTab === 'terminal' ||
    (activeTab === 'chat' && chatInDetail) ||
    (activeTab === 'workspace' && workspaceInDetail);

  return (
    <div className="pt-safe pb-safe flex h-full w-full max-w-full flex-col overflow-hidden bg-transparent text-[var(--primary)]">
      {/* Pluto Sketch-Paper Minimalist Top Bar (auto-hidden in immersive chat, terminal, and reader views) */}
      {!immersiveMode && (
        <header className="pd-bar shrink-0 border-b px-4">
          <div className="mx-auto flex h-12 w-full max-w-5xl items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveTab('servers');
                if (activeNeedsAlias) setFocusAliasSeq((n) => n + 1);
              }}
              className="flex min-w-0 items-center gap-2 text-left active:opacity-70"
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    onlineState === 'online'
                      ? 'var(--ok)'
                      : onlineState === 'checking'
                        ? 'var(--warn)'
                        : 'var(--danger)',
                }}
              />
              <span className="font-head truncate text-[17px] font-bold tracking-tight text-[var(--primary)]">
                {activeDisplayName}
              </span>
              {activeNeedsAlias ? (
                <span
                  className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                  style={{ backgroundColor: 'var(--warm-soft)', color: 'var(--warm)' }}
                >
                  设别名
                </span>
              ) : (
                latencyMs !== null &&
                onlineState === 'online' && (
                  <span
                    className="font-mono text-[11px]"
                    style={{
                      color:
                        latencyMs >= 500
                          ? 'var(--danger)'
                          : latencyMs >= 180
                            ? 'var(--warn)'
                            : 'var(--secondary)',
                    }}
                    title="网络往返延迟 (RTT · /api/health)"
                  >
                    {latencyMs}ms
                  </span>
                )
              )}
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
              {blockedAgentsCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (firstBlockedPaneId) {
                      setPendingAgentTarget(firstBlockedPaneId);
                    }
                    setActiveTab('chat');
                  }}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium"
                  style={{ backgroundColor: 'var(--warn-soft)', color: 'var(--warn)' }}
                >
                  <AlertTriangle className="h-3 w-3" />
                  <span>{blockedAgentsCount} 待审批</span>
                </button>
              )}
              {workingAgentsCount > 0 && blockedAgentsCount === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (firstWorkingPaneId) {
                      setPendingAgentTarget(firstWorkingPaneId);
                    }
                    setActiveTab('chat');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                  <span>{workingAgentsCount} 运行</span>
                </button>
              )}
              {fullscreenSupported && (
                <button
                  type="button"
                  data-pd-fullscreen-btn="1"
                  onClick={async () => {
                    const res = await toggleFullscreen();
                    if (!res.ok) {
                      showToast('当前浏览器拦截了全屏，可在夸克菜单开启全屏或添加到主屏幕', 'warn');
                    }
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] transition active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                  title={isFullscreen ? '退出全屏' : '进入全屏'}
                  aria-label={isFullscreen ? '退出全屏' : '进入全屏'}
                >
                  {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </button>
              )}
              <button
                type="button"
                onClick={toggleThemeQuick}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] transition active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                title={resolvedTheme === 'dark' ? '切换明亮模式' : '切换暗黑模式'}
                aria-label="切换明暗主题"
              >
                {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </header>
      )}

      {/* Subtle 1-Tap PWA Update Ready Banner (for standalone Edge/Chrome PWAs without address bar) */}
      {swUpdateReady && (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-1.5 text-xs"
          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          <span className="truncate font-medium">发现新版本，点击即可生效</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void forceReloadWebApp()}
              className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--entry)] active:opacity-80"
            >
              立即更新
            </button>
            <button
              type="button"
              onClick={() => setSwUpdateReady(false)}
              className="flex h-6 w-6 items-center justify-center rounded-full active:bg-current/10"
              aria-label="稍后更新"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Subtle Dismissible Live Demo Banner */}
      {demoMode && !demoBannerDismissed && (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[11px] sm:px-4"
          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate font-medium">
                Live Interactive Demo · Try choice prompts, /model, PC keyboard &amp; Git Diff
              </span>
              <a
                href="https://github.com/1-pluto1/pocket-deck"
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-0.5 font-semibold underline decoration-current/40 underline-offset-2 active:opacity-75"
              >
                <span>GitHub</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <button
              type="button"
              onClick={() => setDemoBannerDismissed(true)}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full active:bg-current/10"
              aria-label="Dismiss demo banner"
              title="Dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Actionable Offline / Auth Diagnostic Banner */}
      {onlineState === 'offline' && (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2 text-xs"
          style={{
            backgroundColor: offlineDiag?.kind === 'rate_limit' ? 'var(--warn-soft)' : 'var(--danger-soft)',
            color: offlineDiag?.kind === 'rate_limit' ? 'var(--warn)' : 'var(--danger)',
          }}
        >
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">
              {offlineDiag?.title ?? `节点「${activeDisplayName}」连接已断开`}
            </div>
            {offlineDiag?.hint && <div className="truncate text-[10.5px] opacity-85">{offlineDiag.hint}</div>}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {offlineDiag?.action === 'reauth' && (
              <button
                type="button"
                onClick={() => setActiveTab('servers')}
                className="shrink-0 rounded-full bg-current/15 px-2.5 py-0.5 text-[11px] font-medium active:opacity-75"
              >
                更新凭证
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOnlineState('checking');
                void refreshServerInfo();
              }}
              className="shrink-0 rounded-full border border-current px-2.5 py-0.5 text-[11px] font-medium active:opacity-75"
            >
              重连
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {toast && (
          <div
            key={toast.id}
            className="pd-toast pointer-events-none fixed top-14 left-1/2 z-50 max-w-[88vw] truncate rounded-full border border-[var(--border)] bg-[var(--entry)] px-3.5 py-1.5 text-xs font-medium text-[var(--primary)] shadow-md"
          >
            {toast.text}
          </div>
        )}
        <div
          className={
            activeTab === 'chat' ? 'h-full w-full min-w-0 max-w-full overflow-hidden' : 'hidden h-full'
          }
        >
          <ChatTab
            api={api}
            serverInfo={serverInfo}
            herdrStatus={herdrStatus}
            activeCwd={activeCwd}
            visible={activeTab === 'chat'}
            pendingAgentTarget={pendingAgentTarget}
            onConsumePendingAgent={() => setPendingAgentTarget(null)}
            pendingPromptDraft={pendingPromptDraft}
            onConsumePendingPromptDraft={() => setPendingPromptDraft(null)}
            onOpenWorkspace={handleOpenWorkspace}
            onOpenServers={() => setActiveTab('servers')}
            onToast={showToast}
            onRefreshHerdr={refreshHerdr}
            onOpenTerminal={handleOpenTerminal}
            onDetailModeChange={setChatInDetail}
            onActivePaneChange={handleActivePaneChange}
          />
        </div>

        {terminalMounted && (
          <div
            className={
              activeTab === 'terminal' ? 'h-full w-full min-w-0 max-w-full overflow-hidden' : 'hidden h-full'
            }
          >
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--secondary)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                  <span>正在加载终端…</span>
                </div>
              }
            >
              <LazyTerminalTab
                api={api}
                serverInfo={serverInfo}
                herdrStatus={herdrStatus}
                activeCwd={activeCwd}
                pendingTarget={pendingTerminalTarget}
                onConsumePendingTarget={() => setPendingTerminalTarget(null)}
                onRefreshSystem={refreshServerInfo}
                onExit={handleExitTerminal}
                visible={activeTab === 'terminal'}
                theme={resolvedTheme}
              />
            </Suspense>
          </div>
        )}

        <div
          className={
            activeTab === 'workspace' ? 'h-full w-full min-w-0 max-w-full overflow-hidden' : 'hidden h-full'
          }
        >
          <WorkspaceTab
            api={api}
            serverInfo={serverInfo}
            herdrStatus={herdrStatus}
            activeCwd={activeCwd}
            visible={activeTab === 'workspace'}
            onChangeCwd={handleChangeCwd}
            onAskAgent={handleAskAgentFromWorkspace}
            onDetailModeChange={setWorkspaceInDetail}
          />
        </div>

        <div
          className={
            activeTab === 'usage' ? 'h-full w-full min-w-0 max-w-full overflow-hidden' : 'hidden h-full'
          }
        >
          <UsageTab
            api={api}
            herdrStatus={herdrStatus}
            visible={activeTab === 'usage'}
            onOpenChat={() => setActiveTab('chat')}
            onToast={showToast}
          />
        </div>

        <div
          className={
            activeTab === 'servers' ? 'h-full w-full min-w-0 max-w-full overflow-hidden' : 'hidden h-full'
          }
        >
          <ServersTab
            api={api}
            servers={servers}
            activeServer={activeServer}
            serverInfo={serverInfo}
            visible={activeTab === 'servers'}
            onSelectServer={handleSelectServer}
            onRenameServer={handleRenameServer}
            onUpsertServer={handleUpsertServer}
            onDeleteServer={handleDeleteServer}
            onOpenTerminal={handleOpenTerminal}
            onRefreshInfo={handleRefreshServerInfoForce}
            focusAliasSeq={focusAliasSeq}
          />
        </div>
      </main>

      {/* Pluto Clean Bottom 5-Tab Bar (auto-hidden in immersive chat, terminal, and file/diff reader views) */}
      {!immersiveMode && (
        <nav className="pd-bar pd-bottom-nav shrink-0 border-t px-2 py-1">
          <div className="mx-auto grid w-full max-w-xl grid-cols-5">
            {[
              {
                id: 'chat' as const,
                label: '对话',
                icon: MessageSquare,
                badge: blockedAgentsCount > 0 ? 'warn' : workingAgentsCount > 0 ? 'accent' : null,
              },
              { id: 'terminal' as const, label: '终端', icon: TerminalIcon, badge: null },
              { id: 'workspace' as const, label: '代码', icon: FolderGit2, badge: null },
              { id: 'usage' as const, label: '用量', icon: BarChart3, badge: null },
              { id: 'servers' as const, label: '节点', icon: Server, badge: null },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative flex min-h-[46px] flex-col items-center justify-center gap-1 rounded-xl text-[10.5px] font-medium transition active:opacity-70 ${
                    active ? 'text-[var(--accent)]' : 'text-[var(--secondary)]'
                  }`}
                >
                  <div className="relative">
                    <Icon className="h-[19px] w-[19px]" strokeWidth={active ? 2.2 : 1.75} />
                    {item.badge === 'warn' && (
                      <span
                        className="absolute -top-0.5 -right-1 h-2 w-2 rounded-full"
                        style={{ backgroundColor: 'var(--warn)' }}
                      />
                    )}
                    {item.badge === 'accent' && (
                      <span
                        className="absolute -top-0.5 -right-1 h-2 w-2 animate-pulse rounded-full"
                        style={{ backgroundColor: 'var(--accent)' }}
                      />
                    )}
                  </div>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

export default App;
