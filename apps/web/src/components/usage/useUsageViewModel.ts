import type { HerdrStatus, UsageDashboardResponse } from '@pocket-deck/shared';
import { useMemo } from 'react';
import {
  aggregateUsageRows,
  buildDailyTpsSeries,
  buildModelLeaderboard,
  buildStackedDailySeries,
  computeFilteredSpeedHeadline,
  computePeriodDelta,
  type DailySplitBy,
  filterRowsByDate,
  filterUsageRows,
  getTodayShanghai,
  type LeaderboardSort,
  machineDisplayLabel,
  resolveSpeedHeadlineForScope,
  selectMachineRows,
  type UsageMetric,
  type UsageRange,
} from '../../lib/usage-analytics';
import type { HarnessSpeedSummary, LiveFleetStatus, MachineUsageSummary } from './types';

export interface UseUsageViewModelParams {
  data: UsageDashboardResponse | null;
  herdrStatus: HerdrStatus | null;
  range: UsageRange;
  metric: UsageMetric;
  splitBy: DailySplitBy;
  sortBy: LeaderboardSort;
  machineFilter: string | null;
  harnessFilter: string | null;
  modelFilter: string | null;
  pinnedDate: string | null;
}

export function useUsageViewModel({
  data,
  herdrStatus,
  range,
  metric,
  splitBy,
  sortBy,
  machineFilter,
  harnessFilter,
  modelFilter,
  pinnedDate,
}: UseUsageViewModelParams) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh UTC+8 date when a new data snapshot arrives
  const todayYmd = useMemo(() => getTodayShanghai(), [data?.generatedAt]);

  const { rows: machineRows, activeMachine } = useMemo(
    () => selectMachineRows(data?.feed, machineFilter),
    [data?.feed, machineFilter],
  );

  // Machine summary list sorted by volume/cost
  const machineTotals = useMemo<MachineUsageSummary[]>(() => {
    const machines = data?.feed.machines ?? [];
    return machines
      .map((m) => {
        const stats = aggregateUsageRows(
          filterUsageRows(m.rows, {
            range,
            todayYmd,
            harness: harnessFilter,
            model: modelFilter,
          }),
          metric,
        );
        const dayStats = pinnedDate
          ? aggregateUsageRows(
              filterRowsByDate(
                filterUsageRows(m.rows, {
                  range,
                  todayYmd,
                  harness: harnessFilter,
                  model: modelFilter,
                }),
                pinnedDate,
              ),
              metric,
            )
          : stats;
        const allTimeStats = aggregateUsageRows(m.rows, metric);
        return {
          machine: m,
          label: machineDisplayLabel(m),
          periodTokens: dayStats.totalTokens,
          periodCostUsd: dayStats.costUsd,
          periodTurns: dayStats.turns,
          allTokens: allTimeStats.totalTokens,
          allCostUsd: allTimeStats.costUsd,
        };
      })
      .sort((a, b) =>
        metric === 'cost'
          ? b.periodCostUsd - a.periodCostUsd || b.allTokens - a.allTokens
          : b.periodTokens - a.periodTokens || b.allTokens - a.allTokens,
      );
  }, [data?.feed.machines, range, todayYmd, harnessFilter, modelFilter, pinnedDate, metric]);

  const allMachinesTotalTokens = useMemo(
    () =>
      (data?.feed.rows ?? []).reduce(
        (acc, r) => acc + r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens,
        0,
      ),
    [data?.feed.rows],
  );

  // Rows scoped to machine + harness + model (all dates — for delta & annual matrix)
  const scopedAllTimeRows = useMemo(
    () =>
      filterUsageRows(machineRows, {
        range: 'all',
        todayYmd,
        harness: harnessFilter,
        model: modelFilter,
      }),
    [machineRows, todayYmd, harnessFilter, modelFilter],
  );

  // Period-filtered rows (all days of the selected window — keeps daily chart intact)
  const periodRows = useMemo(
    () =>
      filterUsageRows(machineRows, {
        range,
        todayYmd,
        harness: harnessFilter,
        model: modelFilter,
      }),
    [machineRows, range, todayYmd, harnessFilter, modelFilter],
  );

  // Display rows: narrowed to `pinnedDate` when a single day is selected on the chart
  const displayRows = useMemo(
    () => (pinnedDate ? filterRowsByDate(periodRows, pinnedDate) : periodRows),
    [periodRows, pinnedDate],
  );

  const displayStats = useMemo(() => aggregateUsageRows(displayRows, metric), [displayRows, metric]);

  // Period-over-period delta (disabled when single day pinned or 'all')
  const periodDelta = useMemo(() => {
    if (pinnedDate || range === 'all') {
      return { current: 0, previous: 0, pct: null, text: null, trend: '' as const, versusLabel: '' };
    }
    return computePeriodDelta(scopedAllTimeRows, range, todayYmd, metric);
  }, [scopedAllTimeRows, range, todayYmd, metric, pinnedDate]);

  // Split options for the stacked daily bar chart
  const canSplitByMachine = !activeMachine && (data?.feed.machines?.length ?? 0) > 1;
  const effectiveSplitBy: DailySplitBy = splitBy === 'machine' && !canSplitByMachine ? 'model' : splitBy;

  const splitOptions = useMemo(() => {
    const opts: Array<{ value: DailySplitBy; label: string }> = [
      { value: 'model', label: '模型' },
      { value: 'harness', label: '工具' },
    ];
    if (canSplitByMachine) {
      opts.push({ value: 'machine', label: '机器' });
    }
    return opts;
  }, [canSplitByMachine]);

  // Keep stacked chart's base rows unfiltered along its own split dimension so the legend
  // stays intact while clicking a legend item dims the other segments
  const chartRange: UsageRange = range === 'today' ? '7d' : range;
  const stackedChartBaseRows = useMemo(() => {
    if (effectiveSplitBy === 'model') {
      return filterUsageRows(machineRows, {
        range: chartRange,
        todayYmd,
        harness: harnessFilter,
      });
    }
    if (effectiveSplitBy === 'harness') {
      return filterUsageRows(machineRows, {
        range: chartRange,
        todayYmd,
        model: modelFilter,
      });
    }
    /* v8 ignore next -- canSplitByMachine guarantees data is defined */
    return filterUsageRows(data?.feed.rows ?? [], {
      range: chartRange,
      todayYmd,
      harness: harnessFilter,
      model: modelFilter,
    });
  }, [effectiveSplitBy, machineRows, data?.feed.rows, chartRange, todayYmd, harnessFilter, modelFilter]);

  const stackedDailyChart = useMemo(
    () =>
      buildStackedDailySeries({
        rows: stackedChartBaseRows,
        machines: data?.feed.machines ?? [],
        splitBy: effectiveSplitBy,
        metric,
        range,
        todayYmd,
        pinnedDate,
        harnessFilter,
        modelFilter,
      }),
    [
      stackedChartBaseRows,
      data?.feed.machines,
      effectiveSplitBy,
      metric,
      range,
      todayYmd,
      pinnedDate,
      harnessFilter,
      modelFilter,
    ],
  );

  const activeSeriesKey = useMemo(() => {
    if (effectiveSplitBy === 'model') return modelFilter;
    if (effectiveSplitBy === 'harness') return harnessFilter;
    return machineFilter;
  }, [effectiveSplitBy, modelFilter, harnessFilter, machineFilter]);

  // Rows for model & harness breakdown tabs (unfiltered by their own axis so siblings stay clickable)
  const modelBreakdownStats = useMemo(() => {
    const base = filterUsageRows(machineRows, {
      range,
      todayYmd,
      harness: harnessFilter,
    });
    return aggregateUsageRows(pinnedDate ? filterRowsByDate(base, pinnedDate) : base, metric);
  }, [machineRows, range, todayYmd, harnessFilter, pinnedDate, metric]);

  const harnessBreakdownStats = useMemo(() => {
    const base = filterUsageRows(machineRows, {
      range,
      todayYmd,
      model: modelFilter,
    });
    return aggregateUsageRows(pinnedDate ? filterRowsByDate(base, pinnedDate) : base, metric);
  }, [machineRows, range, todayYmd, modelFilter, pinnedDate, metric]);

  // Map per-harness local median TPS (sample-weighted across local speed models)
  const harnessSpeedMap = useMemo(() => {
    const acc = new Map<string, { weightedTps: number; samples: number }>();
    for (const m of data?.speed.models ?? []) {
      if (modelFilter && m.model !== modelFilter) continue;
      for (const h of m.harnesses) {
        if (h.samples <= 0 || h.p50Tps <= 0) continue;
        const cur = acc.get(h.harness) ?? { weightedTps: 0, samples: 0 };
        cur.weightedTps += h.p50Tps * h.samples;
        cur.samples += h.samples;
        acc.set(h.harness, cur);
      }
    }
    const out = new Map<string, HarnessSpeedSummary>();
    for (const [k, v] of acc) {
      if (v.samples > 0) {
        out.set(k, { p50Tps: v.weightedTps / v.samples, samples: v.samples });
      }
    }
    return out;
  }, [data?.speed.models, modelFilter]);

  const leaderboard = useMemo(
    () =>
      buildModelLeaderboard(modelBreakdownStats.byModel, data?.speed.models ?? [], sortBy, {
        harnessFilter,
        includeSpeedOnly: !activeMachine && !pinnedDate,
      }),
    [modelBreakdownStats.byModel, data?.speed.models, sortBy, harnessFilter, activeMachine, pinnedDate],
  );

  const tpsSeries = useMemo(
    () =>
      buildDailyTpsSeries(data?.speed.dailyTps ?? [], data?.speed.recentSamples, range, todayYmd, {
        model: modelFilter,
        harness: harnessFilter,
      }),
    [data?.speed.dailyTps, data?.speed.recentSamples, range, todayYmd, modelFilter, harnessFilter],
  );

  const speedHeadline = useMemo(() => {
    const base = computeFilteredSpeedHeadline(data?.speed, leaderboard, {
      model: modelFilter,
      harness: harnessFilter,
    });
    return resolveSpeedHeadlineForScope(base, tpsSeries, {
      range,
      todayYmd,
      pinnedDate,
    });
  }, [data?.speed, leaderboard, modelFilter, harnessFilter, tpsSeries, range, todayYmd, pinnedDate]);

  // Active models in the current scope for the Pricing Table sheet
  const activeModelSet = useMemo(() => {
    const set = new Set<string>();
    for (const b of displayStats.byModel) set.add(b.name);
    for (const m of data?.speed.models ?? []) set.add(m.model);
    return set;
  }, [displayStats.byModel, data?.speed.models]);

  // Filtered recent speed samples for the bottom Live Pace section
  const filteredRecentSamples = useMemo(() => {
    const list = data?.speed.recentSamples ?? [];
    return list.filter((s) => {
      if (modelFilter && s.model !== modelFilter) return false;
      if (harnessFilter && s.harness.toLowerCase() !== harnessFilter.toLowerCase()) return false;
      if (pinnedDate && s.date !== pinnedDate) return false;
      return true;
    });
  }, [data?.speed.recentSamples, modelFilter, harnessFilter, pinnedDate]);

  // Live fleet counters (prefer freshest herdrStatus prop when available)
  const liveFleet = useMemo<LiveFleetStatus>(() => {
    const liveAgents = herdrStatus?.agents ?? [];
    return {
      activeAgents: herdrStatus ? liveAgents.length : (data?.live.activeAgents ?? 0),
      workingAgents: herdrStatus
        ? liveAgents.filter((a) => a.agentStatus === 'working').length
        : (data?.live.workingAgents ?? 0),
      blockedAgents: herdrStatus
        ? liveAgents.filter((a) => a.agentStatus === 'blocked').length
        : (data?.live.blockedAgents ?? 0),
      runningSessions: data?.live.runningSessions ?? 0,
    };
  }, [herdrStatus, data?.live]);

  return {
    todayYmd,
    activeMachine,
    machineTotals,
    allMachinesTotalTokens,
    scopedAllTimeRows,
    displayStats,
    periodDelta,
    splitOptions,
    stackedDailyChart,
    activeSeriesKey,
    harnessBreakdownStats,
    harnessSpeedMap,
    leaderboard,
    speedHeadline,
    tpsSeries,
    activeModelSet,
    filteredRecentSamples,
    liveFleet,
  };
}
