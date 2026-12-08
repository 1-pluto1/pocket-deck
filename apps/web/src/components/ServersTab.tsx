import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Edit3,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  Moon,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Sun,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import type {
  NotifyConfig,
  PairingInfo,
  RemoteGpuResponse,
  ServerInfo,
  ServerProfile,
} from '@pocket-deck/shared';
import { useAndroidBack } from '../lib/android-bridge';
import { type PocketDeckApi, probeHealth } from '../lib/api';
import { forceReloadWebApp } from '../lib/pwa-update';
import { getLocalNotificationStatus, sendTestLocalNotification } from '../lib/notifications';
import {
  getServerDisplayName,
  isMachineIpLike,
  loadLocalNotifyPrefs,
  saveLocalNotifyPrefs,
  type LocalNotifyPrefs,
} from '../lib/storage';
import { getGpuHostCandidates } from '../lib/ssh-hosts';
import { PairingSheet } from './PairingSheet';
import type { TerminalAttachTarget } from './TerminalTab';

interface ServersTabProps {
  api: PocketDeckApi;
  servers: ServerProfile[];
  activeServer: ServerProfile;
  serverInfo: ServerInfo | null;
  visible?: boolean;
  onSelectServer: (id: string) => void;
  onRenameServer: (id: string, nextAlias: string) => Promise<void>;
  onUpsertServer: (profile: {
    id?: string;
    name: string;
    baseUrl: string;
    token: string;
    tailscaleIp?: string;
  }) => void;
  onDeleteServer: (id: string) => void;
  onOpenTerminal: (target: TerminalAttachTarget) => void;
  onRefreshInfo: () => Promise<void>;
  focusAliasSeq?: number;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
}

const DEFAULT_NOTIFY_CONFIG: NotifyConfig = {
  ntfyUrl: 'https://ntfy.sh',
  ntfyTopic: '',
  ntfyToken: '',
  webhookUrl: '',
  serverChanKey: '',
  actionBaseUrl: '',
  notifyOnComplete: true,
  notifyOnBlocked: true,
  notifyOnError: true,
};

function formatGiB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

export function ServersTab({
  api,
  servers,
  activeServer,
  serverInfo,
  visible = true,
  onSelectServer,
  onRenameServer,
  onUpsertServer,
  onDeleteServer,
  onOpenTerminal,
  onRefreshInfo,
  focusAliasSeq = 0,
  theme = 'light',
  onToggleTheme,
}: ServersTabProps) {
  const [healthMap, setHealthMap] = useState<Record<string, { ok: boolean; latencyMs?: number }>>({});
  const [pairingModal, setPairingModal] = useState<PairingInfo | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Inline alias editing (1-tap rename directly on node rows)
  const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');
  const [aliasSaving, setAliasSaving] = useState(false);
  useAndroidBack(visible && Boolean(editingAliasId), () => setEditingAliasId(null));
  useAndroidBack(visible && Boolean(pairingModal), () => setPairingModal(null));
  const quickAliasInputRef = useRef<HTMLInputElement>(null);
  const [quickAliasDraft, setQuickAliasDraft] = useState('');

  useEffect(() => {
    if (focusAliasSeq > 0) {
      setTimeout(() => quickAliasInputRef.current?.focus(), 60);
    }
  }, [focusAliasSeq]);

  const startInlineRename = (srv: ServerProfile) => {
    const current = isMachineIpLike(srv.name) ? '' : srv.name;
    setEditingAliasId(srv.id);
    setAliasDraft(current);
  };

  const commitInlineRename = async (id: string, rawDraft: string) => {
    const clean = rawDraft.trim();
    if (!clean) return;
    setAliasSaving(true);
    try {
      await onRenameServer(id, clean);
      setEditingAliasId(null);
      setQuickAliasDraft('');
    } finally {
      setAliasSaving(false);
    }
  };

  const [addSheetProps, setAddSheetProps] = useState<{
    open: boolean;
    initialUrl?: string;
    initialName?: string;
    initialToken?: string;
    initialId?: string;
  }>({ open: false });

  // Clean collapsible secondary panels (closed by default = zero visual clutter!)
  const [openSection, setOpenSection] = useState<'none' | 'notify' | 'password'>('none');

  // Notify config
  const [notifyCfg, setNotifyCfg] = useState<NotifyConfig>(DEFAULT_NOTIFY_CONFIG);
  const [notifySaving, setNotifySaving] = useState(false);
  const [notifyTesting, setNotifyTesting] = useState(false);
  const [notifyBanner, setNotifyBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [localPrefs, setLocalPrefs] = useState<LocalNotifyPrefs>(() => loadLocalNotifyPrefs());
  const [localPerm, setLocalPerm] = useState<'granted' | 'denied' | 'prompt' | 'unsupported'>('prompt');
  const [localNotifyBanner, setLocalNotifyBanner] = useState<{ ok: boolean; text: string } | null>(null);

  // Remote SSH GPU monitor cache + unified GPU machine selector
  const [remoteGpuMap, setRemoteGpuMap] = useState<Record<string, RemoteGpuResponse>>({});
  const [remoteGpuLoading, setRemoteGpuLoading] = useState<string | null>(null);
  const [selectedGpuTarget, setSelectedGpuTarget] = useState<string>('');
  const activeServerIdRef = useRef(activeServer.id);
  activeServerIdRef.current = activeServer.id;

  // Clear cross-server SSH GPU cache when switching active server
  useEffect(() => {
    setRemoteGpuMap({});
    setRemoteGpuLoading(null);
    setSelectedGpuTarget('');
  }, [activeServer.id]);

  // Password change
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdBanner, setPwdBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);

  const queryRemoteGpu = useCallback(
    async (alias: string, fresh = false) => {
      const reqServerId = activeServerIdRef.current;
      setRemoteGpuLoading(alias);
      try {
        const res = await api.getRemoteSshGpu(alias, fresh);
        if (activeServerIdRef.current !== reqServerId) return;
        setRemoteGpuMap((prev) => ({ ...prev, [alias]: res }));
      } catch (err) {
        if (activeServerIdRef.current !== reqServerId) return;
        setRemoteGpuMap((prev) => ({
          ...prev,
          [alias]: {
            alias,
            online: false,
            gpus: [],
            processes: [],
            checkedAt: new Date().toISOString(),
            error: err instanceof Error ? err.message : '查询失败',
          },
        }));
      } finally {
        if (activeServerIdRef.current === reqServerId) {
          setRemoteGpuLoading((cur) => (cur === alias ? null : cur));
        }
      }
    },
    [api],
  );

  const activeDisplayName = getServerDisplayName(activeServer, serverInfo?.alias);
  const activeNeedsAlias = isMachineIpLike(activeServer.name) && !serverInfo?.alias;

  const gpuHostCandidates = useMemo(() => getGpuHostCandidates(serverInfo?.sshHosts), [serverInfo?.sshHosts]);

  const gpuTargetOptions = useMemo(() => {
    const opts: { id: string; label: string; kind: 'local' | 'ssh'; sshAlias?: string }[] = [];
    if (serverInfo && serverInfo.system.gpus.length > 0) {
      opts.push({ id: 'local', label: `${activeDisplayName} (本机)`, kind: 'local' });
    }
    for (const host of gpuHostCandidates) {
      opts.push({ id: `ssh:${host.alias}`, label: host.alias, kind: 'ssh', sshAlias: host.alias });
    }
    return opts;
  }, [serverInfo, activeDisplayName, gpuHostCandidates]);

  // Keep selected GPU machine valid and auto-query when switching remote GPU host
  useEffect(() => {
    if (gpuTargetOptions.length === 0) {
      if (selectedGpuTarget) setSelectedGpuTarget('');
      return;
    }
    if (!gpuTargetOptions.some((o) => o.id === selectedGpuTarget)) {
      const storageKey = `pocketdeck.gpuTarget.v1.${activeServer.id}`;
      let saved = '';
      try {
        saved = window.localStorage.getItem(storageKey) || '';
      } catch {
        saved = '';
      }
      const next = gpuTargetOptions.some((o) => o.id === saved) ? saved : gpuTargetOptions[0]!.id;
      setSelectedGpuTarget(next);
    }
  }, [gpuTargetOptions, selectedGpuTarget, activeServer.id]);

  useEffect(() => {
    if (!visible) return;
    if (!selectedGpuTarget.startsWith('ssh:')) return;
    const alias = selectedGpuTarget.slice(4);
    if (alias && !remoteGpuMap[alias] && remoteGpuLoading !== alias) {
      void queryRemoteGpu(alias);
    }
  }, [visible, selectedGpuTarget, queryRemoteGpu]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectGpuTarget = (nextId: string) => {
    setSelectedGpuTarget(nextId);
    try {
      window.localStorage.setItem(`pocketdeck.gpuTarget.v1.${activeServer.id}`, nextId);
    } catch {
      // ignore
    }
    if (nextId.startsWith('ssh:')) {
      const alias = nextId.slice(4);
      if (alias && !remoteGpuMap[alias]) {
        void queryRemoteGpu(alias);
      }
    }
  };

  const refreshHealthAll = useCallback(async () => {
    const entries = await Promise.all(
      servers.map(async (srv) => {
        const res = await probeHealth(srv.baseUrl, 2500);
        return [srv.id, res ? { ok: true, latencyMs: res.latencyMs } : { ok: false }] as const;
      }),
    );
    setHealthMap(Object.fromEntries(entries));
  }, [servers]);

  const loadNotify = useCallback(async () => {
    try {
      const cfg = await api.getNotifyConfig();
      setNotifyCfg({ ...DEFAULT_NOTIFY_CONFIG, ...cfg });
    } catch {
      // ignore
    }
  }, [api]);

  useEffect(() => {
    if (!visible) return;
    void refreshHealthAll();
    void onRefreshInfo();
    void loadNotify();
    void getLocalNotificationStatus().then(setLocalPerm);
  }, [visible, refreshHealthAll, onRefreshInfo, loadNotify]);

  const copyText = (key: string, value: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedKey(key);
        setTimeout(() => setCopiedKey(null), 1500);
      })
      .catch(() => {});
  };

  const openQrModal = async () => {
    setPairingLoading(true);
    try {
      const info = await api.getPairing();
      setPairingModal(info);
    } catch {
      // ignore
    } finally {
      setPairingLoading(false);
    }
  };

  const handleSaveNotify = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotifySaving(true);
    setNotifyBanner(null);
    try {
      const saved = await api.updateNotifyConfig(notifyCfg);
      setNotifyCfg({ ...DEFAULT_NOTIFY_CONFIG, ...saved });
      setNotifyBanner({ ok: true, text: '已保存' });
    } catch (err) {
      setNotifyBanner({ ok: false, text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setNotifySaving(false);
    }
  };

  const handleTestNotify = async () => {
    setNotifyTesting(true);
    setNotifyBanner(null);
    try {
      await api.updateNotifyConfig(notifyCfg);
      const res = await api.testNotify();
      setNotifyBanner({
        ok: Boolean(res.ok),
        text: res.ok ? '测试通知已发送' : '未配置或发送失败',
      });
    } catch (err) {
      setNotifyBanner({ ok: false, text: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setNotifyTesting(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdBanner(null);
    const trimmed = newPwd.trim();
    if (trimmed.length < 8) {
      setPwdBanner({ ok: false, text: '密码至少 8 位' });
      return;
    }
    if (trimmed !== confirmPwd.trim()) {
      setPwdBanner({ ok: false, text: '两次输入不一致' });
      return;
    }
    setPwdSaving(true);
    try {
      await api.changePassword(trimmed);
      onUpsertServer({
        id: activeServer.id,
        name: activeServer.name,
        baseUrl: activeServer.baseUrl,
        token: trimmed,
        tailscaleIp: activeServer.tailscaleIp,
      });
      setNewPwd('');
      setConfirmPwd('');
      setPwdBanner({ ok: true, text: '密码已更新并热生效' });
    } catch (err) {
      setPwdBanner({ ok: false, text: err instanceof Error ? err.message : '修改失败' });
    } finally {
      setPwdSaving(false);
    }
  };

  const updateLocalPref = (patch: Partial<LocalNotifyPrefs>) => {
    const next = { ...localPrefs, ...patch };
    setLocalPrefs(next);
    saveLocalNotifyPrefs(next);
  };

  const sys = serverInfo?.system;
  const memPct = sys && sys.memTotalBytes > 0 ? Math.round((sys.memUsedBytes / sys.memTotalBytes) * 100) : 0;
  const diskPct =
    sys && sys.diskTotalBytes && sys.diskTotalBytes > 0 && sys.diskUsedBytes !== undefined
      ? Math.round((sys.diskUsedBytes / sys.diskTotalBytes) * 100)
      : null;

  const toggleSection = (key: 'notify' | 'password') => {
    setOpenSection((cur) => (cur === key ? 'none' : key));
  };

  const selectedGpuOption =
    gpuTargetOptions.find((o) => o.id === selectedGpuTarget) ?? gpuTargetOptions[0] ?? null;
  const selectedRemoteGpu =
    selectedGpuOption?.kind === 'ssh' && selectedGpuOption.sshAlias
      ? remoteGpuMap[selectedGpuOption.sshAlias]
      : undefined;
  const displayedGpus =
    selectedGpuOption?.kind === 'local' ? (sys?.gpus ?? []) : (selectedRemoteGpu?.gpus ?? []);
  const isSelectedGpuLoading =
    selectedGpuOption?.kind === 'ssh' &&
    Boolean(selectedGpuOption.sshAlias) &&
    remoteGpuLoading === selectedGpuOption.sshAlias;

  const formatNodeMeta = (srv: ServerProfile, health?: { ok: boolean; latencyMs?: number }): string => {
    const parts: string[] = [];
    if (health?.ok) {
      parts.push(health.latencyMs ? `在线 · ${health.latencyMs}ms` : '在线');
    } else if (health === undefined) {
      parts.push('检测中…');
    } else {
      parts.push('离线');
    }
    try {
      const host = new URL(srv.baseUrl).hostname;
      if (host && !isMachineIpLike(host) && host !== srv.name) {
        parts.push(host);
      }
    } catch {
      // ignore
    }
    return parts.join(' · ');
  };

  return (
    <div className="scrollbar-thin h-full overflow-y-auto bg-transparent px-4 py-4 pb-10">
      <div className="mx-auto max-w-2xl space-y-6">
        {/* 1. Saved Nodes */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-head text-lg font-bold text-[var(--primary)]">节点</h2>
            <div className="flex items-center gap-1.5">
              {onToggleTheme && (
                <button
                  type="button"
                  onClick={onToggleTheme}
                  className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--entry)] text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                  title={theme === 'dark' ? '切换明亮模式' : '切换暗黑模式'}
                  aria-label="切换明暗主题"
                >
                  {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => void openQrModal()}
                disabled={pairingLoading}
                className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--entry)] px-2.5 text-xs text-[var(--content)]"
              >
                {pairingLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                )}
                <span>配对码</span>
              </button>
              <button
                type="button"
                onClick={() => setAddSheetProps({ open: true })}
                className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent)] px-3 text-xs font-medium text-[var(--entry)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>添加</span>
              </button>
            </div>
          </div>

          {activeNeedsAlias && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void commitInlineRename(activeServer.id, quickAliasDraft);
              }}
              className="pd-surface mb-3 flex items-center gap-2 rounded-xl p-2.5"
            >
              <input
                ref={quickAliasInputRef}
                type="text"
                value={quickAliasDraft}
                onChange={(e) => setQuickAliasDraft(e.target.value)}
                maxLength={48}
                placeholder="给当前机器起个别名，如：主力机 / 实验室"
                className="min-w-0 flex-1 bg-transparent px-1.5 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={aliasSaving || !quickAliasDraft.trim()}
                className="h-8 shrink-0 rounded-full bg-[var(--accent)] px-3 text-xs font-medium text-[var(--entry)] disabled:opacity-50"
              >
                {aliasSaving ? '保存中…' : '保存别名'}
              </button>
            </form>
          )}

          <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
            {servers.map((srv) => {
              const isActive = srv.id === activeServer.id;
              const health = healthMap[srv.id];
              const isEditing = editingAliasId === srv.id;
              const displayName = getServerDisplayName(srv, isActive ? serverInfo?.alias : undefined);
              const needsAlias = isMachineIpLike(srv.name) && !(isActive && serverInfo?.alias);
              return (
                <div key={srv.id} className="flex items-center justify-between gap-2 py-3">
                  {isEditing ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void commitInlineRename(srv.id, aliasDraft);
                      }}
                      className="flex flex-1 items-center gap-2"
                    >
                      <input
                        type="text"
                        value={aliasDraft}
                        onChange={(e) => setAliasDraft(e.target.value)}
                        maxLength={48}
                        autoFocus
                        placeholder="输入机器别名，如：主力机、GPU 节点"
                        className="h-9 min-w-0 flex-1 rounded-xl border border-[var(--accent)] bg-[var(--entry)] px-3 text-sm text-[var(--primary)] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={aliasSaving || !aliasDraft.trim()}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--entry)] disabled:opacity-50"
                        aria-label="保存别名"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingAliasId(null)}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)]"
                        aria-label="取消"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => onSelectServer(srv.id)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: health?.ok
                              ? 'var(--ok)'
                              : health === undefined
                                ? 'var(--tertiary)'
                                : 'var(--danger)',
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-head truncate text-[15px] font-bold text-[var(--primary)]">
                              {displayName}
                            </span>
                            {isActive && (
                              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                                当前
                              </span>
                            )}
                            {needsAlias && (
                              <span
                                className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                                style={{ backgroundColor: 'var(--warm-soft)', color: 'var(--warm)' }}
                              >
                                待命名
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--secondary)]">
                            {formatNodeMeta(srv, health)}
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => startInlineRename(srv)}
                          className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:text-[var(--accent)]"
                          title="改别名"
                          aria-label="改别名"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setAddSheetProps({
                              open: true,
                              initialId: srv.id,
                              initialName: isMachineIpLike(srv.name) ? '' : srv.name,
                              initialUrl: srv.baseUrl,
                              initialToken: srv.token,
                            })
                          }
                          className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:text-[var(--accent)]"
                          title="连接设置"
                          aria-label="连接设置"
                        >
                          <Link2 className="h-3.5 w-3.5" />
                        </button>
                        {servers.length > 1 && (
                          <button
                            type="button"
                            onClick={() => onDeleteServer(srv.id)}
                            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:text-[var(--danger)]"
                            aria-label="删除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 3. Resources & GPU Ledger (Pluto editorial ledger style) */}
        <section className="space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="font-head text-lg font-bold text-[var(--primary)]">算力与资源</h2>
            {serverInfo && (
              <span className="font-mono text-[11px] text-[var(--secondary)]">
                {serverInfo.platform} · {serverInfo.arch}
              </span>
            )}
          </div>

          {sys && (
            <div className="grid grid-cols-3 gap-3 border-y border-[var(--border)] py-3.5">
              <div>
                <div className="text-[11px] text-[var(--secondary)]">CPU ({sys.cpuCount} 核)</div>
                <div className="font-head mt-0.5 text-lg font-bold text-[var(--primary)]">
                  {sys.loadAvg[0].toFixed(2)}
                </div>
                <div className="font-mono text-[10px] text-[var(--secondary)]">
                  {sys.loadAvg
                    .slice(1)
                    .map((v) => v.toFixed(1))
                    .join(' / ')}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--secondary)]">内存 RAM</div>
                <div className="font-head mt-0.5 text-lg font-bold text-[var(--primary)]">{memPct}%</div>
                <div className="font-mono text-[10px] text-[var(--secondary)]">
                  {formatGiB(sys.memUsedBytes)}/{formatGiB(sys.memTotalBytes)}G
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--secondary)]">磁盘</div>
                <div className="font-head mt-0.5 text-lg font-bold text-[var(--primary)]">
                  {diskPct !== null ? `${diskPct}%` : '-'}
                </div>
                {sys.diskUsedBytes !== undefined && sys.diskTotalBytes ? (
                  <div className="font-mono text-[10px] text-[var(--secondary)]">
                    {formatGiB(sys.diskUsedBytes)}/{formatGiB(sys.diskTotalBytes)}G
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {/* Unified GPU Machine Selector Dropdown + Compact 2-Col Grid */}
          {gpuTargetOptions.length > 0 && selectedGpuOption && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <div className="relative min-w-0">
                    <select
                      value={selectedGpuOption.id}
                      onChange={(e) => handleSelectGpuTarget(e.target.value)}
                      aria-label="选择 GPU 机器"
                      className="h-8 max-w-[190px] appearance-none truncate rounded-full border border-[var(--border)] bg-[var(--entry)] pl-3 pr-7 text-xs font-medium text-[var(--primary)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      {gpuTargetOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--secondary)]" />
                  </div>
                  {displayedGpus.length > 0 && (
                    <span className="truncate font-mono text-[11px] text-[var(--secondary)]">
                      {displayedGpus.length} 卡
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {selectedGpuOption.kind === 'ssh' && selectedGpuOption.sshAlias && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenTerminal({
                          backend: 'ssh',
                          sshHost: selectedGpuOption.sshAlias!,
                          label: `ssh ${selectedGpuOption.sshAlias!}`,
                        })
                      }
                      className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--entry)] px-2.5 text-[11px] font-medium text-[var(--accent)] active:opacity-75"
                    >
                      <TerminalIcon className="h-3 w-3" />
                      <span>终端</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isSelectedGpuLoading}
                    onClick={() => {
                      if (selectedGpuOption.kind === 'ssh' && selectedGpuOption.sshAlias) {
                        void queryRemoteGpu(selectedGpuOption.sshAlias, true);
                      } else {
                        void onRefreshInfo();
                      }
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)] disabled:opacity-50"
                    title="刷新 GPU 状态"
                    aria-label="刷新 GPU 状态"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isSelectedGpuLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {isSelectedGpuLoading && displayedGpus.length === 0 ? (
                <div className="flex items-center gap-2 py-3 text-xs text-[var(--secondary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  <span>正在查询 {selectedGpuOption.label} GPU…</span>
                </div>
              ) : selectedRemoteGpu?.error ? (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 py-2.5 text-xs text-[var(--secondary)]">
                  {selectedRemoteGpu.error}
                </div>
              ) : displayedGpus.length > 0 ? (
                <div className="grid grid-cols-2 gap-2">
                  {displayedGpus.map((gpu) => {
                    const vramPct =
                      gpu.memTotalMiB > 0 ? Math.round((gpu.memUsedMiB / gpu.memTotalMiB) * 100) : 0;
                    const shortModel = gpu.name.replace(/^NVIDIA\s+/i, '').replace(/^GeForce\s+/i, '');
                    return (
                      <div key={gpu.index} className="pd-surface rounded-xl p-2.5">
                        <div className="flex items-center justify-between font-mono text-[11px]">
                          <span className="font-semibold text-[var(--primary)]">GPU {gpu.index}</span>
                          <span className="text-[var(--accent)]">
                            {gpu.utilPercent}%{gpu.tempC !== undefined ? ` · ${gpu.tempC}°` : ''}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--code-bg)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.min(100, vramPct)}%`,
                              backgroundColor: vramPct > 85 ? 'var(--warm)' : 'var(--accent)',
                            }}
                          />
                        </div>
                        <div className="mt-1 truncate font-mono text-[10px] text-[var(--secondary)]">
                          {(gpu.memUsedMiB / 1024).toFixed(1)}/{(gpu.memTotalMiB / 1024).toFixed(0)}G
                          {shortModel ? ` · ${shortModel}` : ''}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : selectedGpuOption.kind === 'ssh' && selectedRemoteGpu ? (
                <div className="text-xs text-[var(--secondary)]">
                  {selectedGpuOption.label} 未检测到 NVIDIA GPU
                </div>
              ) : null}
            </div>
          )}
        </section>

        {/* 3. Collapsible Settings Accordion (Clean & Quiet by default) */}
        <section className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
          {/* Notifications */}
          <div>
            <button
              type="button"
              onClick={() => toggleSection('notify')}
              className="flex min-h-[46px] w-full items-center justify-between text-left"
            >
              <span className="text-sm font-medium text-[var(--primary)]">通知与推送设置</span>
              <div className="flex items-center gap-2 text-xs text-[var(--secondary)]">
                <span>
                  {notifyCfg.ntfyTopic || notifyCfg.webhookUrl || notifyCfg.serverChanKey
                    ? '已配置'
                    : '未配置'}
                </span>
                {openSection === 'notify' ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
              </div>
            </button>
            {openSection === 'notify' && (
              <form onSubmit={(e) => void handleSaveNotify(e)} className="space-y-3 pb-4">
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <label className="flex h-10 items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3">
                    <span className="text-[var(--content)]">本地提醒</span>
                    <input
                      type="checkbox"
                      checked={localPrefs.enabled}
                      onChange={(e) => updateLocalPref({ enabled: e.target.checked })}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        const res = await sendTestLocalNotification();
                        setLocalPerm(res.permission);
                        setLocalNotifyBanner({ ok: res.ok, text: res.message });
                      })();
                    }}
                    className="h-10 rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 text-xs font-medium text-[var(--accent)] active:bg-[var(--accent-soft)]"
                  >
                    {localPerm === 'granted'
                      ? '测试系统通知'
                      : localPerm === 'denied'
                        ? '权限已拒绝'
                        : '开启并测试通知'}
                  </button>
                </div>

                {localPrefs.enabled && (
                  <>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <label className="flex h-9 items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3">
                        <span className="text-[var(--secondary)]">审批提醒</span>
                        <input
                          type="checkbox"
                          checked={localPrefs.notifyOnBlocked}
                          onChange={(e) => updateLocalPref({ notifyOnBlocked: e.target.checked })}
                          className="h-4 w-4 accent-[var(--accent)]"
                        />
                      </label>
                      <label className="flex h-9 items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3">
                        <span className="text-[var(--secondary)]">完成提醒</span>
                        <input
                          type="checkbox"
                          checked={localPrefs.notifyOnDone}
                          onChange={(e) => updateLocalPref({ notifyOnDone: e.target.checked })}
                          className="h-4 w-4 accent-[var(--accent)]"
                        />
                      </label>
                    </div>
                    <p className="px-0.5 text-[11px] leading-relaxed text-[var(--secondary)]">
                      自动覆盖：等待审批、任务完成/新回复、运行中会话异常退出、节点断连及磁盘/内存 ≥95% 告急。
                    </p>
                  </>
                )}

                {localNotifyBanner && (
                  <div
                    className="rounded-xl px-3 py-1.5 text-xs"
                    style={{
                      backgroundColor: localNotifyBanner.ok ? 'var(--ok-soft)' : 'var(--danger-soft)',
                      color: localNotifyBanner.ok ? 'var(--ok)' : 'var(--danger)',
                    }}
                  >
                    {localNotifyBanner.text}
                  </div>
                )}

                <div className="space-y-2">
                  <input
                    type="url"
                    value={notifyCfg.ntfyUrl ?? ''}
                    onChange={(e) => setNotifyCfg((p) => ({ ...p, ntfyUrl: e.target.value }))}
                    placeholder="ntfy 服务地址 (默认 https://ntfy.sh)"
                    className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 font-mono text-xs text-[var(--primary)]"
                  />
                  <input
                    type="text"
                    value={notifyCfg.ntfyTopic ?? ''}
                    onChange={(e) => setNotifyCfg((p) => ({ ...p, ntfyTopic: e.target.value }))}
                    placeholder="ntfy Topic (可选)"
                    className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 font-mono text-xs text-[var(--primary)]"
                  />
                  <input
                    type="url"
                    value={notifyCfg.webhookUrl ?? ''}
                    onChange={(e) => setNotifyCfg((p) => ({ ...p, webhookUrl: e.target.value }))}
                    placeholder="通用 Webhook URL (可选)"
                    className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 font-mono text-xs text-[var(--primary)]"
                  />
                  <input
                    type="url"
                    value={notifyCfg.actionBaseUrl ?? ''}
                    onChange={(e) => setNotifyCfg((p) => ({ ...p, actionBaseUrl: e.target.value }))}
                    placeholder="回跳地址 (如 https://deck.example.com)"
                    className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 font-mono text-xs text-[var(--primary)]"
                  />
                </div>

                {notifyBanner && (
                  <div
                    className="rounded-xl px-3 py-1.5 text-xs"
                    style={{
                      backgroundColor: notifyBanner.ok ? 'var(--ok-soft)' : 'var(--danger-soft)',
                      color: notifyBanner.ok ? 'var(--ok)' : 'var(--danger)',
                    }}
                  >
                    {notifyBanner.text}
                  </div>
                )}

                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={notifySaving}
                    className="flex h-9 flex-1 items-center justify-center rounded-full bg-[var(--accent)] text-xs font-medium text-[var(--entry)] disabled:opacity-60"
                  >
                    {notifySaving ? '保存中…' : '保存'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTestNotify()}
                    disabled={notifyTesting}
                    className="flex h-9 items-center justify-center gap-1 rounded-full bg-[var(--accent-soft)] px-4 text-xs font-medium text-[var(--accent)]"
                  >
                    <Send className="h-3 w-3" />
                    <span>测试</span>
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Security / Password */}
          <div>
            <button
              type="button"
              onClick={() => toggleSection('password')}
              className="flex min-h-[46px] w-full items-center justify-between text-left"
            >
              <span className="text-sm font-medium text-[var(--primary)]">修改登录密码</span>
              {openSection === 'password' ? (
                <ChevronDown className="h-4 w-4 text-[var(--secondary)]" />
              ) : (
                <ChevronRight className="h-4 w-4 text-[var(--secondary)]" />
              )}
            </button>
            {openSection === 'password' && (
              <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-2.5 pb-4">
                <div className="relative flex items-center">
                  <input
                    type={showNewPwd ? 'text' : 'password'}
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    placeholder="新密码（至少 8 位）"
                    className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--entry)] pl-3 pr-10 font-mono text-xs text-[var(--primary)]"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPwd((v) => !v)}
                    className="absolute right-1 flex h-8 w-8 items-center justify-center text-[var(--secondary)]"
                  >
                    {showNewPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <input
                  type={showNewPwd ? 'text' : 'password'}
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  placeholder="确认新密码"
                  className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 font-mono text-xs text-[var(--primary)]"
                  required
                />
                {pwdBanner && (
                  <div
                    className="rounded-xl px-3 py-1.5 text-xs"
                    style={{
                      backgroundColor: pwdBanner.ok ? 'var(--ok-soft)' : 'var(--danger-soft)',
                      color: pwdBanner.ok ? 'var(--ok)' : 'var(--danger)',
                    }}
                  >
                    {pwdBanner.text}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={pwdSaving}
                  className="flex h-9 w-full items-center justify-center rounded-full bg-[var(--accent)] text-xs font-medium text-[var(--entry)] disabled:opacity-60"
                >
                  {pwdSaving ? '保存中…' : '更新密码'}
                </button>
              </form>
            )}
          </div>

          {/* One-tap PWA / Web Client Update */}
          <div className="flex min-h-[46px] items-center justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-medium text-[var(--primary)]">网页客户端</span>
              {serverInfo?.version && (
                <span className="font-mono text-[11px] text-[var(--secondary)]">v{serverInfo.version}</span>
              )}
            </div>
            <button
              type="button"
              disabled={updatingApp}
              onClick={() => {
                setUpdatingApp(true);
                void forceReloadWebApp();
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--entry)] px-3 text-xs font-medium text-[var(--accent)] active:bg-[var(--accent-soft)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${updatingApp ? 'animate-spin' : ''}`} />
              <span>{updatingApp ? '更新中…' : '一键更新'}</span>
            </button>
          </div>
        </section>
      </div>

      {/* Add / Edit Server Modal */}
      {visible && addSheetProps.open && (
        <PairingSheet
          isModal
          initialId={addSheetProps.initialId}
          initialUrl={addSheetProps.initialUrl}
          initialName={addSheetProps.initialName}
          initialToken={addSheetProps.initialToken}
          onCancel={() => setAddSheetProps({ open: false })}
          onSuccess={(profile) => {
            onUpsertServer(profile);
            setAddSheetProps({ open: false });
          }}
        />
      )}

      {/* Pairing QR Modal */}
      {pairingModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-4 backdrop-blur-xs sm:items-center">
          <div className="pd-surface w-full max-w-sm rounded-2xl p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-head text-base font-bold text-[var(--primary)]">扫码配对</span>
              <button
                type="button"
                onClick={() => setPairingModal(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex justify-center rounded-xl bg-white p-4">
              <img
                src={`data:image/svg+xml;utf8,${encodeURIComponent(pairingModal.qrSvg)}`}
                alt="PocketDeck Pairing QR"
                className="h-52 w-52"
              />
            </div>
            <button
              type="button"
              onClick={() => copyText('uri', pairingModal.pairingUri)}
              className="mt-3 flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-[var(--accent-soft)] text-xs font-medium text-[var(--accent)]"
            >
              {copiedKey === 'uri' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              <span>{copiedKey === 'uri' ? '已复制配对链接' : '复制配对链接'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
