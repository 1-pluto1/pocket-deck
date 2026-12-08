import { useMemo, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import type { DailyTpsPoint, ModelPriceRate, UsageMachineFeed, UsageRow } from '@pocket-deck/shared';
import {
  fmtInt,
  fmtMs,
  fmtRatePct,
  fmtTok,
  fmtTps,
  fmtTpsNum,
  fmtUsd,
  formatDailyTpsReadout,
  formatShortMd,
  machineDisplayLabel,
  speedTierLabel,
  type DailySplitBy,
  type FilteredSpeedHeadline,
  type LedgerSummary,
  type PeriodDelta,
  type StackedDailyChartData,
  type UsageBucket,
  type UsageMetric,
  type UsageRange,
  type YearActivityMode,
} from '../../lib/usage-analytics';
import { StackedDailyChart, TpsTrendChart, YearActivityChart } from './UsageCharts';
import { UsagePricingSheet } from './UsagePricingSheet';
import type { MachineUsageSummary } from './types';

function periodTitleLabel(range: UsageRange, pinnedDate: string | null, todayYmd: string): string {
  if (pinnedDate) {
    return `单日 · ${formatShortMd(pinnedDate, todayYmd)}`;
  }
  switch (range) {
    case 'today':
      return '今日';
    case '7d':
      return '近 7 天';
    case '30d':
      return '近 30 天';
    default:
      return '累计全部';
  }
}

export interface UsageOverviewSectionProps {
  range: UsageRange;
  metric: UsageMetric;
  todayYmd: string;
  isCompactViewport: boolean;
  displayStats: LedgerSummary;
  periodDelta: PeriodDelta;
  speedHeadline: FilteredSpeedHeadline;
  pricingList: ModelPriceRate[];
  activeModelSet: Set<string>;
  pricingOpen: boolean;
  onTogglePricing: () => void;
  onClosePricing: () => void;
  hasActiveFilter: boolean;
  pinnedDate: string | null;
  hoveredDate: string | null;
  activeMachine: UsageMachineFeed | null;
  harnessFilter: string | null;
  modelFilter: string | null;
  onClearPinnedDate: () => void;
  onToggleMachineFilter: (machineId: string | null) => void;
  onToggleHarnessFilter: (harness: string) => void;
  onToggleModelFilter: (model: string) => void;
  onClearAllFilters: () => void;
  scopedAllTimeRows: UsageRow[];
  stackedDailyChart: StackedDailyChartData;
  splitOptions: Array<{ value: DailySplitBy; label: string }>;
  onChangeSplit: (next: DailySplitBy) => void;
  activeSeriesKey: string | null;
  onToggleSeries: (splitBy: DailySplitBy, key: string) => void;
  tpsSeries: DailyTpsPoint[];
  onHoverDate: (date: string | null) => void;
  onSelectDate: (date: string | null, toggle?: boolean) => void;
  machineTotals: MachineUsageSummary[];
  harnessBuckets: UsageBucket[];
}

export function UsageOverviewSection({
  range,
  metric,
  todayYmd,
  isCompactViewport,
  displayStats,
  periodDelta,
  speedHeadline,
  pricingList,
  activeModelSet,
  pricingOpen,
  onTogglePricing,
  onClosePricing,
  hasActiveFilter,
  pinnedDate,
  hoveredDate,
  activeMachine,
  harnessFilter,
  modelFilter,
  onClearPinnedDate,
  onToggleMachineFilter,
  onToggleHarnessFilter,
  onToggleModelFilter,
  onClearAllFilters,
  scopedAllTimeRows,
  stackedDailyChart,
  splitOptions,
  onChangeSplit,
  activeSeriesKey,
  onToggleSeries,
  tpsSeries,
  onHoverDate,
  onSelectDate,
  machineTotals,
  harnessBuckets,
}: UsageOverviewSectionProps) {
  const [overviewChartTab, setOverviewChartTab] = useState<'trend' | 'tps'>('trend');
  const [yearMode, setYearMode] = useState<YearActivityMode>('daily');

  const activeChartDate = hoveredDate || pinnedDate;

  const overviewReadout = useMemo(() => {
    if (overviewChartTab === 'tps') {
      const target = activeChartDate
        ? tpsSeries.find((p) => p.date === activeChartDate)
        : tpsSeries[tpsSeries.length - 1];
      if (!target) {
        return activeChartDate ? `${activeChartDate} · 无测速样本` : '暂无测速趋势数据';
      }
      return formatDailyTpsReadout(target, target.date);
    }
    if (activeChartDate) {
      const dayPt = stackedDailyChart.days.find((d) => d.date === activeChartDate);
      if (dayPt) {
        return `${formatShortMd(dayPt.date, todayYmd)} · ${fmtUsd(dayPt.costUsd, true)} · ${fmtTok(dayPt.totalTokens)}`;
      }
      return `${formatShortMd(activeChartDate, todayYmd)} · 无记录`;
    }
    if (stackedDailyChart.peakDate) {
      const pk = stackedDailyChart.days.find((d) => d.date === stackedDailyChart.peakDate);
      if (pk && pk.totalValue > 0) {
        return `峰值 ${formatShortMd(pk.date, todayYmd)} · ${metric === 'cost' ? fmtUsd(pk.costUsd, true) : fmtTok(pk.totalTokens)}`;
      }
    }
    return '按日趋势';
  }, [overviewChartTab, activeChartDate, tpsSeries, stackedDailyChart, todayYmd, metric]);

  const promptTotal = displayStats.inputTokens + displayStats.cacheReadTokens + displayStats.cacheWriteTokens;
  const spanDays =
    pinnedDate || range === 'today'
      ? 1
      : range === '7d'
        ? 7
        : range === '30d'
          ? 30
          : Math.max(1, displayStats.activeDays);
  const avgCallsPerDay = displayStats.turns / spanDays;
  const avgOutPerTurn = displayStats.turns > 0 ? displayStats.outputTokens / displayStats.turns : 0;

  return (
    <section className="pd-usage-section pd-usage-overview">
      {/* Overview header line: Period label + Pricing button */}
      <div className="pd-usage-overview-head">
        <span className="pd-usage-overview-title">
          {metric === 'cost' ? '估算花费' : '总用量'} · {periodTitleLabel(range, pinnedDate, todayYmd)}
        </span>

        {pricingList.length > 0 && (
          <button
            type="button"
            onClick={onTogglePricing}
            aria-expanded={pricingOpen}
            className={`pd-usage-link-btn ${pricingOpen ? 'is-active' : ''}`}
          >
            <span>{pricingOpen ? '收起价目' : '价目表'}</span>
            {!pricingOpen && <ChevronRight className="h-3.5 w-3.5 opacity-75" />}
          </button>
        )}
      </div>

      {/* Inline Model Pricing Table Sheet */}
      {pricingOpen && (
        <UsagePricingSheet pricing={pricingList} activeModels={activeModelSet} onClose={onClosePricing} />
      )}

      {/* Hero Figure + Period-over-Period Delta + Right Secondary Strip */}
      <div className="pd-usage-hero-row">
        <div className="pd-usage-hero-left">
          <div className="pd-usage-hero-main">
            <span
              className="pd-usage-hero-val"
              title={`${fmtInt(displayStats.totalTokens)} tokens · ${fmtUsd(displayStats.costUsd, false)}`}
            >
              {metric === 'cost' ? fmtUsd(displayStats.costUsd, true) : fmtTok(displayStats.totalTokens)}
            </span>
            {periodDelta.text && (
              <span className="pd-usage-delta">
                <strong
                  className={
                    periodDelta.trend === 'up'
                      ? 'text-[var(--warm)]'
                      : periodDelta.trend === 'down'
                        ? 'text-[var(--ok)]'
                        : 'text-[var(--primary)]'
                  }
                >
                  {periodDelta.text}
                </strong>
                <span className="text-[var(--secondary)]">{periodDelta.versusLabel}</span>
              </span>
            )}
          </div>
          <div className="pd-usage-hero-sub">
            <span>
              {metric === 'cost'
                ? `${fmtTok(displayStats.totalTokens)} tokens`
                : `折算 ${fmtUsd(displayStats.costUsd, true)}`}
            </span>
            {displayStats.estimatedCacheSavingsUsd >= 0.01 && (
              <span>· 缓存省 {fmtUsd(displayStats.estimatedCacheSavingsUsd, true)}</span>
            )}
            {range === 'all' && displayStats.activeDays > 0 && (
              <span>· 活跃 {fmtInt(displayStats.activeDays)} 天</span>
            )}
          </div>
        </div>

        {/* Right compact 4-stat strip (still.fail tiles layout) */}
        <div className="pd-usage-hero-tiles">
          <div className="pd-usage-tile">
            <span className="pd-usage-tile-val">{fmtTok(promptTotal)}</span>
            <span className="pd-usage-tile-lbl">输入</span>
            <span className="pd-usage-tile-sub">
              {displayStats.inputTokens + displayStats.cacheReadTokens > 0
                ? `缓存命中 ${fmtRatePct(displayStats.cacheHitRate)}`
                : '无缓存读取'}
            </span>
          </div>

          <div className="pd-usage-tile">
            <span className="pd-usage-tile-val">{fmtTok(displayStats.outputTokens)}</span>
            <span className="pd-usage-tile-lbl">输出</span>
            <span className="pd-usage-tile-sub">
              {displayStats.turns > 0 ? `均 ${fmtTok(avgOutPerTurn)}/轮` : '暂无输出'}
            </span>
          </div>

          <div className="pd-usage-tile">
            <span className="pd-usage-tile-val">{fmtInt(displayStats.turns)}</span>
            <span className="pd-usage-tile-lbl">调用轮次</span>
            <span className="pd-usage-tile-sub">
              {pinnedDate || range === 'today'
                ? `${fmtInt(displayStats.sessions)} 会话`
                : `日均 ${fmtInt(avgCallsPerDay)} 次`}
            </span>
          </div>

          <div className="pd-usage-tile">
            <span className="pd-usage-tile-val inline-flex items-center gap-1.5">
              {speedHeadline.tier !== 'none' && (
                <span
                  className={`pd-usage-tier-dot tier-${speedHeadline.tier}`}
                  title={speedTierLabel(speedHeadline.tier)}
                />
              )}
              <span>{speedHeadline.p50Tps ? fmtTps(speedHeadline.p50Tps) : '—'}</span>
            </span>
            <span className="pd-usage-tile-lbl">中位速 P50</span>
            <span className="pd-usage-tile-sub">
              {speedHeadline.p50Tps
                ? speedHeadline.avgTtftMs !== undefined
                  ? `P90 ${fmtTpsNum(speedHeadline.p90Tps)} · TTFT ${fmtMs(speedHeadline.avgTtftMs)}`
                  : speedHeadline.recent1hSamples > 0 && speedHeadline.recent1hP50Tps
                    ? `P90 ${fmtTpsNum(speedHeadline.p90Tps)} · 近1h ${fmtTpsNum(speedHeadline.recent1hP50Tps)}`
                    : `P90 ${fmtTpsNum(speedHeadline.p90Tps)} · n=${fmtInt(speedHeadline.samples)}`
                : '暂无样本'}
            </span>
          </div>
        </div>
      </div>

      {/* Inline Narrowing Chips (still.fail `只看 ... ×`) */}
      {hasActiveFilter && (
        <div className="pd-usage-narrowed">
          <span className="pd-usage-filter-label">聚焦</span>
          {pinnedDate && (
            <button type="button" onClick={onClearPinnedDate} className="pd-usage-filter-chip">
              <span>只看 {formatShortMd(pinnedDate, todayYmd)}</span>
              <X className="h-3 w-3" />
            </button>
          )}
          {activeMachine && (
            <button
              type="button"
              onClick={() => onToggleMachineFilter(null)}
              className="pd-usage-filter-chip"
            >
              <span>只看 {machineDisplayLabel(activeMachine)}</span>
              <X className="h-3 w-3" />
            </button>
          )}
          {harnessFilter && (
            <button
              type="button"
              onClick={() => onToggleHarnessFilter(harnessFilter)}
              className="pd-usage-filter-chip"
            >
              <span>只看 {harnessFilter}</span>
              <X className="h-3 w-3" />
            </button>
          )}
          {modelFilter && (
            <button
              type="button"
              onClick={() => onToggleModelFilter(modelFilter)}
              className="pd-usage-filter-chip is-warm"
            >
              <span>只看 {modelFilter}</span>
              <X className="h-3 w-3" />
            </button>
          )}
          <button type="button" onClick={onClearAllFilters} className="pd-usage-filter-clear">
            清除
          </button>
        </div>
      )}

      {/* Embedded Trend / Annual Activity Visualization */}
      <div className="pd-usage-overview-chart">
        <div className="pd-usage-chart-bar-head">
          {range !== 'all' || overviewChartTab === 'tps' ? (
            <p className="pd-usage-readout mb-0 min-w-0 flex-1 truncate" aria-live="polite">
              {overviewReadout}
            </p>
          ) : (
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--secondary)]">
              年度活跃
            </span>
          )}

          <div className="pd-usage-tabs pd-usage-tabs-sm shrink-0" role="group" aria-label="图表模式">
            <button
              type="button"
              aria-pressed={overviewChartTab === 'trend'}
              onClick={() => {
                setOverviewChartTab('trend');
                onHoverDate(null);
              }}
              className={`pd-usage-tab whitespace-nowrap ${overviewChartTab === 'trend' ? 'is-active' : ''}`}
            >
              {range === 'all' ? '热力' : '按日'}
            </button>
            <button
              type="button"
              aria-pressed={overviewChartTab === 'tps'}
              onClick={() => {
                setOverviewChartTab('tps');
                onHoverDate(null);
              }}
              className={`pd-usage-tab whitespace-nowrap ${overviewChartTab === 'tps' ? 'is-active' : ''}`}
            >
              TPS
            </button>
          </div>
        </div>

        {overviewChartTab === 'tps' ? (
          <TpsTrendChart
            series={tpsSeries}
            isCompactViewport={isCompactViewport}
            activeDate={activeChartDate}
            onHoverDate={onHoverDate}
            onTogglePinDate={(d) => onSelectDate(d, true)}
          />
        ) : range === 'all' ? (
          <YearActivityChart
            rows={scopedAllTimeRows}
            metric={metric}
            todayYmd={todayYmd}
            weeks={isCompactViewport ? 26 : 52}
            mode={yearMode}
            onChangeMode={setYearMode}
            activeDate={activeChartDate}
            onHoverDate={onHoverDate}
            onTogglePinDate={(d) => onSelectDate(d, true)}
          />
        ) : (
          <StackedDailyChart
            chart={stackedDailyChart}
            isCompactViewport={isCompactViewport}
            splitOptions={splitOptions}
            onChangeSplit={onChangeSplit}
            activeSeriesKey={activeSeriesKey}
            onToggleSeries={onToggleSeries}
            pinnedDate={pinnedDate}
            hoveredDate={hoveredDate}
            onHoverDate={onHoverDate}
            onSelectDate={onSelectDate}
          />
        )}
      </div>

      {/* Compact two-column summary lists in `累计` mode (still.fail usage_summary_node) */}
      {range === 'all' && (machineTotals.length > 0 || harnessBuckets.length > 0) && (
        <div className="pd-usage-summary-lists">
          {machineTotals.length > 0 && (
            <div className="pd-usage-named-list">
              <div className="pd-usage-named-title">各设备累计</div>
              {machineTotals.slice(0, 6).map((m) => (
                <button
                  key={m.machine.id}
                  type="button"
                  onClick={() => onToggleMachineFilter(m.machine.id)}
                  className={`pd-usage-named-row ${activeMachine?.id === m.machine.id ? 'is-selected' : ''}`}
                >
                  <span className="truncate text-[var(--secondary)]">{m.label}</span>
                  <span className="shrink-0 font-medium tabular-nums text-[var(--primary)]">
                    {metric === 'cost' ? fmtUsd(m.allCostUsd, true) : fmtTok(m.allTokens)}
                  </span>
                </button>
              ))}
            </div>
          )}
          {harnessBuckets.length > 0 && (
            <div className="pd-usage-named-list">
              <div className="pd-usage-named-title">各工具累计</div>
              {harnessBuckets.slice(0, 6).map((h) => (
                <button
                  key={h.name}
                  type="button"
                  onClick={() => onToggleHarnessFilter(h.name)}
                  className={`pd-usage-named-row ${harnessFilter === h.name ? 'is-selected' : ''}`}
                >
                  <span className="truncate text-[var(--secondary)]">{h.name}</span>
                  <span className="shrink-0 font-medium tabular-nums text-[var(--primary)]">
                    {metric === 'cost' ? fmtUsd(h.costUsd, true) : fmtTok(h.totalTokens)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
