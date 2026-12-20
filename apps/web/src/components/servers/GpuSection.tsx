import type { GpuMetric, RemoteGpuResponse } from '@pocket-deck/shared';
import {
  Check,
  ChevronDown,
  Cpu,
  Loader2,
  RefreshCw,
  Search,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CanonicalSshHost } from '../../lib/ssh-hosts';

export interface GpuTargetOption {
  id: string;
  label: string;
  kind: 'local' | 'ssh';
  sshAlias?: string;
  host?: CanonicalSshHost;
}

export interface GpuOptionSummary {
  tone: 'ok' | 'warn' | 'danger' | 'idle';
  statusLabel: string;
  gpuCount: number;
  avgUtil: number | null;
}

export function formatShortGpuModel(name: string): string {
  return name
    .replace(/^NVIDIA\s+/i, '')
    .replace(/^GeForce\s+/i, '')
    .replace(/^Tesla\s+/i, '')
    .trim();
}

export function formatSshEndpoint(host?: CanonicalSshHost, fallbackAlias?: string): string {
  if (!host) return fallbackAlias || '';
  const target = host.hostname?.trim() || host.alias || fallbackAlias || '';
  if (!target) return '';
  const prefix = host.user ? `${host.user}@` : '';
  const portSuffix = host.port && host.port !== 22 ? `:${host.port}` : '';
  return `${prefix}${target}${portSuffix}`;
}

export function formatGpuMemoryGiB(usedMiB: number, totalMiB: number): string {
  const usedGiB = (usedMiB / 1024).toFixed(1);
  const totalRatio = totalMiB / 1024;
  const totalGiB = Number.isInteger(totalRatio) ? totalRatio.toFixed(0) : totalRatio.toFixed(1);
  return `${usedGiB}/${totalGiB} GiB`;
}

export function filterGpuTargets(options: GpuTargetOption[], rawQuery: string): GpuTargetOption[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return options;
  return options.filter((opt) => {
    const fields = [
      opt.label,
      opt.sshAlias,
      opt.host?.hostname,
      opt.host?.user,
      opt.host?.proxyJump,
      ...(opt.host?.otherAliases ?? []),
    ];
    return fields.some((f) => Boolean(f && f.toLowerCase().includes(q)));
  });
}

export function summarizeGpuOptionStatus(
  option: GpuTargetOption,
  localGpus: GpuMetric[],
  remoteGpuMap: Record<string, RemoteGpuResponse>,
  loadingAlias: string | null,
): GpuOptionSummary {
  if (option.kind === 'local') {
    const avgUtil =
      localGpus.length > 0
        ? Math.round(localGpus.reduce((sum, g) => sum + g.utilPercent, 0) / localGpus.length)
        : null;
    return {
      tone: 'ok',
      statusLabel: localGpus.length > 0 ? `${localGpus.length} 卡` : '本机',
      gpuCount: localGpus.length,
      avgUtil,
    };
  }

  const alias = option.sshAlias || '';
  const remote = alias ? remoteGpuMap[alias] : undefined;
  if (loadingAlias === alias && !remote) {
    return { tone: 'warn', statusLabel: '查询中', gpuCount: 0, avgUtil: null };
  }
  if (!remote) {
    return { tone: 'idle', statusLabel: '待查询', gpuCount: 0, avgUtil: null };
  }
  if (remote.error || !remote.online) {
    return { tone: 'danger', statusLabel: '离线', gpuCount: 0, avgUtil: null };
  }
  const avgUtil =
    remote.gpus.length > 0
      ? Math.round(remote.gpus.reduce((sum, g) => sum + g.utilPercent, 0) / remote.gpus.length)
      : null;
  return {
    tone: 'ok',
    statusLabel: remote.gpus.length > 0 ? `${remote.gpus.length} 卡` : '0 卡',
    gpuCount: remote.gpus.length,
    avgUtil,
  };
}

function toneDotColor(tone: GpuOptionSummary['tone']): string {
  switch (tone) {
    case 'ok':
      return 'var(--ok)';
    case 'warn':
      return 'var(--warn)';
    case 'danger':
      return 'var(--danger)';
    default:
      return 'var(--tertiary)';
  }
}

function formatProcessMem(usedMemMiB: number): string {
  if (usedMemMiB >= 1024) {
    return `${(usedMemMiB / 1024).toFixed(1)}G`;
  }
  return `${Math.round(usedMemMiB)}M`;
}

function buildSelectedSubtitle(
  selected: GpuTargetOption,
  displayedGpus: GpuMetric[],
  remoteGpu?: RemoteGpuResponse,
): string {
  if (selected.kind === 'local') {
    const firstModel = displayedGpus[0]?.name ? formatShortGpuModel(displayedGpus[0].name) : '';
    return firstModel ? `本机直连 · ${firstModel}` : '本机直连';
  }
  const parts: string[] = [];
  const endpoint = formatSshEndpoint(selected.host, selected.sshAlias);
  if (endpoint) parts.push(endpoint);
  if (selected.host?.proxyJump) parts.push(`via ${selected.host.proxyJump}`);
  if (remoteGpu?.checkedAt) {
    const d = new Date(remoteGpu.checkedAt);
    if (!Number.isNaN(d.getTime())) {
      parts.push(
        d.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      );
    }
  }
  return parts.join(' · ') || 'SSH 节点';
}

export interface GpuSectionProps {
  options: GpuTargetOption[];
  selected: GpuTargetOption;
  localGpus: GpuMetric[];
  displayedGpus: GpuMetric[];
  remoteGpuMap: Record<string, RemoteGpuResponse>;
  selectedRemoteGpu?: RemoteGpuResponse;
  loadingAlias: string | null;
  isSelectedLoading: boolean;
  onOpenPicker: () => void;
  onOpenSshTerminal: (alias: string) => void;
  onRefresh: () => void;
}

export function GpuSection({
  options,
  selected,
  localGpus,
  displayedGpus,
  remoteGpuMap,
  selectedRemoteGpu,
  loadingAlias,
  isSelectedLoading,
  onOpenPicker,
  onOpenSshTerminal,
  onRefresh,
}: GpuSectionProps) {
  const canSwitch = options.length > 1;
  const summary = summarizeGpuOptionStatus(selected, localGpus, remoteGpuMap, loadingAlias);
  const subtitle = buildSelectedSubtitle(selected, displayedGpus, selectedRemoteGpu);
  const processes = selectedRemoteGpu?.processes ?? [];

  const headerContent = (
    <>
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${isSelectedLoading ? 'animate-pulse' : ''}`}
        style={{ backgroundColor: toneDotColor(isSelectedLoading ? 'warn' : summary.tone) }}
      />
      <Cpu className="h-4 w-4 shrink-0 text-[var(--accent)]" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-head truncate text-[14px] font-bold text-[var(--primary)]">
            {selected.label}
          </span>
          <span className="shrink-0 rounded-full bg-[var(--code-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--secondary)]">
            {selected.kind === 'local' ? '本机' : 'SSH'}
          </span>
          {displayedGpus.length > 0 && (
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--secondary)]">
              {displayedGpus.length} 卡
            </span>
          )}
        </div>
        <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--secondary)]">{subtitle}</div>
      </div>
      {canSwitch && (
        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
          <span>切换</span>
          <ChevronDown className="h-3 w-3" />
        </span>
      )}
    </>
  );

  return (
    <div className="pd-surface rounded-2xl p-3">
      {/* Selector Header */}
      <div className="flex items-center justify-between gap-2">
        {canSwitch ? (
          <button
            type="button"
            onClick={onOpenPicker}
            aria-label="选择 GPU 机器"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1.5 py-1 text-left transition active:bg-[var(--code-bg)]"
          >
            {headerContent}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 px-1 py-1">{headerContent}</div>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          {selected.kind === 'ssh' && selected.sshAlias && (
            <button
              type="button"
              onClick={() => onOpenSshTerminal(selected.sshAlias!)}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--theme)] px-2.5 text-[11px] font-medium text-[var(--accent)] active:bg-[var(--accent-soft)]"
            >
              <TerminalIcon className="h-3 w-3" />
              <span>终端</span>
            </button>
          )}
          <button
            type="button"
            disabled={isSelectedLoading}
            onClick={onRefresh}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--theme)] text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)] disabled:opacity-50"
            title="刷新 GPU 状态"
            aria-label="刷新 GPU 状态"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSelectedLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Telemetry Body */}
      {isSelectedLoading && displayedGpus.length === 0 ? (
        <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 py-3 text-xs text-[var(--secondary)]">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
          <span>正在查询 {selected.label} GPU…</span>
        </div>
      ) : selectedRemoteGpu?.error ? (
        <div
          className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs"
          style={{
            borderColor: 'color-mix(in srgb, var(--danger) 30%, var(--border))',
            backgroundColor: 'var(--danger-soft)',
            color: 'var(--danger)',
          }}
        >
          <span className="min-w-0 flex-1 break-words leading-relaxed">{selectedRemoteGpu.error}</span>
          <button
            type="button"
            onClick={onRefresh}
            className="h-7 shrink-0 rounded-full bg-[var(--entry)] px-2.5 text-[11px] font-medium text-[var(--danger)] active:opacity-75"
          >
            重试
          </button>
        </div>
      ) : displayedGpus.length > 0 ? (
        <div className="mt-2.5 space-y-2">
          <div className={displayedGpus.length === 1 ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-2 gap-2'}>
            {displayedGpus.map((gpu) => {
              const vramPct = gpu.memTotalMiB > 0 ? Math.round((gpu.memUsedMiB / gpu.memTotalMiB) * 100) : 0;
              const shortModel = formatShortGpuModel(gpu.name);
              const utilColor =
                gpu.utilPercent >= 90
                  ? 'var(--warm)'
                  : gpu.utilPercent > 0
                    ? 'var(--accent)'
                    : 'var(--secondary)';
              const barColor =
                vramPct >= 92 ? 'var(--danger)' : vramPct >= 80 ? 'var(--warm)' : 'var(--accent)';
              return (
                <div
                  key={gpu.index}
                  className="rounded-xl border border-[var(--border)] bg-[var(--theme)] p-2.5"
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-[11px]">
                    <span className="font-semibold text-[var(--primary)]">GPU {gpu.index}</span>
                    <span className="font-medium" style={{ color: utilColor }}>
                      {gpu.utilPercent}%{gpu.tempC !== undefined ? ` · ${gpu.tempC}°C` : ''}
                    </span>
                  </div>
                  {shortModel && (
                    <div className="mt-0.5 truncate text-[10.5px] text-[var(--secondary)]">{shortModel}</div>
                  )}
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--code-bg)]">
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, vramPct)}%`,
                        backgroundColor: barColor,
                      }}
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[var(--secondary)]">
                    <span className="truncate">{formatGpuMemoryGiB(gpu.memUsedMiB, gpu.memTotalMiB)}</span>
                    <span className="shrink-0">{vramPct}%</span>
                  </div>
                </div>
              );
            })}
          </div>

          {processes.length > 0 && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 py-2">
              <div className="mb-1 flex items-center justify-between text-[10.5px] font-medium text-[var(--secondary)]">
                <span>运行中进程</span>
                <span className="font-mono">{processes.length}</span>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {processes.slice(0, 6).map((proc) => (
                  <div
                    key={`${proc.pid}-${proc.name}`}
                    className="flex items-center justify-between gap-2 py-1 font-mono text-[10.5px]"
                  >
                    <span className="min-w-0 flex-1 truncate text-[var(--primary)]">{proc.name}</span>
                    <span className="shrink-0 text-[var(--secondary)]">#{proc.pid}</span>
                    <span className="shrink-0 text-[var(--accent)]">{formatProcessMem(proc.usedMemMiB)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : selected.kind === 'ssh' && selectedRemoteGpu ? (
        <div className="mt-2.5 rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 py-2.5 text-xs text-[var(--secondary)]">
          {selected.label} 在线，未检测到 NVIDIA GPU
        </div>
      ) : null}
    </div>
  );
}

export interface GpuMachinePickerModalProps {
  open: boolean;
  options: GpuTargetOption[];
  selectedId: string;
  localGpus: GpuMetric[];
  remoteGpuMap: Record<string, RemoteGpuResponse>;
  loadingAlias: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}

export function GpuMachinePickerModal({
  open,
  options,
  selectedId,
  localGpus,
  remoteGpuMap,
  loadingAlias,
  onSelect,
  onClose,
}: GpuMachinePickerModalProps) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  if (!open) return null;

  const filtered = filterGpuTargets(options, query);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="选择 GPU 机器"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pd-surface flex max-h-[82dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl shadow-2xl sm:rounded-2xl"
      >
        <div className="flex shrink-0 justify-center pt-2.5 sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2.5 pb-2 sm:px-5 sm:pt-4">
          <div className="flex items-center gap-2">
            <h3 className="font-head text-[17px] font-bold text-[var(--primary)]">选择 GPU 机器</h3>
            <span className="rounded-full bg-[var(--code-bg)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--secondary)]">
              {options.length} 台
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {options.length >= 6 && (
          <div className="shrink-0 px-4 pb-2.5 sm:px-5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--secondary)]" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选别名、主机名或跳板机…"
                className="h-9 w-full rounded-full border border-[var(--border)] bg-[var(--theme)] pl-8 pr-8 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2 flex h-6 w-6 items-center justify-center rounded-full text-[var(--secondary)]"
                  aria-label="清除搜索"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="scrollbar-thin min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-5 sm:px-5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--secondary)]">没有匹配的 GPU 机器</div>
          ) : (
            filtered.map((opt) => {
              const isSelected = opt.id === selectedId;
              const summary = summarizeGpuOptionStatus(opt, localGpus, remoteGpuMap, loadingAlias);
              const isLoading = opt.kind === 'ssh' && loadingAlias === opt.sshAlias;
              const endpoint =
                opt.kind === 'local'
                  ? localGpus[0]?.name
                    ? formatShortGpuModel(localGpus[0].name)
                    : '当前后端节点'
                  : formatSshEndpoint(opt.host, opt.sshAlias);
              const extraMeta = opt.host?.proxyJump ? `via ${opt.host.proxyJump}` : '';
              const metaLine = [endpoint, extraMeta].filter(Boolean).join(' · ');

              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    onSelect(opt.id);
                    onClose();
                  }}
                  className="flex min-h-[54px] w-full items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition active:scale-[0.99] active:opacity-80"
                  style={{
                    borderColor: isSelected ? 'var(--accent)' : 'var(--border)',
                    backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--theme)',
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${isLoading ? 'animate-pulse' : ''}`}
                      style={{ backgroundColor: toneDotColor(isLoading ? 'warn' : summary.tone) }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-head truncate text-[14px] font-bold text-[var(--primary)]">
                          {opt.label}
                        </span>
                        <span className="rounded-full bg-[var(--code-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--secondary)]">
                          {opt.kind === 'local' ? '本机' : 'SSH'}
                        </span>
                        {opt.host && opt.host.otherAliases.length > 0 && (
                          <span className="rounded-full bg-[var(--code-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--secondary)]">
                            {opt.host.otherAliases.slice(0, 2).join(', ')}
                          </span>
                        )}
                        {isSelected && (
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{ backgroundColor: 'var(--accent)', color: 'var(--entry)' }}
                          >
                            当前
                          </span>
                        )}
                      </div>
                      {metaLine && (
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--secondary)]">
                          {metaLine}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {isLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                    ) : summary.tone === 'danger' ? (
                      <span
                        className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                        style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                      >
                        {summary.statusLabel}
                      </span>
                    ) : (
                      <span className="font-mono text-[11px] text-[var(--secondary)]">
                        {summary.avgUtil !== null
                          ? `${summary.statusLabel} · ${summary.avgUtil}%`
                          : summary.statusLabel}
                      </span>
                    )}
                    {isSelected && <Check className="h-4 w-4 text-[var(--accent)]" />}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
