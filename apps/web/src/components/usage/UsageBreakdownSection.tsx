import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { UsageMachineFeed } from '@pocket-deck/shared';
import {
  fmtInt,
  fmtMs,
  fmtPct,
  fmtTok,
  fmtTps,
  fmtUsd,
  formatSyncTime,
  speedTierLabel,
  type BreakdownTab,
  type LeaderboardSort,
  type ModelLeaderboardRow,
  type UsageBucket,
  type UsageMetric,
} from '../../lib/usage-analytics';
import { ModelDetailPanel } from './ModelDetailPanel';
import type { HarnessSpeedSummary, MachineUsageSummary } from './types';

const SORT_OPTIONS: Array<[LeaderboardSort, string]> = [
  ['tps', '速度 TPS'],
  ['cost', '花费'],
  ['tokens', '用量'],
];

const PREVIEW_LIMIT = 8;

export interface UsageBreakdownSectionProps {
  metric: UsageMetric;
  sortBy: LeaderboardSort;
  onChangeSortBy: (next: LeaderboardSort) => void;
  leaderboard: ModelLeaderboardRow[];
  harnessBuckets: UsageBucket[];
  harnessSpeedMap: Map<string, HarnessSpeedSummary>;
  machineTotals: MachineUsageSummary[];
  activeMachine: UsageMachineFeed | null;
  harnessFilter: string | null;
  modelFilter: string | null;
  expandedModel: string | null;
  onToggleExpandModel: (model: string) => void;
  onToggleModelFilter: (model: string) => void;
  onToggleHarnessFilter: (harness: string) => void;
  onToggleMachineFilter: (machineId: string | null) => void;
}

export function UsageBreakdownSection({
  metric,
  sortBy,
  onChangeSortBy,
  leaderboard,
  harnessBuckets,
  harnessSpeedMap,
  machineTotals,
  activeMachine,
  harnessFilter,
  modelFilter,
  expandedModel,
  onToggleExpandModel,
  onToggleModelFilter,
  onToggleHarnessFilter,
  onToggleMachineFilter,
}: UsageBreakdownSectionProps) {
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>('models');
  const [showAllRows, setShowAllRows] = useState(false);

  const maxLbTps = Math.max(1, ...leaderboard.map((r) => r.p50Tps ?? 0));
  const maxLbP90 = Math.max(1, ...leaderboard.map((r) => r.p90Tps ?? r.p50Tps ?? 0));
  const maxLbTokens = Math.max(1, ...leaderboard.map((r) => r.totalTokens));
  const maxLbCost = Math.max(1e-6, ...leaderboard.map((r) => r.costUsd));
  const totalLbTokens = leaderboard.reduce((s, r) => s + r.totalTokens, 0);
  const totalLbCost = leaderboard.reduce((s, r) => s + r.costUsd, 0);

  const harnessMetricTotal = harnessBuckets.reduce(
    (s, b) => s + (metric === 'cost' ? b.costUsd : b.totalTokens),
    0,
  );
  const maxHarnessVal = Math.max(
    1e-6,
    ...harnessBuckets.map((b) => (metric === 'cost' ? b.costUsd : b.totalTokens)),
  );

  const machineMetricTotal = machineTotals.reduce(
    (s, m) => s + (metric === 'cost' ? m.periodCostUsd : m.periodTokens),
    0,
  );
  const maxMachineVal = Math.max(
    1e-6,
    ...machineTotals.map((m) => (metric === 'cost' ? m.periodCostUsd : m.periodTokens)),
  );

  const visibleLeaderboard = showAllRows ? leaderboard : leaderboard.slice(0, PREVIEW_LIMIT);
  const visibleHarnesses = showAllRows ? harnessBuckets : harnessBuckets.slice(0, PREVIEW_LIMIT);
  const visibleMachines = showAllRows ? machineTotals : machineTotals.slice(0, PREVIEW_LIMIT);

  return (
    <section className="pd-usage-section">
      <div className="pd-usage-section-head">
        <div className="flex flex-wrap items-center gap-3">
          <h2>花费与效率明细</h2>
          <div className="pd-usage-tabs pd-usage-tabs-sm" role="group" aria-label="明细维度">
            <button
              type="button"
              aria-pressed={breakdownTab === 'models'}
              onClick={() => {
                setBreakdownTab('models');
                setShowAllRows(false);
              }}
              className={`pd-usage-tab ${breakdownTab === 'models' ? 'is-active' : ''}`}
            >
              模型测速
            </button>
            <button
              type="button"
              aria-pressed={breakdownTab === 'harnesses'}
              onClick={() => {
                setBreakdownTab('harnesses');
                setShowAllRows(false);
              }}
              className={`pd-usage-tab ${breakdownTab === 'harnesses' ? 'is-active' : ''}`}
            >
              工具
            </button>
            {machineTotals.length > 0 && (
              <button
                type="button"
                aria-pressed={breakdownTab === 'machines'}
                onClick={() => {
                  setBreakdownTab('machines');
                  setShowAllRows(false);
                }}
                className={`pd-usage-tab ${breakdownTab === 'machines' ? 'is-active' : ''}`}
              >
                机器
              </button>
            )}
          </div>
        </div>

        {breakdownTab === 'models' ? (
          <div className="pd-usage-tabs pd-usage-tabs-sm" role="group" aria-label="模型排序">
            {SORT_OPTIONS.map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={sortBy === val}
                onClick={() => onChangeSortBy(val)}
                className={`pd-usage-tab ${sortBy === val ? 'is-active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
        ) : (
          <span className="pd-usage-section-meta">点击条目可只看该维</span>
        )}
      </div>

      {/* Tab A: Models & Speed Leaderboard */}
      {breakdownTab === 'models' &&
        (leaderboard.length === 0 ? (
          <p className="pd-usage-empty">当前筛选范围内暂无模型用量或测速记录。</p>
        ) : (
          <>
            <div className="pd-usage-rows">
              {visibleLeaderboard.map((row) => {
                const isExpanded = expandedModel === row.model;
                const isFiltered = modelFilter === row.model;
                const isDimmed = Boolean(modelFilter) && !isFiltered;

                let barPct = 0;
                let barCls = 'pd-usage-row-bar';
                if (sortBy === 'tps') {
                  barPct =
                    row.hasSpeed && row.p50Tps
                      ? Math.max(2, (row.p50Tps / maxLbTps) * 100)
                      : 0;
                  barCls = `pd-usage-row-bar tier-${row.tier}`;
                } else if (sortBy === 'cost') {
                  barPct =
                    row.costUsd > 0 ? Math.max(1.5, (row.costUsd / maxLbCost) * 100) : 0;
                } else {
                  barPct =
                    row.totalTokens > 0
                      ? Math.max(1.5, (row.totalTokens / maxLbTokens) * 100)
                      : 0;
                }

                let primaryMetric = '—';
                let shareTag = '';
                const subParts: string[] = [];
                if (sortBy === 'tps') {
                  primaryMetric = row.hasSpeed ? fmtTps(row.p50Tps) : '—';
                  shareTag = row.hasSpeed ? 'P50' : '';
                  const ttft = row.p50TtftMs ?? row.avgTtftMs;
                  if (ttft !== undefined) subParts.push(`TTFT ${fmtMs(ttft)}`);
                  if (row.samples > 0) subParts.push(`n=${fmtInt(row.samples)}`);
                  if (row.costUsd > 0) subParts.push(fmtUsd(row.costUsd));
                  else if (row.totalTokens > 0) subParts.push(fmtTok(row.totalTokens));
                } else if (sortBy === 'cost') {
                  primaryMetric = fmtUsd(row.costUsd);
                  shareTag = fmtPct(row.costUsd, totalLbCost);
                  if (row.totalTokens > 0) subParts.push(fmtTok(row.totalTokens));
                  if (row.hasSpeed) subParts.push(fmtTps(row.p50Tps));
                  if (row.turns > 0) subParts.push(`${fmtInt(row.turns)} 轮`);
                } else {
                  primaryMetric = fmtTok(row.totalTokens);
                  shareTag = fmtPct(row.totalTokens, totalLbTokens);
                  if (row.costUsd > 0) subParts.push(fmtUsd(row.costUsd));
                  if (row.hasSpeed) subParts.push(fmtTps(row.p50Tps));
                  if (row.turns > 0) subParts.push(`${fmtInt(row.turns)} 轮`);
                }

                return (
                  <div key={row.model} className="pd-usage-row-group">
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      onClick={() => onToggleExpandModel(row.model)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onToggleExpandModel(row.model);
                        }
                      }}
                      className={`pd-usage-row ${isExpanded || isFiltered ? 'is-selected' : ''} ${
                        isDimmed ? 'is-dimmed' : ''
                      }`}
                    >
                      <div className="pd-usage-row-name-wrap">
                        <span
                          className={`pd-usage-tier-dot tier-${row.tier}`}
                          title={speedTierLabel(row.tier)}
                          aria-hidden="true"
                        />
                        <span className="pd-usage-row-name" title={row.model}>
                          {row.model}
                        </span>
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--secondary)] opacity-70" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--secondary)] opacity-50" />
                        )}
                      </div>

                      <div className="pd-usage-row-bar-wrap" aria-hidden="true">
                        <div
                          className={barCls}
                          style={{ width: `${barPct.toFixed(2)}%` }}
                        />
                      </div>

                      <div className="pd-usage-row-meta">
                        <span className="pd-usage-row-tok">
                          {shareTag && sortBy !== 'tps' && (
                            <span className="mr-1.5 text-[11.5px] font-normal text-[var(--secondary)]">
                              {shareTag}
                            </span>
                          )}
                          {primaryMetric}
                          {shareTag && sortBy === 'tps' && (
                            <span className="ml-1 text-[10.5px] font-normal text-[var(--secondary)]">
                              {shareTag}
                            </span>
                          )}
                        </span>
                        <span className="pd-usage-row-sub">
                          {subParts.join(' · ') || '无样本'}
                        </span>
                      </div>
                    </div>

                    {isExpanded && (
                      <ModelDetailPanel
                        row={row}
                        scaleMaxTps={maxLbP90}
                        isFiltered={isFiltered}
                        harnessFilter={harnessFilter}
                        onToggleModelFilter={onToggleModelFilter}
                        onToggleHarnessFilter={onToggleHarnessFilter}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {leaderboard.length > PREVIEW_LIMIT && (
              <button
                type="button"
                aria-expanded={showAllRows}
                onClick={() => setShowAllRows((v) => !v)}
                className="pd-usage-expand-btn"
              >
                {showAllRows ? '收起' : `展开全部 (${leaderboard.length})`}
              </button>
            )}
          </>
        ))}

      {/* Tab B: By Harness Breakdown */}
      {breakdownTab === 'harnesses' &&
        (harnessBuckets.length === 0 ? (
          <p className="pd-usage-empty">当前筛选范围内暂无工具用量记录。</p>
        ) : (
          <>
            <div className="pd-usage-rows">
              {visibleHarnesses.map((item) => {
                const isSelected = harnessFilter === item.name;
                const isDimmed = Boolean(harnessFilter) && !isSelected;
                const val = metric === 'cost' ? item.costUsd : item.totalTokens;
                const barPct = val > 0 ? Math.max(1.5, (val / maxHarnessVal) * 100) : 0;
                const hSpeed = harnessSpeedMap.get(item.name);

                return (
                  <div key={item.name} className="pd-usage-row-group">
                    <div
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() => onToggleHarnessFilter(item.name)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onToggleHarnessFilter(item.name);
                        }
                      }}
                      className={`pd-usage-row is-warm ${isSelected ? 'is-selected' : ''} ${
                        isDimmed ? 'is-dimmed' : ''
                      }`}
                    >
                      <div className="pd-usage-row-name-wrap">
                        <span className="pd-usage-row-name" title={item.name}>
                          {item.name}
                        </span>
                      </div>

                      <div className="pd-usage-row-bar-wrap" aria-hidden="true">
                        <div
                          className="pd-usage-row-bar is-warm"
                          style={{ width: `${barPct.toFixed(2)}%` }}
                        />
                      </div>

                      <div className="pd-usage-row-meta">
                        <span className="pd-usage-row-tok">
                          <span className="mr-1.5 text-[11.5px] font-normal text-[var(--secondary)]">
                            {fmtPct(val, harnessMetricTotal)}
                          </span>
                          {metric === 'cost'
                            ? fmtUsd(item.costUsd)
                            : fmtTok(item.totalTokens)}
                        </span>
                        <span className="pd-usage-row-sub">
                          {metric === 'cost'
                            ? fmtTok(item.totalTokens)
                            : fmtUsd(item.costUsd)}
                          {' · '}
                          {fmtInt(item.turns)} 轮
                          {hSpeed ? ` · ${fmtTps(hSpeed.p50Tps)}` : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {harnessBuckets.length > PREVIEW_LIMIT && (
              <button
                type="button"
                aria-expanded={showAllRows}
                onClick={() => setShowAllRows((v) => !v)}
                className="pd-usage-expand-btn"
              >
                {showAllRows ? '收起' : `展开全部 (${harnessBuckets.length})`}
              </button>
            )}
          </>
        ))}

      {/* Tab C: By Machine Breakdown */}
      {breakdownTab === 'machines' &&
        (machineTotals.length === 0 ? (
          <p className="pd-usage-empty">当前未配置多机数据源。</p>
        ) : (
          <>
            <div className="pd-usage-rows">
              {visibleMachines.map((m) => {
                const isSelected = activeMachine?.id === m.machine.id;
                const isDimmed = Boolean(activeMachine) && !isSelected;
                const val = metric === 'cost' ? m.periodCostUsd : m.periodTokens;
                const barPct = val > 0 ? Math.max(1.5, (val / maxMachineVal) * 100) : 0;

                return (
                  <div key={m.machine.id} className="pd-usage-row-group">
                    <div
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() => onToggleMachineFilter(m.machine.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onToggleMachineFilter(m.machine.id);
                        }
                      }}
                      className={`pd-usage-row ${isSelected ? 'is-selected' : ''} ${
                        isDimmed ? 'is-dimmed' : ''
                      }`}
                    >
                      <div className="pd-usage-row-name-wrap">
                        <span className="pd-usage-row-name" title={m.label}>
                          {m.label}
                        </span>
                      </div>

                      <div className="pd-usage-row-bar-wrap" aria-hidden="true">
                        <div
                          className="pd-usage-row-bar"
                          style={{ width: `${barPct.toFixed(2)}%` }}
                        />
                      </div>

                      <div className="pd-usage-row-meta">
                        <span className="pd-usage-row-tok">
                          <span className="mr-1.5 text-[11.5px] font-normal text-[var(--secondary)]">
                            {fmtPct(val, machineMetricTotal)}
                          </span>
                          {metric === 'cost'
                            ? fmtUsd(m.periodCostUsd)
                            : fmtTok(m.periodTokens)}
                        </span>
                        <span className="pd-usage-row-sub">
                          {metric === 'cost'
                            ? fmtTok(m.periodTokens)
                            : fmtUsd(m.periodCostUsd)}
                          {' · '}
                          {fmtInt(m.periodTurns)} 轮 · {formatSyncTime(m.machine.updatedAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {machineTotals.length > PREVIEW_LIMIT && (
              <button
                type="button"
                aria-expanded={showAllRows}
                onClick={() => setShowAllRows((v) => !v)}
                className="pd-usage-expand-btn"
              >
                {showAllRows ? '收起' : `展开全部 (${machineTotals.length})`}
              </button>
            )}
          </>
        ))}
    </section>
  );
}
