import type {
  DailyTpsPoint,
  LocalSpeedSummary,
  ModelSpeedEntry,
  ModelSpeedHarnessStat,
  RecentSpeedSample,
  UsageFeedSnapshot,
  UsageMachineFeed,
  UsageRow,
} from '@pocket-deck/shared';

export type UsageRange = 'today' | '7d' | '30d' | 'all';
export type UsageMetric = 'tokens' | 'cost';
export type ActivityChartMode = 'daily' | 'heatmap' | 'tps';
export type DailySplitBy = 'model' | 'harness' | 'machine';
export type YearActivityMode = 'daily' | 'weekly' | 'cumulative';
export type BreakdownTab = 'models' | 'harnesses' | 'machines';
export type LeaderboardSort = 'tps' | 'tokens' | 'cost';
export type SpeedTier = 'fast' | 'smooth' | 'slow' | 'none';

export interface UsageBucket {
  name: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  uncachedTokens: number;
  costUsd: number;
  turns: number;
  sessions: number;
  cacheHitRate: number;
}

export interface LedgerSummary {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  uncachedTokens: number;
  costUsd: number;
  estimatedCacheSavingsUsd: number;
  cacheHitRate: number;
  turns: number;
  sessions: number;
  activeDays: number;
  minDate: string | null;
  maxDate: string | null;
  byHarness: UsageBucket[];
  byModel: UsageBucket[];
}

export interface DailyUsagePoint {
  date: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  uncachedTokens: number;
  costUsd: number;
  turns: number;
  sessions: number;
}

export interface HeatmapCell {
  date: string;
  col: number;
  row: number;
  value: number;
  level: 0 | 1 | 2 | 3 | 4;
  isToday: boolean;
  point?: DailyUsagePoint;
}

export interface HeatmapMatrix {
  weeks: number;
  totalCols: number;
  startDate: string;
  endDate: string;
  cells: HeatmapCell[];
}

export interface ModelLeaderboardRow {
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  turns: number;
  sessions: number;
  cacheHitRate: number;
  outputShare: number;
  usdPer1MOut?: number;
  hasSpeed: boolean;
  samples: number;
  p10Tps?: number;
  p50Tps?: number;
  p90Tps?: number;
  avgDurationMs?: number;
  decodeSamples?: number;
  avgTtftMs?: number;
  p50TtftMs?: number;
  decodeP50Tps?: number;
  tier: SpeedTier;
  lastSeenAt?: string;
  harnesses: ModelSpeedHarnessStat[];
}

export interface FilteredSpeedHeadline {
  p50Tps?: number;
  p90Tps?: number;
  avgTtftMs?: number;
  samples: number;
  recent1hP50Tps?: number;
  recent1hSamples: number;
  tier: SpeedTier;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export function getTodayShanghai(now: Date = new Date()): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    if (DATE_RE.test(formatted)) return formatted;
  } catch {
    // Fall back to fixed UTC+8 offset
  }
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function parseYmdUtc(ymd: string): number {
  const parts = ymd.split('-');
  return Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
}

export function formatYmdUtc(utcMs: number): string {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDays(ymd: string, delta: number): string {
  return formatYmdUtc(parseYmdUtc(ymd) + delta * DAY_MS);
}

export function diffDays(startYmd: string, endYmd: string): number {
  return Math.round((parseYmdUtc(endYmd) - parseYmdUtc(startYmd)) / DAY_MS);
}

export function weekdayMon0(ymd: string): number {
  return (new Date(parseYmdUtc(ymd)).getUTCDay() + 6) % 7;
}

export function dateSpan(startYmd: string, endYmd: string): string[] {
  const out: string[] = [];
  const total = diffDays(startYmd, endYmd);
  if (total < 0) return out;
  for (let i = 0; i <= total; i += 1) {
    out.push(addDays(startYmd, i));
  }
  return out;
}

export function filterRowsByRange(rows: UsageRow[], range: UsageRange, todayYmd: string): UsageRow[] {
  if (range === 'today') {
    return rows.filter((r) => r.date === todayYmd);
  }
  if (range === '7d') {
    const cutoff = addDays(todayYmd, -6);
    return rows.filter((r) => r.date >= cutoff && r.date <= todayYmd);
  }
  if (range === '30d') {
    const cutoff = addDays(todayYmd, -29);
    return rows.filter((r) => r.date >= cutoff && r.date <= todayYmd);
  }
  return rows;
}

export function buildDailyDates(range: UsageRange, todayYmd: string, minDate: string | null): string[] {
  if (range === 'today') {
    return dateSpan(addDays(todayYmd, -13), todayYmd);
  }
  if (range === '7d') {
    return dateSpan(addDays(todayYmd, -6), todayYmd);
  }
  if (range === '30d') {
    return dateSpan(addDays(todayYmd, -29), todayYmd);
  }
  if (minDate && DATE_RE.test(minDate) && minDate <= todayYmd) {
    const span = diffDays(minDate, todayYmd) + 1;
    const start = span > 90 ? addDays(todayYmd, -89) : span < 14 ? addDays(todayYmd, -13) : minDate;
    return dateSpan(start, todayYmd);
  }
  return dateSpan(addDays(todayYmd, -29), todayYmd);
}

export function machineDisplayLabel(machine: { id: string; label?: string }): string {
  const label = machine.label?.trim();
  return label || machine.id;
}

export function selectMachineRows(
  feed: UsageFeedSnapshot | undefined,
  machineId: string | null,
): { rows: UsageRow[]; activeMachine: UsageMachineFeed | null } {
  if (!feed) return { rows: [], activeMachine: null };
  const machines = Array.isArray(feed.machines) ? feed.machines : [];
  if (machineId) {
    const found = machines.find((m) => m.id === machineId) ?? null;
    if (found) {
      return { rows: found.rows ?? [], activeMachine: found };
    }
  }
  return { rows: feed.rows ?? [], activeMachine: null };
}

export function filterUsageRows(
  rows: UsageRow[],
  filters: { harness?: string | null; model?: string | null; range?: UsageRange; todayYmd?: string },
): UsageRow[] {
  const ranged =
    filters.range && filters.todayYmd ? filterRowsByRange(rows, filters.range, filters.todayYmd) : rows;
  const harness = filters.harness?.trim() || null;
  const model = filters.model?.trim() || null;
  if (!harness && !model) return ranged;
  return ranged.filter((r) => (!harness || r.harness === harness) && (!model || r.model === model));
}

/**
 * Estimate cache savings in USD directly from a row's calculated API cost and
 * standard input/cache/output pricing ratios (cache_read ≈ 0.1x input,
 * cache_write ≈ 1.25x input, output ≈ 5x input). Self-consistent across models
 * without hardcoding stale vendor pricing tables.
 */
export function estimateRowCacheSavingsUsd(row: UsageRow): number {
  if (row.cacheReadTokens <= 0 || row.costUsd <= 0) return 0;
  const weightedM =
    (row.inputTokens + 0.1 * row.cacheReadTokens + 1.25 * row.cacheWriteTokens + 5 * row.outputTokens) /
    1_000_000;
  if (weightedM <= 0) return 0;
  const inferredInputRatePerM = row.costUsd / weightedM;
  const saved = (row.cacheReadTokens / 1_000_000) * 0.9 * inferredInputRatePerM;
  return Number.isFinite(saved) && saved > 0 ? saved : 0;
}

function addToBucket(map: Map<string, UsageBucket>, name: string, row: UsageRow): void {
  let b = map.get(name);
  if (!b) {
    b = {
      name,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      uncachedTokens: 0,
      costUsd: 0,
      turns: 0,
      sessions: 0,
      cacheHitRate: 0,
    };
    map.set(name, b);
  }
  const allTok = row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens + row.outputTokens;
  const uncachedTok = row.inputTokens + row.cacheWriteTokens + row.outputTokens;
  b.inputTokens += row.inputTokens;
  b.cacheReadTokens += row.cacheReadTokens;
  b.cacheWriteTokens += row.cacheWriteTokens;
  b.outputTokens += row.outputTokens;
  b.totalTokens += allTok;
  b.uncachedTokens += uncachedTok;
  b.costUsd += row.costUsd;
  b.turns += row.turns;
  b.sessions += row.sessions;
}

function finalizeBuckets(map: Map<string, UsageBucket>, metric: UsageMetric): UsageBucket[] {
  const list = Array.from(map.values());
  for (const b of list) {
    const denom = b.inputTokens + b.cacheReadTokens;
    b.cacheHitRate = denom > 0 ? b.cacheReadTokens / denom : 0;
  }
  return list.sort((a, b) => {
    if (metric === 'cost') {
      return b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || a.name.localeCompare(b.name);
    }
    return b.totalTokens - a.totalTokens || b.costUsd - a.costUsd || a.name.localeCompare(b.name);
  });
}

export function aggregateUsageRows(rows: UsageRow[], metric: UsageMetric = 'tokens'): LedgerSummary {
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let estimatedCacheSavingsUsd = 0;
  let turns = 0;
  let sessions = 0;
  let minDate: string | null = null;
  let maxDate: string | null = null;
  const activeDates = new Set<string>();
  const harnessMap = new Map<string, UsageBucket>();
  const modelMap = new Map<string, UsageBucket>();

  for (const r of rows) {
    const allTok = r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens;
    inputTokens += r.inputTokens;
    cacheReadTokens += r.cacheReadTokens;
    cacheWriteTokens += r.cacheWriteTokens;
    outputTokens += r.outputTokens;
    costUsd += r.costUsd;
    estimatedCacheSavingsUsd += estimateRowCacheSavingsUsd(r);
    turns += r.turns;
    sessions += r.sessions;
    if (allTok > 0) activeDates.add(r.date);
    if (minDate === null || r.date < minDate) minDate = r.date;
    if (maxDate === null || r.date > maxDate) maxDate = r.date;
    addToBucket(harnessMap, r.harness, r);
    addToBucket(modelMap, r.model, r);
  }

  const totalTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens;
  const uncachedTokens = inputTokens + cacheWriteTokens + outputTokens;
  const cacheDenom = inputTokens + cacheReadTokens;

  return {
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens,
    uncachedTokens,
    costUsd,
    estimatedCacheSavingsUsd,
    cacheHitRate: cacheDenom > 0 ? cacheReadTokens / cacheDenom : 0,
    turns,
    sessions,
    activeDays: activeDates.size,
    minDate,
    maxDate,
    byHarness: finalizeBuckets(harnessMap, metric),
    byModel: finalizeBuckets(modelMap, metric),
  };
}

export function indexUsageByDay(rows: UsageRow[]): {
  byDay: Map<string, DailyUsagePoint>;
  minDate: string | null;
  maxDate: string | null;
} {
  const byDay = new Map<string, DailyUsagePoint>();
  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const r of rows) {
    let d = byDay.get(r.date);
    if (!d) {
      d = {
        date: r.date,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        uncachedTokens: 0,
        costUsd: 0,
        turns: 0,
        sessions: 0,
      };
      byDay.set(r.date, d);
    }
    d.inputTokens += r.inputTokens;
    d.cacheReadTokens += r.cacheReadTokens;
    d.cacheWriteTokens += r.cacheWriteTokens;
    d.outputTokens += r.outputTokens;
    d.totalTokens += r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens;
    d.uncachedTokens += r.inputTokens + r.cacheWriteTokens + r.outputTokens;
    d.costUsd += r.costUsd;
    d.turns += r.turns;
    d.sessions += r.sessions;
    if (minDate === null || r.date < minDate) minDate = r.date;
    if (maxDate === null || r.date > maxDate) maxDate = r.date;
  }

  return { byDay, minDate, maxDate };
}

export function buildDailyUsageSeries(
  rows: UsageRow[],
  range: UsageRange,
  todayYmd: string,
): DailyUsagePoint[] {
  const { byDay, minDate } = indexUsageByDay(rows);
  const dates = buildDailyDates(range, todayYmd, minDate);
  return dates.map(
    (date) =>
      byDay.get(date) ?? {
        date,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        uncachedTokens: 0,
        costUsd: 0,
        turns: 0,
        sessions: 0,
      },
  );
}

export function computeHeatmapLeveler(values: number[]): (v: number) => 0 | 1 | 2 | 3 | 4 {
  const pos = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (pos.length === 0) return () => 0;
  const max = pos[pos.length - 1]!;
  const q = (p: number) => pos[Math.min(pos.length - 1, Math.floor((pos.length - 1) * p))]!;
  const q25 = q(0.25);
  const q50 = q(0.5);
  const q75 = q(0.75);
  const useQuartiles = pos.length >= 4 && q25 < q50 && q50 < q75;
  const t1 = useQuartiles ? q25 : max * 0.25;
  const t2 = useQuartiles ? q50 : max * 0.5;
  const t3 = useQuartiles ? q75 : max * 0.75;
  return (v: number) => {
    if (v <= 0) return 0;
    if (v <= t1) return 1;
    if (v <= t2) return 2;
    if (v <= t3) return 3;
    return 4;
  };
}

export function buildHeatmapMatrix(
  rows: UsageRow[],
  metric: UsageMetric,
  todayYmd: string,
  weeks = 26,
): HeatmapMatrix {
  const clampedWeeks = Math.max(4, Math.min(53, Math.round(weeks)));
  const startDate = addDays(todayYmd, -(clampedWeeks * 7 - 1));
  const dates = dateSpan(startDate, todayYmd);
  const { byDay } = indexUsageByDay(rows);

  const values = dates.map((d) => {
    const entry = byDay.get(d);
    if (!entry) return 0;
    return metric === 'cost' ? entry.costUsd : entry.totalTokens;
  });
  const levelOf = computeHeatmapLeveler(values);

  const cells: HeatmapCell[] = [];
  let col = 0;
  for (let i = 0; i < dates.length; i += 1) {
    const date = dates[i]!;
    const row = weekdayMon0(date);
    if (i > 0 && row === 0) col += 1;
    const val = values[i] ?? 0;
    cells.push({
      date,
      col,
      row,
      value: val,
      level: levelOf(val),
      isToday: date === todayYmd,
      point: byDay.get(date),
    });
  }

  return {
    weeks: clampedWeeks,
    totalCols: col + 1,
    startDate,
    endDate: todayYmd,
    cells,
  };
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

export function buildDailyTpsSeries(
  dailyTps: DailyTpsPoint[],
  recentSamples: RecentSpeedSample[] | undefined,
  range: UsageRange,
  todayYmd: string,
  filters?: { model?: string | null; harness?: string | null },
): DailyTpsPoint[] {
  const modelFilter = filters?.model?.trim() || null;
  const harnessFilter = filters?.harness?.trim() || null;

  const cutoff =
    range === 'today'
      ? addDays(todayYmd, -13)
      : range === '7d'
        ? addDays(todayYmd, -6)
        : range === '30d'
          ? addDays(todayYmd, -29)
          : addDays(todayYmd, -89);

  if (modelFilter || harnessFilter) {
    const matching = (recentSamples ?? []).filter((s) => {
      if (modelFilter && s.model !== modelFilter) return false;
      if (harnessFilter && s.harness.toLowerCase() !== harnessFilter.toLowerCase()) return false;
      if (range !== 'all' && (s.date < cutoff || s.date > todayYmd)) return false;
      return Number.isFinite(s.effectiveTps) && s.effectiveTps > 0;
    });

    const grouped = new Map<string, RecentSpeedSample[]>();
    for (const s of matching) {
      const list = grouped.get(s.date);
      if (list) list.push(s);
      else grouped.set(s.date, [s]);
    }

    const out: DailyTpsPoint[] = [];
    for (const [date, list] of grouped.entries()) {
      const tpsList = list.map((s) => s.decodeTps ?? s.effectiveTps).sort((a, b) => a - b);
      const ttfts = list.map((s) => s.ttftMs).filter((v): v is number => typeof v === 'number' && v >= 0);
      const outputTokens = list.reduce((acc, s) => acc + s.outputTokens, 0);
      const modelCounts = new Map<string, number>();
      for (const s of list) {
        modelCounts.set(s.model, (modelCounts.get(s.model) ?? 0) + 1);
      }
      let topModel: string | undefined;
      let topCount = 0;
      for (const [m, c] of modelCounts.entries()) {
        if (c > topCount) {
          topModel = m;
          topCount = c;
        }
      }
      out.push({
        date,
        samples: list.length,
        p50Tps: percentileSorted(tpsList, 0.5),
        p90Tps: percentileSorted(tpsList, 0.9),
        avgTtftMs: ttfts.length > 0 ? ttfts.reduce((a, b) => a + b, 0) / ttfts.length : undefined,
        outputTokens,
        topModel,
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  return [...dailyTps]
    .filter((pt) => {
      if (!DATE_RE.test(pt.date) || pt.samples <= 0) return false;
      if (range === 'all') return pt.date <= todayYmd;
      return pt.date >= cutoff && pt.date <= todayYmd;
    })
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-90);
}

export function classifySpeedTier(tps?: number): SpeedTier {
  if (tps === undefined || !Number.isFinite(tps) || tps <= 0) return 'none';
  if (tps >= 150) return 'fast';
  if (tps >= 60) return 'smooth';
  return 'slow';
}

export function speedTierLabel(tier: SpeedTier): string {
  switch (tier) {
    case 'fast':
      return '极速';
    case 'smooth':
      return '流畅';
    case 'slow':
      return '偏慢';
    default:
      return '无测速';
  }
}

export function buildModelLeaderboard(
  usageBuckets: UsageBucket[],
  speedModels: ModelSpeedEntry[],
  sortBy: LeaderboardSort,
  options?: { harnessFilter?: string | null; includeSpeedOnly?: boolean },
): ModelLeaderboardRow[] {
  const harnessFilter = options?.harnessFilter?.trim() || null;
  const includeSpeedOnly = options?.includeSpeedOnly ?? true;

  const usageByModel = new Map<string, UsageBucket>();
  for (const b of usageBuckets) {
    usageByModel.set(b.name, b);
  }

  const speedByModel = new Map<string, ModelSpeedEntry>();
  for (const s of speedModels) {
    speedByModel.set(s.model, s);
  }

  const allModelNames = new Set<string>(usageByModel.keys());
  if (includeSpeedOnly || usageBuckets.length === 0) {
    for (const s of speedModels) {
      if (harnessFilter) {
        const hasMatch = s.harnesses.some((h) => h.harness.toLowerCase() === harnessFilter.toLowerCase());
        if (!hasMatch) continue;
      }
      allModelNames.add(s.model);
    }
  }

  const rows: ModelLeaderboardRow[] = [];
  for (const model of allModelNames) {
    const usage = usageByModel.get(model);
    const speed = speedByModel.get(model);
    const matchedHarness: ModelSpeedHarnessStat | undefined =
      harnessFilter && speed
        ? speed.harnesses.find((h) => h.harness.toLowerCase() === harnessFilter.toLowerCase())
        : undefined;

    const inputTokens = usage?.inputTokens ?? (harnessFilter ? 0 : (speed?.inputTokens ?? 0));
    const cacheReadTokens = usage?.cacheReadTokens ?? (harnessFilter ? 0 : (speed?.cacheReadTokens ?? 0));
    const cacheWriteTokens = usage?.cacheWriteTokens ?? (harnessFilter ? 0 : (speed?.cacheWriteTokens ?? 0));
    const outputTokens =
      usage?.outputTokens ?? matchedHarness?.outputTokens ?? (harnessFilter ? 0 : (speed?.outputTokens ?? 0));
    const totalTokens =
      usage?.totalTokens ?? matchedHarness?.totalTokens ?? (harnessFilter ? 0 : (speed?.totalTokens ?? 0));
    const costUsd = usage?.costUsd ?? matchedHarness?.costUsd ?? (harnessFilter ? 0 : (speed?.costUsd ?? 0));
    const turns = usage?.turns ?? 0;
    const sessions = usage?.sessions ?? 0;

    const cacheDenom = inputTokens + cacheReadTokens;
    const cacheHitRate =
      cacheDenom > 0
        ? cacheReadTokens / cacheDenom
        : (matchedHarness?.cacheHitRate ?? (harnessFilter ? 0 : (speed?.cacheHitRate ?? 0)));
    const outputShare =
      totalTokens > 0 ? outputTokens / totalTokens : !harnessFilter && speed ? speed.outputShare : 0;
    const usdPer1MOut =
      outputTokens > 0 && costUsd > 0
        ? (costUsd / outputTokens) * 1_000_000
        : !harnessFilter
          ? speed?.usdPer1MOut
          : undefined;

    let samples = 0;
    let p10Tps: number | undefined;
    let p50Tps: number | undefined;
    let p90Tps: number | undefined;
    let avgDurationMs: number | undefined;
    let decodeSamples: number | undefined;
    let avgTtftMs: number | undefined;
    let p50TtftMs: number | undefined;
    let decodeP50Tps: number | undefined;

    if (harnessFilter) {
      if (matchedHarness && matchedHarness.samples > 0) {
        samples = matchedHarness.samples;
        p50Tps = matchedHarness.p50Tps;
        p90Tps = matchedHarness.p90Tps;
        if (speed && speed.harnesses.length === 1) {
          p10Tps = speed.p10Tps;
          p50TtftMs = speed.p50TtftMs;
        }
        avgDurationMs = matchedHarness.avgDurationMs;
        avgTtftMs = matchedHarness.avgTtftMs;
        decodeP50Tps = matchedHarness.decodeP50Tps;
        decodeSamples = matchedHarness.decodeSamples;
      }
    } else if (speed && speed.samples > 0) {
      samples = speed.samples;
      p10Tps = speed.p10Tps;
      p50Tps = speed.p50Tps;
      p90Tps = speed.p90Tps;
      avgDurationMs = speed.avgDurationMs;
      decodeSamples = speed.decodeSamples;
      avgTtftMs = speed.avgTtftMs;
      p50TtftMs = speed.p50TtftMs;
      decodeP50Tps = speed.decodeP50Tps;
    }

    const headlineTps = decodeP50Tps ?? p50Tps;
    const hasSpeed = samples > 0 && headlineTps !== undefined && headlineTps > 0;

    rows.push({
      model,
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      totalTokens,
      costUsd,
      turns,
      sessions,
      cacheHitRate,
      outputShare,
      usdPer1MOut,
      hasSpeed,
      samples,
      p10Tps,
      p50Tps,
      p90Tps,
      avgDurationMs,
      decodeSamples,
      avgTtftMs,
      p50TtftMs,
      decodeP50Tps,
      tier: classifySpeedTier(p50Tps),
      lastSeenAt: speed?.lastSeenAt,
      harnesses: speed?.harnesses ?? [],
    });
  }

  return rows.sort((a, b) => {
    if (sortBy === 'tps') {
      if (a.hasSpeed !== b.hasSpeed) return a.hasSpeed ? -1 : 1;
      const aTps = a.p50Tps ?? 0;
      const bTps = b.p50Tps ?? 0;
      return (
        bTps - aTps ||
        b.samples - a.samples ||
        b.totalTokens - a.totalTokens ||
        a.model.localeCompare(b.model)
      );
    }
    if (sortBy === 'cost') {
      return (
        b.costUsd - a.costUsd ||
        b.totalTokens - a.totalTokens ||
        (b.p50Tps ?? 0) - (a.p50Tps ?? 0) ||
        a.model.localeCompare(b.model)
      );
    }
    return (
      b.totalTokens - a.totalTokens ||
      b.costUsd - a.costUsd ||
      (b.p50Tps ?? 0) - (a.p50Tps ?? 0) ||
      a.model.localeCompare(b.model)
    );
  });
}

export function computeFilteredSpeedHeadline(
  speed: LocalSpeedSummary | undefined,
  leaderboard: ModelLeaderboardRow[],
  filters: { model?: string | null; harness?: string | null },
): FilteredSpeedHeadline {
  const modelFilter = filters.model?.trim() || null;
  const harnessFilter = filters.harness?.trim() || null;

  if (!modelFilter && !harnessFilter) {
    const p50 = speed?.overallP50Tps;
    return {
      p50Tps: p50,
      p90Tps: speed?.overallP90Tps,
      avgTtftMs: speed?.overallAvgTtftMs,
      samples: speed?.totalSamples ?? 0,
      recent1hP50Tps: speed?.recent1hP50Tps,
      recent1hSamples: speed?.recent1hSamples ?? 0,
      tier: classifySpeedTier(p50),
    };
  }

  if (modelFilter) {
    const row = leaderboard.find((r) => r.model === modelFilter);
    const p50 = row?.p50Tps;
    return {
      p50Tps: p50,
      p90Tps: row?.p90Tps,
      avgTtftMs: row?.p50TtftMs ?? row?.avgTtftMs,
      samples: row?.samples ?? 0,
      recent1hSamples: 0,
      tier: classifySpeedTier(p50),
    };
  }

  // Harness-only filter: sample-weighted approximation across matching rows
  const speedRows = leaderboard.filter((r) => r.hasSpeed && r.p50Tps !== undefined);
  const totalSamples = speedRows.reduce((acc, r) => acc + r.samples, 0);
  if (totalSamples === 0) {
    return { samples: 0, recent1hSamples: 0, tier: 'none' };
  }
  const weightedP50 = speedRows.reduce((acc, r) => acc + (r.p50Tps ?? 0) * r.samples, 0) / totalSamples;
  const weightedP90 =
    speedRows.reduce((acc, r) => acc + (r.p90Tps ?? r.p50Tps ?? 0) * r.samples, 0) / totalSamples;
  const ttftRows = speedRows.filter((r) => r.avgTtftMs !== undefined);
  const ttftDenom = ttftRows.reduce((acc, r) => acc + (r.decodeSamples ?? r.samples), 0);
  const avgTtftMs =
    ttftDenom > 0
      ? ttftRows.reduce((acc, r) => acc + (r.avgTtftMs ?? 0) * (r.decodeSamples ?? r.samples), 0) / ttftDenom
      : undefined;

  return {
    p50Tps: weightedP50,
    p90Tps: weightedP90,
    avgTtftMs,
    samples: totalSamples,
    recent1hSamples: 0,
    tier: classifySpeedTier(weightedP50),
  };
}

/**
 * Scope the speed hero headline (`p50Tps`, `p90Tps`, `samples`, `avgTtftMs`) to the
 * active `pinnedDate` or time `range` using the already-filtered `tpsSeries`.
 * Falls back to `baseHeadline` when `range === 'all'` and no `pinnedDate` is set.
 */
export function resolveSpeedHeadlineForScope(
  baseHeadline: FilteredSpeedHeadline,
  tpsSeries: DailyTpsPoint[],
  scope: { range: UsageRange; todayYmd: string; pinnedDate?: string | null },
): FilteredSpeedHeadline {
  const pinnedDate = scope.pinnedDate?.trim() || null;
  if (!pinnedDate && scope.range === 'all') {
    return baseHeadline;
  }

  let scopedPoints: DailyTpsPoint[];
  if (pinnedDate) {
    scopedPoints = tpsSeries.filter((p) => p.date === pinnedDate);
  } else if (scope.range === 'today') {
    scopedPoints = tpsSeries.filter((p) => p.date === scope.todayYmd);
  } else {
    const cutoff = scope.range === '7d' ? addDays(scope.todayYmd, -6) : addDays(scope.todayYmd, -29);
    scopedPoints = tpsSeries.filter((p) => p.date >= cutoff && p.date <= scope.todayYmd);
  }

  const valid = scopedPoints.filter((p) => p.samples > 0 && Number.isFinite(p.p50Tps) && p.p50Tps > 0);
  const totalSamples = valid.reduce((acc, p) => acc + p.samples, 0);
  if (totalSamples <= 0) {
    return {
      samples: 0,
      recent1hP50Tps: baseHeadline.recent1hP50Tps,
      recent1hSamples: baseHeadline.recent1hSamples,
      tier: 'none',
    };
  }

  const p50Tps = valid.reduce((acc, p) => acc + p.p50Tps * p.samples, 0) / totalSamples;
  const p90Tps =
    valid.reduce((acc, p) => acc + (p.p90Tps > 0 ? p.p90Tps : p.p50Tps) * p.samples, 0) / totalSamples;
  const ttftPoints = valid.filter(
    (p) => typeof p.avgTtftMs === 'number' && Number.isFinite(p.avgTtftMs) && p.avgTtftMs >= 0,
  );
  const ttftDenom = ttftPoints.reduce((acc, p) => acc + p.samples, 0);
  const avgTtftMs =
    ttftDenom > 0
      ? ttftPoints.reduce((acc, p) => acc + (p.avgTtftMs ?? 0) * p.samples, 0) / ttftDenom
      : undefined;

  return {
    p50Tps,
    p90Tps,
    avgTtftMs,
    samples: totalSamples,
    recent1hP50Tps: baseHeadline.recent1hP50Tps,
    recent1hSamples: baseHeadline.recent1hSamples,
    tier: classifySpeedTier(p50Tps),
  };
}

function trimDecimals(s: string): string {
  return s.includes('.') ? s.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1') : s;
}

export function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  const units: Array<[number, string]> = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];
  for (let i = 0; i < units.length; i += 1) {
    const [div, suf] = units[i]!;
    if (n >= div) {
      let v = n / div;
      let dec = v >= 100 ? 0 : v >= 10 ? 1 : 2;
      if (Number(v.toFixed(dec)) >= 1000 && i > 0) {
        const [nextDiv, nextSuf] = units[i - 1]!;
        v = n / nextDiv;
        dec = 2;
        return trimDecimals(v.toFixed(dec)) + nextSuf;
      }
      return trimDecimals(v.toFixed(dec)) + suf;
    }
  }
  return String(Math.round(n));
}

export function fmtUsd(usd: number, compact = false): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.005) return '<$0.01';
  if (compact && usd >= 1000) {
    return `$${Math.round(usd).toLocaleString('en-US')}`;
  }
  return `$${usd.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString('en-US');
}

export function fmtPct(part: number, whole: number): string {
  if (!Number.isFinite(whole) || whole <= 0 || !Number.isFinite(part) || part <= 0) return '0%';
  const p = (part / whole) * 100;
  if (p < 0.1) return '<0.1%';
  return `${p.toFixed(1)}%`;
}

export function fmtRatePct(rate?: number): string {
  if (rate === undefined || !Number.isFinite(rate) || rate < 0) return '—';
  if (rate === 0) return '0%';
  const p = rate * 100;
  if (p < 0.1) return '<0.1%';
  return `${p.toFixed(1)}%`;
}

export function fmtTpsNum(tps?: number): string {
  if (tps === undefined || !Number.isFinite(tps) || tps <= 0) return '—';
  if (tps < 10) return tps.toFixed(1);
  return String(Math.round(tps));
}

export function fmtTps(tps?: number): string {
  const num = fmtTpsNum(tps);
  return num === '—' ? '—' : `${num} tok/s`;
}

export function fmtMs(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

export function formatSyncTime(iso?: string): string {
  if (!iso) return 'UTC+8';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'UTC+8';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ms));
    const map: Record<string, string> = {};
    for (const p of parts) map[p.type] = p.value;
    const hour = map.hour === '24' ? '00' : map.hour;
    if (map.month && map.day && hour && map.minute) {
      return `${map.month} ${map.day}, ${hour}:${map.minute}`;
    }
  } catch {
    // Fall back to manual UTC+8
  }
  const cn = new Date(ms + 8 * 3600 * 1000);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hh = String(cn.getUTCHours()).padStart(2, '0');
  const mm = String(cn.getUTCMinutes()).padStart(2, '0');
  return `${months[cn.getUTCMonth()] ?? 'Jan'} ${cn.getUTCDate()}, ${hh}:${mm}`;
}

export function formatDailyUsageReadout(point: DailyUsagePoint | undefined, dateStr: string): string {
  const tok = point?.totalTokens ?? 0;
  const cost = point?.costUsd ?? 0;
  const turns = point?.turns ?? 0;
  return `${dateStr} · ${fmtTok(tok)} tokens · ${fmtUsd(cost)} · ${fmtInt(turns)} 轮`;
}

export function formatDailyTpsReadout(point: DailyTpsPoint | undefined, dateStr: string): string {
  if (!point || point.samples <= 0) {
    return `${dateStr} · 无测速样本`;
  }
  const parts = [
    dateStr,
    `P50 ${fmtTps(point.p50Tps)}`,
    `P90 ${fmtTps(point.p90Tps)}`,
    `n=${fmtInt(point.samples)}`,
  ];
  if (point.avgTtftMs !== undefined && point.avgTtftMs >= 0) {
    parts.push(`TTFT ${fmtMs(point.avgTtftMs)}`);
  }
  if (point.topModel) {
    parts.push(point.topModel);
  }
  return parts.join(' · ');
}

// ============================================================================
// still.fail-inspired Period Delta, Stacked Split Daily Bars, Year 3-Mode Grid
// ============================================================================

export interface PeriodDelta {
  current: number;
  previous: number;
  pct: number | null;
  text: string | null;
  trend: 'up' | 'down' | 'flat' | '';
  versusLabel: string;
}

export function formatShortMd(ymd: string, todayYmd?: string): string {
  if (todayYmd && ymd === todayYmd) return '今天';
  if (!DATE_RE.test(ymd)) return ymd;
  const m = Number(ymd.slice(5, 7));
  const d = Number(ymd.slice(8, 10));
  return `${m}/${d}`;
}

export function filterRowsByDate(rows: UsageRow[], dateYmd: string | null): UsageRow[] {
  if (!dateYmd || !DATE_RE.test(dateYmd)) return rows;
  return rows.filter((r) => r.date === dateYmd);
}

/**
 * Period-over-period comparison (e.g. 7d vs previous 7d, 30d vs previous 30d, today vs yesterday).
 * Returns null `text` when `range === 'all'` or the comparison window has no baseline data.
 */
export function computePeriodDelta(
  rows: UsageRow[],
  range: UsageRange,
  todayYmd: string,
  metric: UsageMetric,
): PeriodDelta {
  if (range === 'all') {
    return { current: 0, previous: 0, pct: null, text: null, trend: '', versusLabel: '' };
  }

  const spanDays = range === 'today' ? 1 : range === '7d' ? 7 : 30;
  const versusLabel = range === 'today' ? '较昨日' : range === '7d' ? '较前 7 天' : '较前 30 天';
  const curStart = addDays(todayYmd, -(spanDays - 1));
  const prevStart = addDays(todayYmd, -(2 * spanDays - 1));
  const prevEnd = addDays(todayYmd, -spanDays);

  let current = 0;
  let previous = 0;
  for (const r of rows) {
    if (!DATE_RE.test(r.date)) continue;
    const val =
      metric === 'cost' ? r.costUsd : r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens;
    if (r.date >= curStart && r.date <= todayYmd) {
      current += val;
    } else if (r.date >= prevStart && r.date <= prevEnd) {
      previous += val;
    }
  }

  if (!(previous > 0)) {
    return { current, previous, pct: null, text: null, trend: '', versusLabel };
  }

  const pct = ((current - previous) / previous) * 100;
  if (Math.abs(pct) < 0.5) {
    return { current, previous, pct: 0, text: '持平', trend: 'flat', versusLabel };
  }
  const abs = Math.abs(pct);
  const numStr = abs >= 10 ? String(Math.round(abs)) : abs.toFixed(1).replace(/\.0$/, '');
  return {
    current,
    previous,
    pct,
    text: `${pct > 0 ? '↑' : '↓'}${numStr}%`,
    trend: pct > 0 ? 'up' : 'down',
    versusLabel,
  };
}

/**
 * Clean human-friendly Y-axis upper bound (1, 2, 2.5, 5 × 10^k), after still.fail's scale.ts.
 */
export function niceChartScale(maxValue: number): { top: number; mid: number } {
  if (!Number.isFinite(maxValue) || maxValue <= 0) {
    return { top: 1, mid: 0.5 };
  }
  const exp = Math.floor(Math.log10(maxValue));
  const pow = 10 ** exp;
  const frac = maxValue / pow;
  let mult = 10;
  if (frac <= 1) mult = 1;
  else if (frac <= 2) mult = 2;
  else if (frac <= 2.5) mult = 2.5;
  else if (frac <= 5) mult = 5;
  const top = mult * pow;
  return { top, mid: top / 2 };
}

export interface StackedSeriesMeta {
  key: string;
  label: string;
  colorIdx: number;
  isOther?: boolean;
  value: number;
  pinnedValue?: number;
  totalTokens: number;
  costUsd: number;
}

export interface StackedDaySegment {
  key: string;
  label: string;
  colorIdx: number;
  isOther?: boolean;
  value: number;
  share: number;
}

export interface StackedDailyPoint {
  date: string;
  label: string;
  tick: string;
  isToday: boolean;
  totalValue: number;
  totalTokens: number;
  costUsd: number;
  turns: number;
  segments: StackedDaySegment[];
}

export interface StackedDailyChartData {
  splitBy: DailySplitBy;
  metric: UsageMetric;
  series: StackedSeriesMeta[];
  days: StackedDailyPoint[];
  scaleTop: number;
  scaleMid: number;
  maxValue: number;
  peakDate: string | null;
}

const MAX_NAMED_SERIES = 4;

/**
 * Build stacked daily bar data split by model, harness, or machine (top 4 + "其他"),
 * supporting single-day legend narrowing (`pinnedDate`) while keeping all days on the plot.
 */
export function buildStackedDailySeries(options: {
  rows: UsageRow[];
  machines?: UsageMachineFeed[];
  splitBy: DailySplitBy;
  metric: UsageMetric;
  range: UsageRange;
  todayYmd: string;
  pinnedDate?: string | null;
  harnessFilter?: string | null;
  modelFilter?: string | null;
}): StackedDailyChartData {
  const {
    rows,
    machines = [],
    splitBy,
    metric,
    range,
    todayYmd,
    pinnedDate = null,
    harnessFilter = null,
    modelFilter = null,
  } = options;

  // Build ordered date axis (`today` shows trailing 7d context so bars remain comparable)
  const dateSet = new Set<string>();
  const dayDates: string[] = [];
  if (range === 'today' || range === '7d' || range === '30d') {
    const span = range === '30d' ? 30 : 7;
    for (let i = span - 1; i >= 0; i -= 1) {
      const d = addDays(todayYmd, -i);
      dayDates.push(d);
      dateSet.add(d);
    }
  } else {
    // 'all': trailing up to 60 days ending at today (or earliest row if shorter)
    let minD: string | null = null;
    for (const r of rows) {
      if (DATE_RE.test(r.date) && r.date <= todayYmd && (minD === null || r.date < minD)) {
        minD = r.date;
      }
    }
    const start = minD && minD > addDays(todayYmd, -59) ? minD : addDays(todayYmd, -59);
    const totalDays = Math.min(60, Math.max(1, diffDays(start, todayYmd) + 1));
    for (let i = totalDays - 1; i >= 0; i -= 1) {
      const d = addDays(todayYmd, -i);
      dayDates.push(d);
      dateSet.add(d);
    }
  }

  // Collect raw records tagged with split key
  interface SplitRecord {
    date: string;
    key: string;
    label: string;
    value: number;
    tokens: number;
    cost: number;
    turns: number;
  }

  const records: SplitRecord[] = [];
  if (splitBy === 'machine' && machines.length > 0) {
    for (const m of machines) {
      const mLabel = machineDisplayLabel(m);
      for (const r of m.rows) {
        if (!dateSet.has(r.date)) continue;
        if (harnessFilter && r.harness !== harnessFilter) continue;
        if (modelFilter && r.model !== modelFilter) continue;
        const tokens = r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens;
        const value = metric === 'cost' ? r.costUsd : tokens;
        records.push({
          date: r.date,
          key: m.id,
          label: mLabel,
          value,
          tokens,
          cost: r.costUsd,
          turns: r.turns,
        });
      }
    }
  } else {
    for (const r of rows) {
      if (!dateSet.has(r.date)) continue;
      const key = splitBy === 'harness' ? r.harness : r.model;
      const tokens = r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens;
      const value = metric === 'cost' ? r.costUsd : tokens;
      records.push({
        date: r.date,
        key,
        label: key,
        value,
        tokens,
        cost: r.costUsd,
        turns: r.turns,
      });
    }
  }

  // Rank keys across the shown period
  const totalsByKey = new Map<
    string,
    { key: string; label: string; value: number; pinnedValue: number; tokens: number; cost: number }
  >();
  for (const rec of records) {
    let entry = totalsByKey.get(rec.key);
    if (!entry) {
      entry = {
        key: rec.key,
        label: rec.label,
        value: 0,
        pinnedValue: 0,
        tokens: 0,
        cost: 0,
      };
      totalsByKey.set(rec.key, entry);
    }
    entry.value += rec.value;
    entry.tokens += rec.tokens;
    entry.cost += rec.cost;
    if (pinnedDate && rec.date === pinnedDate) {
      entry.pinnedValue += rec.value;
    }
  }

  const ranked = Array.from(totalsByKey.values())
    .filter((x) => x.value > 0 || x.tokens > 0)
    .sort((a, b) => b.value - a.value || b.tokens - a.tokens || a.label.localeCompare(b.label));

  const topCount = ranked.length > MAX_NAMED_SERIES + 1 ? MAX_NAMED_SERIES : ranked.length;
  const topKeys = ranked.slice(0, topCount);
  const topKeySet = new Set(topKeys.map((t) => t.key));
  const hasOther = ranked.length > topCount;

  const series: StackedSeriesMeta[] = topKeys.map((t, idx) => ({
    key: t.key,
    label: t.label,
    colorIdx: idx,
    value: t.value,
    ...(pinnedDate ? { pinnedValue: t.pinnedValue } : {}),
    totalTokens: t.tokens,
    costUsd: t.cost,
  }));

  if (hasOther) {
    const rest = ranked.slice(topCount);
    series.push({
      key: '__other__',
      label: '其他',
      colorIdx: MAX_NAMED_SERIES,
      isOther: true,
      value: rest.reduce((s, r) => s + r.value, 0),
      ...(pinnedDate ? { pinnedValue: rest.reduce((s, r) => s + r.pinnedValue, 0) } : {}),
      totalTokens: rest.reduce((s, r) => s + r.tokens, 0),
      costUsd: rest.reduce((s, r) => s + r.cost, 0),
    });
  }

  // Group records per day
  const byDay = new Map<
    string,
    {
      totalValue: number;
      totalTokens: number;
      costUsd: number;
      turns: number;
      parts: Map<string, number>;
    }
  >();
  for (const d of dayDates) {
    byDay.set(d, {
      totalValue: 0,
      totalTokens: 0,
      costUsd: 0,
      turns: 0,
      parts: new Map(),
    });
  }

  for (const rec of records) {
    const dayAcc = byDay.get(rec.date);
    if (!dayAcc) continue;
    dayAcc.totalValue += rec.value;
    dayAcc.totalTokens += rec.tokens;
    dayAcc.costUsd += rec.cost;
    dayAcc.turns += rec.turns;
    const bucketKey = topKeySet.has(rec.key) ? rec.key : '__other__';
    dayAcc.parts.set(bucketKey, (dayAcc.parts.get(bucketKey) ?? 0) + rec.value);
  }

  const many = dayDates.length > 10;
  let maxValue = 0;
  let peakDate: string | null = null;

  const days: StackedDailyPoint[] = dayDates.map((date, idx) => {
    const acc = byDay.get(date)!;
    if (acc.totalValue > maxValue) {
      maxValue = acc.totalValue;
      peakDate = date;
    }
    const label = formatShortMd(date, todayYmd);
    const tick = !many || date === todayYmd || (dayDates.length - 1 - idx) % 7 === 0 ? label : '';
    const segments: StackedDaySegment[] = [];
    for (const s of series) {
      const v = acc.parts.get(s.key) ?? 0;
      if (v <= 0) continue;
      segments.push({
        key: s.key,
        label: s.label,
        colorIdx: s.colorIdx,
        isOther: s.isOther,
        value: v,
        share: acc.totalValue > 0 ? v / acc.totalValue : 0,
      });
    }
    return {
      date,
      label,
      tick,
      isToday: date === todayYmd,
      totalValue: acc.totalValue,
      totalTokens: acc.totalTokens,
      costUsd: acc.costUsd,
      turns: acc.turns,
      segments,
    };
  });

  const { top: scaleTop, mid: scaleMid } = niceChartScale(maxValue);

  return {
    splitBy,
    metric,
    series,
    days,
    scaleTop,
    scaleMid,
    maxValue,
    peakDate,
  };
}

export interface YearMonthLabel {
  col: number;
  span: number;
  label: string;
}

export interface YearWeekColumn {
  col: number;
  startDate: string;
  endDate: string;
  value: number;
  totalTokens: number;
  costUsd: number;
  turns: number;
  heightRows: number; // 0..7
  runningValue: number;
  runningTokens: number;
  runningCostUsd: number;
  cumulativeRows: number; // 0..7
}

export interface YearActivityGrid {
  weeks: number;
  startDate: string;
  endDate: string;
  months: YearMonthLabel[];
  cells: HeatmapCell[];
  weekCols: YearWeekColumn[];
  maxDayValue: number;
  maxWeekValue: number;
  totalValue: number;
}

const MONTH_SHORT_ZH = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
];

/**
 * 3-mode annual activity grid (after still.fail `usage-summary.ts` + `usage_year_node`):
 * - `daily`: graded intensity squares (0..4)
 * - `weekly`: 7-row bar height per week
 * - `cumulative`: running total growth curve per week
 */
export function buildYearActivityGrid(
  rows: UsageRow[],
  metric: UsageMetric,
  todayYmd: string,
  weeks = 52,
): YearActivityGrid {
  const safeWeeks = Math.max(8, Math.min(53, Math.round(weeks)));
  const matrix = buildHeatmapMatrix(rows, metric, todayYmd, safeWeeks);
  const { byDay } = indexUsageByDay(rows);

  const cellsByCol = new Map<number, HeatmapCell[]>();
  let maxDayValue = 0;
  for (const c of matrix.cells) {
    let list = cellsByCol.get(c.col);
    if (!list) {
      list = [];
      cellsByCol.set(c.col, list);
    }
    list.push(c);
    if (c.value > maxDayValue) maxDayValue = c.value;
  }

  const rawWeeks: Array<{
    col: number;
    startDate: string;
    endDate: string;
    value: number;
    totalTokens: number;
    costUsd: number;
    turns: number;
  }> = [];

  let maxWeekValue = 0;
  for (let col = 0; col < matrix.totalCols; col += 1) {
    const colCells = cellsByCol.get(col) ?? [];
    if (colCells.length === 0) continue;
    const rawStart = colCells[0]!.date;
    const rawEnd = colCells[colCells.length - 1]!.date;
    const startDate =
      rawStart < matrix.startDate ? matrix.startDate : rawStart > todayYmd ? todayYmd : rawStart;
    const endDate = rawEnd < startDate ? startDate : rawEnd > todayYmd ? todayYmd : rawEnd;

    let value = 0;
    let totalTokens = 0;
    let costUsd = 0;
    let turns = 0;
    for (const c of colCells) {
      if (c.date < matrix.startDate || c.date > todayYmd) continue;
      const pt = c.point ?? byDay.get(c.date);
      if (!pt) continue;
      value += metric === 'cost' ? pt.costUsd : pt.totalTokens;
      totalTokens += pt.totalTokens;
      costUsd += pt.costUsd;
      turns += pt.turns;
    }
    if (value > maxWeekValue) maxWeekValue = value;
    rawWeeks.push({ col, startDate, endDate, value, totalTokens, costUsd, turns });
  }

  let runningValue = 0;
  let runningTokens = 0;
  let runningCostUsd = 0;
  const totalValue = rawWeeks.reduce((s, w) => s + w.value, 0);

  const weekCols: YearWeekColumn[] = rawWeeks.map((w) => {
    runningValue += w.value;
    runningTokens += w.totalTokens;
    runningCostUsd += w.costUsd;
    const heightRows =
      w.value <= 0 || maxWeekValue <= 0
        ? 0
        : Math.min(7, Math.max(1, Math.ceil((w.value * 7) / maxWeekValue)));
    const cumulativeRows =
      runningValue <= 0 || totalValue <= 0
        ? 0
        : Math.min(7, Math.max(1, Math.ceil((runningValue * 7) / totalValue)));
    return {
      ...w,
      heightRows,
      runningValue,
      runningTokens,
      runningCostUsd,
      cumulativeRows,
    };
  });

  // Month headers aligned to the actual week columns derived from matrix cells
  const monthStarts: Array<{ col: number; label: string }> = [];
  let lastMonthKey = '';
  for (const w of rawWeeks) {
    const colCells = cellsByCol.get(w.col) ?? [];
    const firstOfMonth = colCells.find((c) => c.date.slice(8, 10) === '01');
    const anchorDate = firstOfMonth?.date ?? (w.col === 0 ? w.startDate : null);
    if (!anchorDate) continue;
    const monthKey = anchorDate.slice(0, 7);
    if (monthKey === lastMonthKey) continue;
    lastMonthKey = monthKey;
    const monthIdx = Number(anchorDate.slice(5, 7)) - 1;
    monthStarts.push({ col: w.col, label: MONTH_SHORT_ZH[monthIdx] ?? '' });
  }
  const months: YearMonthLabel[] = monthStarts.map((m, idx) => {
    const nextCol = idx + 1 < monthStarts.length ? monthStarts[idx + 1]!.col : matrix.totalCols;
    return { col: m.col, span: Math.max(1, nextCol - m.col), label: m.label };
  });

  return {
    weeks: matrix.totalCols,
    startDate: matrix.startDate,
    endDate: matrix.endDate,
    months,
    cells: matrix.cells,
    weekCols,
    maxDayValue,
    maxWeekValue,
    totalValue,
  };
}

export function formatRelativeTimeShort(iso: string, nowMs = Date.now()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m 前`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h 前`;
  return formatSyncTime(iso);
}

export function formatAxisValue(val: number, metric: UsageMetric): string {
  if (metric === 'cost') {
    if (val <= 0) return '$0';
    if (val >= 100) return `$${Math.round(val).toLocaleString('en-US')}`;
    if (val >= 1) return `$${trimDecimals(val.toFixed(1))}`;
    return `$${trimDecimals(val.toFixed(2))}`;
  }
  return fmtTok(val);
}
