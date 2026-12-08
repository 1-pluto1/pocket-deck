import { useMemo } from 'react';
import { X } from 'lucide-react';
import type { DailyTpsPoint, UsageMachineFeed } from '@pocket-deck/shared';
import {
  fmtInt,
  fmtMs,
  fmtTps,
  fmtTpsNum,
  formatDailyTpsReadout,
  formatShortMd,
  machineDisplayLabel,
  resolveSpeedHeadlineForScope,
  speedTierLabel,
  type FilteredSpeedHeadline,
  type UsageRange,
} from '../../lib/usage-analytics';
import { TpsTrendChart } from './UsageCharts';

function speedPeriodLabel(range: UsageRange, pinnedDate: string | null, todayYmd: string): string {
  if (pinnedDate) return `单日 · ${formatShortMd(pinnedDate, todayYmd)}`;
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

export interface UsageSpeedSectionProps {
  range: UsageRange;
  todayYmd: string;
  isCompactViewport: boolean;
  speedHeadline: FilteredSpeedHeadline;
  speedModelCount: number;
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
  tpsSeries: DailyTpsPoint[];
  onHoverDate: (date: string | null) => void;
  onSelectDate: (date: string | null, toggle?: boolean) => void;
}

export function UsageSpeedSection({
  range,
  todayYmd,
  isCompactViewport,
  speedHeadline,
  speedModelCount,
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
  tpsSeries,
  onHoverDate,
  onSelectDate,
}: UsageSpeedSectionProps) {
  const activeChartDate = hoveredDate || pinnedDate;

  const displayHeadline = useMemo(
    () =>
      resolveSpeedHeadlineForScope(speedHeadline, tpsSeries, {
        range,
        todayYmd,
        pinnedDate,
      }),
    [speedHeadline, tpsSeries, range, todayYmd, pinnedDate],
  );

  const tpsReadout = useMemo(() => {
    const target = activeChartDate
      ? tpsSeries.find((p) => p.date === activeChartDate)
      : tpsSeries[tpsSeries.length - 1];
    if (!target) {
      return activeChartDate ? `${formatShortMd(activeChartDate, todayYmd)} · 无测速样本` : '暂无测速趋势';
    }
    return formatDailyTpsReadout(target, formatShortMd(target.date, todayYmd));
  }, [activeChartDate, tpsSeries, todayYmd]);

  return (
    <section className="pd-usage-section pd-usage-overview">
      <div className="pd-usage-overview-head">
        <span className="pd-usage-overview-title">
          中位生成速度 · {speedPeriodLabel(range, pinnedDate, todayYmd)}
        </span>
        {displayHeadline.tier !== 'none' && (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--secondary)]">
            <span className={`pd-usage-tier-dot tier-${displayHeadline.tier}`} aria-hidden="true" />
            <span>{speedTierLabel(displayHeadline.tier)}</span>
          </span>
        )}
      </div>

      {/* Hero Speed Figure + Pure 3-Column Speed Strip */}
      <div className="pd-usage-hero-row">
        <div className="pd-usage-hero-left">
          <div className="pd-usage-hero-main">
            <span className="pd-usage-hero-val inline-flex items-center gap-2.5">
              {displayHeadline.p50Tps ? fmtTps(displayHeadline.p50Tps) : '—'}
            </span>
          </div>
          <div className="pd-usage-hero-sub">
            <span>有效步速 P50</span>
            {displayHeadline.samples > 0 && <span>· {fmtInt(displayHeadline.samples)} 条样本</span>}
          </div>
        </div>

        <div className="pd-usage-hero-tiles">
          <div className="pd-usage-tile">
            <span className="pd-usage-tile-val">
              {displayHeadline.p90Tps ? `${fmtTpsNum(displayHeadline.p90Tps)}` : '—'}
            </span>
            <span className="pd-usage-tile-lbl">P90 峰值</span>
            <span className="pd-usage-tile-sub">tok/s</span>
          </div>

          <div className="pd-usage-tile">
            <span className="pd-usage-tile-val">
              {displayHeadline.recent1hP50Tps ? `${fmtTpsNum(displayHeadline.recent1hP50Tps)}` : '—'}
            </span>
            <span className="pd-usage-tile-lbl">近 1h</span>
            <span className="pd-usage-tile-sub">
              {displayHeadline.recent1hSamples > 0
                ? `${fmtInt(displayHeadline.recent1hSamples)} 次采样`
                : '暂无'}
            </span>
          </div>

          <div className="pd-usage-tile">
            <span className="pd-usage-tile-val">
              {displayHeadline.avgTtftMs !== undefined
                ? fmtMs(displayHeadline.avgTtftMs)
                : speedModelCount > 0
                  ? fmtInt(speedModelCount)
                  : '—'}
            </span>
            <span className="pd-usage-tile-lbl">
              {displayHeadline.avgTtftMs !== undefined ? '首字 TTFT' : '测速模型'}
            </span>
            <span className="pd-usage-tile-sub">
              {displayHeadline.avgTtftMs !== undefined ? '平均延迟' : '有样本数'}
            </span>
          </div>
        </div>
      </div>

      {/* Inline Narrowing Chips */}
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

      {/* Daily TPS Trend Chart */}
      <div className="pd-usage-overview-chart">
        <div className="pd-usage-section-head pd-usage-chart-head">
          <h2>速度趋势</h2>
          <p className="pd-usage-section-meta mb-0 min-w-0 truncate" aria-live="polite">
            {tpsReadout}
          </p>
        </div>

        <TpsTrendChart
          series={tpsSeries}
          isCompactViewport={isCompactViewport}
          activeDate={activeChartDate}
          onHoverDate={onHoverDate}
          onSelectDate={onSelectDate}
          onTogglePinDate={(d) => onSelectDate(d, true)}
        />
      </div>
    </section>
  );
}
