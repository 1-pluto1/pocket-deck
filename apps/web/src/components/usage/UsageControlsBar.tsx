import { useEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { UsageMachineFeed } from '@pocket-deck/shared';
import {
  fmtTok,
  formatSyncTime,
  machineDisplayLabel,
  type UsageMetric,
  type UsageRange,
} from '../../lib/usage-analytics';
import type { MachineUsageSummary } from './types';

const RANGE_OPTIONS: Array<[UsageRange, string]> = [
  ['today', '今日'],
  ['7d', '7天'],
  ['30d', '30天'],
  ['all', '累计'],
];

const METRIC_OPTIONS: Array<[UsageMetric, string]> = [
  ['cost', '花费'],
  ['tokens', 'Token'],
];

export interface UsageControlsBarProps {
  range: UsageRange;
  onSelectRange: (range: UsageRange) => void;
  metric: UsageMetric;
  onSelectMetric: (metric: UsageMetric) => void;
  showMetricToggle?: boolean;
  machineTotals: MachineUsageSummary[];
  activeMachine: UsageMachineFeed | null;
  allMachinesTotalTokens: number;
  machineMenuOpen: boolean;
  onSetMachineMenuOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  onSelectMachine: (machineId: string | null) => void;
}

export function UsageControlsBar({
  range,
  onSelectRange,
  metric,
  onSelectMetric,
  showMetricToggle = true,
  machineTotals,
  activeMachine,
  allMachinesTotalTokens,
  machineMenuOpen,
  onSetMachineMenuOpen,
  onSelectMachine,
}: UsageControlsBarProps) {
  const machineMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!machineMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (machineMenuRef.current && !machineMenuRef.current.contains(e.target as Node)) {
        onSetMachineMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSetMachineMenuOpen(false);
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [machineMenuOpen, onSetMachineMenuOpen]);

  const showMachinePicker = machineTotals.length > 1;

  return (
    <div className="pd-usage-controls">
      <div className="pd-usage-tabs shrink-0" role="group" aria-label="时间范围">
        {RANGE_OPTIONS.map(([val, label]) => (
          <button
            key={val}
            type="button"
            aria-pressed={range === val}
            onClick={() => onSelectRange(val)}
            className={`pd-usage-tab whitespace-nowrap ${range === val ? 'is-active' : ''}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {showMachinePicker && (
          <div ref={machineMenuRef} className="pd-usage-dropdown">
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={machineMenuOpen}
              onClick={(e) => {
                e.stopPropagation();
                onSetMachineMenuOpen((v) => !v);
              }}
              className={`pd-usage-toggle ${activeMachine ? 'is-active' : ''}`}
            >
              <span className="max-w-[96px] truncate">
                {activeMachine ? machineDisplayLabel(activeMachine) : '全部机器'}
              </span>
              <ChevronDown
                className={`h-3 w-3 opacity-75 transition-transform ${machineMenuOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {machineMenuOpen && (
              <div className="pd-usage-dropdown-menu" role="listbox" aria-label="选择机器">
                <button
                  type="button"
                  role="option"
                  aria-selected={!activeMachine}
                  onClick={() => onSelectMachine(null)}
                  className={`pd-usage-dropdown-item ${!activeMachine ? 'is-selected' : ''}`}
                >
                  <span className="pd-usage-dropdown-item-main">
                    <span className="pd-usage-dropdown-item-name">全部机器</span>
                    <span className="pd-usage-dropdown-item-sub">
                      {fmtTok(allMachinesTotalTokens)} tokens
                    </span>
                  </span>
                  {!activeMachine && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
                {machineTotals.map(({ machine, label, allTokens }) => {
                  const selected = activeMachine?.id === machine.id;
                  return (
                    <button
                      key={machine.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => onSelectMachine(machine.id)}
                      className={`pd-usage-dropdown-item ${selected ? 'is-selected' : ''}`}
                    >
                      <span className="pd-usage-dropdown-item-main">
                        <span className="pd-usage-dropdown-item-name">{label}</span>
                        <span className="pd-usage-dropdown-item-sub">
                          {fmtTok(allTokens)} · {formatSyncTime(machine.updatedAt)}
                        </span>
                      </span>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {showMetricToggle && (
          <div className="pd-usage-tabs shrink-0" role="group" aria-label="度量指标">
            {METRIC_OPTIONS.map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={metric === val}
                onClick={() => onSelectMetric(val)}
                className={`pd-usage-tab whitespace-nowrap ${metric === val ? 'is-active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
