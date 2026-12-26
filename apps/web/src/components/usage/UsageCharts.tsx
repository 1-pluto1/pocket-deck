import type { DailyTpsPoint, UsageRow } from '@pocket-deck/shared';
import { useMemo, useRef, useState } from 'react';
import {
  buildYearActivityGrid,
  classifySpeedTier,
  type DailySplitBy,
  fmtInt,
  fmtTok,
  fmtTps,
  fmtTpsNum,
  fmtUsd,
  formatAxisValue,
  formatDailyUsageReadout,
  formatShortMd,
  niceChartScale,
  type StackedDailyChartData,
  type UsageMetric,
  type YearActivityMode,
} from '../../lib/usage-analytics';

// Pluto-harmonious series palette derived from the blog's own semantic CSS variables
export function seriesColorVar(colorIdx: number, isOther?: boolean): string {
  if (isOther) return 'var(--tertiary)';
  switch (colorIdx % 4) {
    case 0:
      return 'var(--accent)';
    case 1:
      return 'var(--warm)';
    case 2:
      return 'var(--ok)';
    default:
      return 'var(--warn)';
  }
}

function tierFillColor(tier: ReturnType<typeof classifySpeedTier>): string {
  switch (tier) {
    case 'fast':
      return 'var(--ok)';
    case 'smooth':
      return 'var(--warm)';
    case 'slow':
      return 'var(--danger)';
    default:
      return 'var(--tertiary)';
  }
}

// ---------------------------------------------------------------------------
// 1. Stacked Daily Bars with Split Dimension, Interactive Legend & Scrubbing
// ---------------------------------------------------------------------------

interface StackedDailyChartProps {
  chart: StackedDailyChartData;
  isCompactViewport?: boolean;
  splitOptions: Array<{ value: DailySplitBy; label: string }>;
  onChangeSplit: (next: DailySplitBy) => void;
  activeSeriesKey: string | null;
  onToggleSeries: (splitBy: DailySplitBy, key: string) => void;
  pinnedDate: string | null;
  hoveredDate: string | null;
  onHoverDate: (date: string | null) => void;
  onSelectDate: (date: string, toggle?: boolean) => void;
}

export function StackedDailyChart({
  chart,
  isCompactViewport = false,
  splitOptions,
  onChangeSplit,
  activeSeriesKey,
  onToggleSeries,
  pinnedDate,
  hoveredDate,
  onHoverDate,
  onSelectDate,
}: StackedDailyChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);
  const dragMovedRef = useRef(false);
  const lastDragDateRef = useRef<string | null>(null);

  const { days, series, scaleTop, scaleMid, metric, splitBy, peakDate } = chart;
  const n = days.length;

  const W = isCompactViewport ? 360 : 720;
  const H = isCompactViewport ? 168 : 176;
  const padL = isCompactViewport ? 38 : 46;
  const padR = isCompactViewport ? 8 : 10;
  const padT = 20;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slot = n > 0 ? plotW / n : plotW;
  const gap = n > 20 ? Math.max(1.5, Math.min(3, slot * 0.18)) : Math.max(4, Math.min(12, slot * 0.28));
  const barW = Math.min(isCompactViewport ? 24 : 28, Math.max(3, slot - gap));

  const activeDate = hoveredDate || pinnedDate;
  const calloutDate = activeDate || peakDate;

  const dateFromClientX = (clientX: number): string | null => {
    const svg = svgRef.current;
    /* v8 ignore next */
    if (!svg || n === 0) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const relX = ((clientX - rect.left) / rect.width) * W;
    if (relX < padL || relX > W - padR) return null;
    const idx = Math.floor((relX - padL) / slot);
    const clamped = Math.max(0, Math.min(n - 1, idx));
    /* v8 ignore next */
    return days[clamped]?.date ?? null;
  };

  if (n === 0) {
    return <p className="pd-usage-empty">当前时间范围内暂无日用量记录。</p>;
  }

  return (
    <div className="pd-usage-chart-wrap">
      {/* Interactive SVG Stacked Daily Bar Chart (placed immediately under header) */}
      <svg
        ref={svgRef}
        className="pd-usage-svg pd-usage-scrub-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="按日堆叠用量柱状图，点击或左右滑动可聚焦单日"
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          const d = dateFromClientX(e.clientX);
          if (!d) return;
          draggingRef.current = true;
          dragMovedRef.current = false;
          lastDragDateRef.current = d;
          onHoverDate(d);
        }}
        onPointerMove={(e) => {
          const d = dateFromClientX(e.clientX);
          if (draggingRef.current && d) {
            if (d !== lastDragDateRef.current) {
              dragMovedRef.current = true;
              lastDragDateRef.current = d;
              onSelectDate(d, false);
            }
            onHoverDate(d);
          } else if (e.pointerType === 'mouse') {
            onHoverDate(d);
          }
        }}
        onPointerUp={(e) => {
          const wasDragging = draggingRef.current;
          const d = lastDragDateRef.current;
          const moved = dragMovedRef.current;
          draggingRef.current = false;
          dragMovedRef.current = false;
          lastDragDateRef.current = null;
          if (e.pointerType !== 'mouse') {
            onHoverDate(null);
          }
          if (wasDragging && !moved && d) {
            onSelectDate(d, true);
          }
        }}
        onPointerLeave={() => {
          draggingRef.current = false;
          dragMovedRef.current = false;
          lastDragDateRef.current = null;
          onHoverDate(null);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          dragMovedRef.current = false;
          lastDragDateRef.current = null;
          onHoverDate(null);
        }}
      >
        {/* Y-axis scale hairlines & labels */}
        {[
          { y: padT, val: scaleTop },
          { y: padT + plotH / 2, val: scaleMid },
          { y: padT + plotH, val: 0 },
        ].map((tick, idx) => (
          <g key={idx}>
            <line
              x1={padL}
              x2={W - padR}
              y1={tick.y}
              y2={tick.y}
              className={idx === 2 ? 'pd-usage-baseline' : 'pd-usage-gridline'}
            />
            <text
              x={padL - 7}
              y={tick.y + 3.5}
              textAnchor="end"
              fontSize="10.5"
              className="pd-usage-axis-txt"
            >
              {formatAxisValue(tick.val, metric)}
            </text>
          </g>
        ))}

        {/* Day columns */}
        {days.map((day, idx) => {
          const cx = padL + idx * slot + slot / 2;
          const x = cx - barW / 2;
          const isDayFocused = !pinnedDate || pinnedDate === day.date;
          const isHovered = hoveredDate === day.date;
          const isCallout = calloutDate === day.date && day.totalValue > 0;

          // Compute displayed value when a single series is isolated
          const focusedSegValue = activeSeriesKey
            ? (day.segments.find((s) => s.key === activeSeriesKey)?.value ?? 0)
            : day.totalValue;

          const totalH =
            day.totalValue > 0 && scaleTop > 0
              ? Math.max(2.5, Math.min(plotH, (day.totalValue / scaleTop) * plotH))
              : 0;
          const topY = padT + plotH - totalH;

          // Stack segments bottom-up
          let curBottom = padT + plotH;
          const segRects = day.segments.map((seg) => {
            const segH = totalH * seg.share;
            const y = curBottom - segH;
            curBottom = y;
            const segSelected = !activeSeriesKey || seg.key === activeSeriesKey;
            const fill = !isDayFocused
              ? 'color-mix(in srgb, var(--tertiary) 55%, var(--theme))'
              : segSelected
                ? seriesColorVar(seg.colorIdx, seg.isOther)
                : 'color-mix(in srgb, var(--tertiary) 45%, var(--theme))';
            return { seg, y, h: segH, fill };
          });

          const clipId = `pd-bar-${idx}-${day.date}`;
          const barRadius = n > 20 ? 2 : 3.5;

          return (
            <g key={day.date}>
              {/* Subtle column hover highlight */}
              {isHovered && (
                <rect
                  x={padL + idx * slot}
                  y={padT}
                  width={slot}
                  height={plotH}
                  className="pd-usage-scrub-band"
                />
              )}

              {/* Stacked bar with rounded top corners via clipPath */}
              {totalH > 0 && (
                <>
                  <defs>
                    <clipPath id={clipId}>
                      <rect x={x} y={topY} width={barW} height={totalH} rx={barRadius} ry={barRadius} />
                    </clipPath>
                  </defs>
                  <g clipPath={`url(#${clipId})`}>
                    {segRects.length > 0 ? (
                      segRects.map((sr) => (
                        <rect
                          key={sr.seg.key}
                          x={x}
                          y={sr.y}
                          width={barW}
                          height={Math.max(0.5, sr.h + 0.4)}
                          fill={sr.fill}
                          className="pd-usage-stack-seg"
                        />
                      ))
                    ) : (
                      <rect
                        x={x}
                        y={topY}
                        width={barW}
                        height={totalH}
                        fill={
                          isDayFocused
                            ? 'var(--accent)'
                            : 'color-mix(in srgb, var(--tertiary) 55%, var(--theme))'
                        }
                      />
                    )}
                  </g>
                </>
              )}

              {/* Callout over peak / active bar */}
              {isCallout && focusedSegValue > 0 && (
                <text
                  x={Math.max(padL + 22, Math.min(W - padR - 22, cx))}
                  y={Math.max(12, topY - 5)}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight="600"
                  className="pd-usage-peak-txt"
                >
                  {metric === 'cost' ? fmtUsd(focusedSegValue, true) : fmtTok(focusedSegValue)}
                </text>
              )}

              {/* X-axis tick label */}
              {day.tick && (
                <text
                  x={Math.max(padL + 12, Math.min(W - padR - 12, cx))}
                  y={H - 6}
                  textAnchor="middle"
                  fontSize="10.5"
                  className={
                    pinnedDate === day.date
                      ? 'pd-usage-axis-txt is-active'
                      : day.isToday
                        ? 'pd-usage-axis-txt is-today'
                        : 'pd-usage-axis-txt'
                  }
                >
                  {day.tick}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* Aligned Split Header + 2-Column Legend Grid Below Chart */}
      {series.length > 0 && (
        <div className="pd-usage-legend-section">
          {splitOptions.length > 1 && (
            <div className="pd-usage-split-bar">
              <span className="text-[11.5px] font-medium text-[var(--secondary)]">分项</span>
              <div
                className="pd-usage-tabs pd-usage-tabs-sm shrink-0"
                role="group"
                aria-label="柱状图拆分维度"
              >
                {splitOptions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={splitBy === opt.value}
                    onClick={() => onChangeSplit(opt.value)}
                    className={`pd-usage-tab whitespace-nowrap ${splitBy === opt.value ? 'is-active' : ''}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="pd-usage-legend" role="list" aria-label="柱状图分项图例">
            {series.map((s) => {
              const canPick = !s.isOther;
              const isSelected = canPick && activeSeriesKey === s.key;
              const isDimmed = Boolean(activeSeriesKey) && !isSelected;
              const displayVal = pinnedDate && s.pinnedValue !== undefined ? s.pinnedValue : s.value;
              return (
                <button
                  key={s.key}
                  type="button"
                  disabled={!canPick}
                  aria-pressed={canPick ? isSelected : undefined}
                  onClick={() => canPick && onToggleSeries(splitBy, s.key)}
                  className={`pd-usage-legend-item ${isSelected ? 'is-selected' : ''} ${
                    isDimmed ? 'is-dimmed' : ''
                  } ${canPick ? 'is-clickable' : ''}`}
                  title={canPick ? `点击只看 ${s.label}` : '其余分项合计'}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="pd-usage-legend-dot"
                      style={{
                        backgroundColor: isDimmed ? 'var(--tertiary)' : seriesColorVar(s.colorIdx, s.isOther),
                      }}
                      aria-hidden="true"
                    />
                    <span className="pd-usage-legend-name">{s.label}</span>
                  </span>
                  <span className="pd-usage-legend-val shrink-0">
                    {metric === 'cost' ? fmtUsd(displayVal, true) : fmtTok(displayVal)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. still.fail 3-Mode Annual Activity Grid (按日 | 按周 | 累计)
// ---------------------------------------------------------------------------

interface YearActivityChartProps {
  rows: UsageRow[];
  metric: UsageMetric;
  todayYmd: string;
  weeks: number;
  mode: YearActivityMode;
  onChangeMode: (m: YearActivityMode) => void;
  activeDate: string | null;
  onHoverDate: (date: string | null) => void;
  onTogglePinDate: (date: string) => void;
}

const YEAR_MODE_OPTS: Array<[YearActivityMode, string]> = [
  ['daily', '按日'],
  ['weekly', '按周'],
  ['cumulative', '累计'],
];

export function YearActivityChart({
  rows,
  metric,
  todayYmd,
  weeks,
  mode,
  onChangeMode,
  activeDate,
  onHoverDate,
  onTogglePinDate,
}: YearActivityChartProps) {
  const [hoveredWeek, setHoveredWeek] = useState<number | null>(null);
  const lastPointerTypeRef = useRef<string>('');

  const grid = useMemo(
    () => buildYearActivityGrid(rows, metric, todayYmd, weeks),
    [rows, metric, todayYmd, weeks],
  );

  const cellSize = 11;
  const gap = 3;
  const step = cellSize + gap;
  const padL = 24;
  const padT = 18;
  const svgW = padL + grid.weeks * step;
  const svgH = padT + 7 * step + 4;
  const weekdayLabels: Array<[number, string]> = [
    [0, '一'],
    [2, '三'],
    [4, '五'],
  ];

  const readoutText = useMemo(() => {
    if (mode === 'daily') {
      const target =
        (activeDate ? grid.cells.find((c) => c.date === activeDate) : null) ??
        grid.cells.find((c) => c.isToday);
      /* v8 ignore start */
      if (!target) {
        return `${grid.startDate} 至 ${grid.endDate} · 点击任意日期查看`;
      }
      /* v8 ignore stop */
      return formatDailyUsageReadout(target.point, target.date);
    }
    const wk =
      (hoveredWeek !== null ? grid.weekCols[hoveredWeek] : null) ?? grid.weekCols[grid.weekCols.length - 1];
    /* v8 ignore start */
    if (!wk) return '暂无活动记录';
    /* v8 ignore stop */
    if (mode === 'weekly') {
      const spanLabel =
        wk.startDate === wk.endDate
          ? formatShortMd(wk.startDate)
          : `${formatShortMd(wk.startDate)}–${formatShortMd(wk.endDate)}`;
      return `${spanLabel} 周 · ${fmtTok(wk.totalTokens)} tokens · ${fmtUsd(wk.costUsd)} · ${fmtInt(wk.turns)} 轮`;
    }
    return `截至 ${wk.endDate} · 累计 ${fmtTok(wk.runningTokens)} tokens · ${fmtUsd(wk.runningCostUsd)}`;
  }, [mode, activeDate, hoveredWeek, grid]);

  return (
    <div className="pd-usage-chart-wrap">
      <div className="pd-usage-section-head pd-usage-chart-head">
        <h2>年度活跃</h2>
        <div className="pd-usage-tabs pd-usage-tabs-sm shrink-0" role="group" aria-label="年度活动视图">
          {YEAR_MODE_OPTS.map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={mode === val}
              onClick={() => {
                onChangeMode(val);
                setHoveredWeek(null);
              }}
              className={`pd-usage-tab whitespace-nowrap ${mode === val ? 'is-active' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="pd-usage-readout mb-2 truncate" aria-live="polite">
        {readoutText}
      </p>

      <svg
        className="pd-usage-svg"
        viewBox={`0 0 ${svgW} ${svgH}`}
        role="img"
        aria-label="年度活跃度矩阵"
        onPointerUp={(e) => {
          if (e.pointerType !== 'mouse') {
            onHoverDate(null);
          }
        }}
        onPointerLeave={() => {
          onHoverDate(null);
          setHoveredWeek(null);
        }}
        onPointerCancel={() => {
          onHoverDate(null);
          setHoveredWeek(null);
        }}
      >
        {/* Month headers */}
        {grid.months.map((m) => (
          <text
            key={`${m.col}_${m.label}`}
            x={padL + m.col * step}
            y={12}
            fontSize="10"
            className="pd-usage-axis-txt"
          >
            {m.span >= 2 ? m.label : ''}
          </text>
        ))}

        {/* Weekday labels (Mon / Wed / Fri) in daily mode */}
        {mode === 'daily' &&
          weekdayLabels.map(([rowIdx, label]) => (
            <text
              key={label}
              x={0}
              y={padT + rowIdx * step + cellSize - 2}
              fontSize="10"
              className="pd-usage-axis-txt"
            >
              {label}
            </text>
          ))}

        {/* Daily intensity cells */}
        {mode === 'daily' &&
          grid.cells.map((cell) => {
            const x = padL + cell.col * step;
            const y = padT + cell.row * step;
            const cls = ['pd-usage-cell', `lvl-${cell.level}`];
            if (cell.isToday) cls.push('is-today');
            if (activeDate === cell.date) cls.push('is-active');
            return (
              <rect
                key={cell.date}
                className={cls.join(' ')}
                x={x}
                y={y}
                width={cellSize}
                height={cellSize}
                rx={2.5}
                ry={2.5}
                tabIndex={0}
                role="button"
                aria-label={formatDailyUsageReadout(cell.point, cell.date)}
                onPointerDown={(e) => {
                  lastPointerTypeRef.current = e.pointerType;
                  if (e.pointerType !== 'mouse') {
                    onHoverDate(cell.date);
                  }
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'mouse') {
                    onHoverDate(cell.date);
                  }
                }}
                onPointerUp={(e) => {
                  if (e.pointerType !== 'mouse') {
                    onHoverDate(null);
                  }
                }}
                onPointerCancel={() => onHoverDate(null)}
                onFocus={() => {
                  if (lastPointerTypeRef.current !== 'touch') {
                    onHoverDate(cell.date);
                  }
                }}
                onBlur={() => onHoverDate(null)}
                onClick={() => onTogglePinDate(cell.date)}
                onKeyDown={(e) => {
                  lastPointerTypeRef.current = '';
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onTogglePinDate(cell.date);
                  }
                }}
              />
            );
          })}

        {/* Weekly or Cumulative 7-row bar columns (still.fail Codex matrix style) */}
        {mode !== 'daily' &&
          grid.weekCols.map((wk) => {
            const filledRows = mode === 'weekly' ? wk.heightRows : wk.cumulativeRows;
            const isHovered = hoveredWeek === wk.col;
            return (
              <g
                key={wk.col}
                className="cursor-pointer"
                onPointerDown={(e) => {
                  lastPointerTypeRef.current = e.pointerType;
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'mouse') {
                    setHoveredWeek(wk.col);
                  }
                }}
                onClick={() =>
                  setHoveredWeek((cur) =>
                    lastPointerTypeRef.current !== 'mouse' && cur === wk.col ? null : wk.col,
                  )
                }
              >
                {Array.from({ length: 7 }, (_, rowIdx) => {
                  const x = padL + wk.col * step;
                  const y = padT + rowIdx * step;
                  const filled = 7 - rowIdx <= filledRows;
                  return (
                    <rect
                      key={rowIdx}
                      x={x}
                      y={y}
                      width={cellSize}
                      height={cellSize}
                      rx={2.5}
                      ry={2.5}
                      className={
                        filled
                          ? mode === 'cumulative'
                            ? `pd-usage-cell is-cum ${isHovered ? 'is-active' : ''}`
                            : `pd-usage-cell lvl-4 ${isHovered ? 'is-active' : ''}`
                          : 'pd-usage-cell lvl-0'
                      }
                    />
                  );
                })}
              </g>
            );
          })}
      </svg>

      <div className="pd-usage-axis">
        <span>{grid.startDate}</span>
        {mode === 'daily' ? (
          <span className="inline-flex items-center gap-1.5">
            <span>少</span>
            <svg width="68" height="10" viewBox="0 0 68 10" aria-hidden="true">
              {([0, 1, 2, 3, 4] as const).map((lvl, idx) => (
                <rect
                  key={lvl}
                  className={`pd-usage-cell lvl-${lvl}`}
                  x={idx * 14}
                  y={0}
                  width={10}
                  height={10}
                  rx={2}
                  ry={2}
                />
              ))}
            </svg>
            <span>多</span>
          </span>
        ) : (
          <span>{mode === 'weekly' ? '每列高度代表该周用量占比' : '每列高度代表累计增长进度'}</span>
        )}
        <span>{grid.endDate}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. TPS Trend Chart with Y-Axis Scale, P90 Whiskers & Vertical Scrub Hairline
// ---------------------------------------------------------------------------

interface TpsTrendChartProps {
  series: DailyTpsPoint[];
  isCompactViewport?: boolean;
  activeDate: string | null;
  onHoverDate: (date: string | null) => void;
  onSelectDate?: (date: string, toggle?: boolean) => void;
  onTogglePinDate?: (date: string) => void;
}

export function TpsTrendChart({
  series,
  isCompactViewport = false,
  activeDate,
  onHoverDate,
  onSelectDate,
  onTogglePinDate,
}: TpsTrendChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);
  const dragMovedRef = useRef(false);
  const lastDragDateRef = useRef<string | null>(null);

  if (series.length === 0) {
    return (
      <p className="pd-usage-empty">
        当前时间范围内暂无有效测速样本（需单步耗时 ≥ 2s 且输出 ≥ 150 tokens）。
      </p>
    );
  }

  const W = isCompactViewport ? 360 : 720;
  const H = isCompactViewport ? 168 : 176;
  const padL = isCompactViewport ? 32 : 46;
  const padR = isCompactViewport ? 8 : 14;
  const padT = 20;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const rawMax = Math.max(1, ...series.map((pt) => Math.max(pt.p50Tps, pt.p90Tps)));
  const { top: scaleTop, mid: scaleMid } = niceChartScale(rawMax);
  const yOf = (val: number) => padT + plotH - (Math.min(val, scaleTop) / scaleTop) * plotH;

  const n = series.length;
  const slot = plotW / n;
  const barW = Math.min(22, Math.max(3, slot * 0.52));
  const many = n > 10;

  const linePoints = series
    .map((pt, idx) => {
      const cx = padL + idx * slot + slot / 2;
      return `${cx.toFixed(1)},${yOf(pt.p50Tps).toFixed(1)}`;
    })
    .join(' ');

  // Peak P50 day for quiet callout
  let peakIdx = 0;
  for (let i = 1; i < n; i += 1) {
    if (series[i]!.p50Tps > series[peakIdx]!.p50Tps) peakIdx = i;
  }
  const activeIdx = activeDate ? series.findIndex((p) => p.date === activeDate) : -1;
  const calloutIdx = activeIdx >= 0 ? activeIdx : peakIdx;

  const dateFromClientX = (clientX: number): string | null => {
    const svg = svgRef.current;
    /* v8 ignore next */
    if (!svg || n === 0) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const relX = ((clientX - rect.left) / rect.width) * W;
    if (relX < padL || relX > W - padR) return null;
    const idx = Math.max(0, Math.min(n - 1, Math.floor((relX - padL) / slot)));
    /* v8 ignore next */
    return series[idx]?.date ?? null;
  };

  const applySelectDate = (date: string, toggle: boolean) => {
    if (onSelectDate) {
      onSelectDate(date, toggle);
    } else if (onTogglePinDate) {
      onTogglePinDate(date);
    }
  };

  return (
    <div className="pd-usage-chart-wrap">
      <svg
        ref={svgRef}
        className="pd-usage-svg pd-usage-scrub-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="每日模型速度 P50 与 P90 趋势图，点击或左右滑动可聚焦单日"
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          const d = dateFromClientX(e.clientX);
          if (!d) return;
          draggingRef.current = true;
          dragMovedRef.current = false;
          lastDragDateRef.current = d;
          onHoverDate(d);
        }}
        onPointerMove={(e) => {
          const d = dateFromClientX(e.clientX);
          if (draggingRef.current && d) {
            if (d !== lastDragDateRef.current) {
              dragMovedRef.current = true;
              lastDragDateRef.current = d;
              applySelectDate(d, false);
            }
            onHoverDate(d);
          } else if (e.pointerType === 'mouse') {
            onHoverDate(d);
          }
        }}
        onPointerUp={(e) => {
          const wasDragging = draggingRef.current;
          const d = lastDragDateRef.current;
          const moved = dragMovedRef.current;
          draggingRef.current = false;
          dragMovedRef.current = false;
          lastDragDateRef.current = null;
          if (e.pointerType !== 'mouse') {
            onHoverDate(null);
          }
          if (wasDragging && !moved && d) {
            applySelectDate(d, true);
          }
        }}
        onPointerLeave={() => {
          draggingRef.current = false;
          dragMovedRef.current = false;
          lastDragDateRef.current = null;
          onHoverDate(null);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          dragMovedRef.current = false;
          lastDragDateRef.current = null;
          onHoverDate(null);
        }}
      >
        {/* Y-axis scale hairlines */}
        {[
          { y: padT, label: `${fmtTpsNum(scaleTop)}` },
          { y: padT + plotH / 2, label: `${fmtTpsNum(scaleMid)}` },
          { y: padT + plotH, label: '0' },
        ].map((tk, idx) => (
          <g key={idx}>
            <line
              x1={padL}
              x2={W - padR}
              y1={tk.y}
              y2={tk.y}
              className={idx === 2 ? 'pd-usage-baseline' : 'pd-usage-gridline'}
            />
            <text x={padL - 7} y={tk.y + 3.5} textAnchor="end" fontSize="10.5" className="pd-usage-axis-txt">
              {tk.label}
            </text>
          </g>
        ))}

        {/* P50 connecting line */}
        {series.length > 1 && (
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeOpacity="0.45"
            strokeWidth="1.6"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={linePoints}
          />
        )}

        {/* Active vertical scrub cursor (still.fail wl_cursor_shapes style) */}
        {activeIdx >= 0 && (
          <g>
            <rect
              x={padL + activeIdx * slot}
              y={padT}
              width={slot}
              height={plotH}
              className="pd-usage-scrub-band"
            />
            <line
              x1={padL + activeIdx * slot + slot / 2}
              x2={padL + activeIdx * slot + slot / 2}
              y1={padT}
              y2={padT + plotH}
              className="pd-usage-cursor-line"
            />
          </g>
        )}

        {series.map((pt, idx) => {
          const cx = padL + idx * slot + slot / 2;
          const y50 = yOf(pt.p50Tps);
          const y90 = yOf(pt.p90Tps);
          const h50 = Math.max(2, padT + plotH - y50);
          const tier = classifySpeedTier(pt.p50Tps);
          const fill = tierFillColor(tier);
          const isActive = activeDate === pt.date;
          const showTick = !many || idx === n - 1 || (n - 1 - idx) % 7 === 0;

          return (
            <g key={pt.date}>
              {/* P90 peak whisker + cap dot */}
              {pt.p90Tps > pt.p50Tps && (
                <>
                  <line
                    x1={cx}
                    x2={cx}
                    y1={y90}
                    y2={y50}
                    stroke={fill}
                    strokeWidth="1.35"
                    strokeOpacity={isActive ? '0.85' : '0.42'}
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={cx}
                    cy={y90}
                    r={isActive ? 3 : 2}
                    fill={fill}
                    fillOpacity={isActive ? '0.95' : '0.6'}
                  />
                </>
              )}

              {/* P50 bar */}
              <rect
                x={cx - barW / 2}
                y={y50}
                width={barW}
                height={h50}
                rx={barW > 8 ? 3 : 1.5}
                fill={fill}
                fillOpacity={isActive ? '0.92' : '0.62'}
              />

              {/* P50 marker dot */}
              <circle
                cx={cx}
                cy={y50}
                r={isActive ? 3.6 : 2.3}
                fill={fill}
                stroke="var(--entry)"
                strokeWidth="1.2"
              />

              {/* Callout on peak / active day */}
              {idx === calloutIdx && (
                <text
                  x={Math.max(padL + 26, Math.min(W - padR - 26, cx))}
                  y={Math.max(12, Math.min(y90, y50) - 6)}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight="600"
                  className="pd-usage-peak-txt"
                >
                  {fmtTps(pt.p50Tps)}
                </text>
              )}

              {/* X-axis tick */}
              {showTick && (
                <text
                  x={Math.max(padL + 14, Math.min(W - padR - 14, cx))}
                  y={H - 6}
                  textAnchor="middle"
                  fontSize="10.5"
                  className={isActive ? 'pd-usage-axis-txt is-active' : 'pd-usage-axis-txt'}
                >
                  {formatShortMd(pt.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div className="pd-usage-axis justify-center">
        <span className="inline-flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1">
            <span className="pd-usage-tier-dot tier-fast" aria-hidden="true" />
            <span>≥150 极速</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="pd-usage-tier-dot tier-smooth" aria-hidden="true" />
            <span>60–149 流畅</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="pd-usage-tier-dot tier-slow" aria-hidden="true" />
            <span>&lt;60 偏慢</span>
          </span>
          <span className="opacity-70">· 虚线 P90</span>
        </span>
      </div>
    </div>
  );
}
