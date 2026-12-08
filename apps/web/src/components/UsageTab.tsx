import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import type {
  HerdrStatus,
  UsageDashboardResponse,
} from '@pocket-deck/shared';
import type { PocketDeckApi } from '../lib/api';
import { useAndroidBack } from '../lib/android-bridge';
import type {
  DailySplitBy,
  LeaderboardSort,
  UsageMetric,
  UsageRange,
} from '../lib/usage-analytics';
import { UsageBreakdownSection } from './usage/UsageBreakdownSection';
import { UsageControlsBar } from './usage/UsageControlsBar';
import { UsageFeedSettingsDrawer } from './usage/UsageFeedSettingsDrawer';
import { UsageLivePaceSection } from './usage/UsageLivePaceSection';
import { UsageOverviewSection } from './usage/UsageOverviewSection';
import { UsageTokenComposition } from './usage/UsageTokenComposition';
import { useUsageViewModel } from './usage/useUsageViewModel';

interface UsageTabProps {
  api: PocketDeckApi;
  herdrStatus: HerdrStatus | null;
  visible: boolean;
  onOpenChat: () => void;
  onToast: (text: string, tone?: 'ok' | 'warn' | 'info') => void;
}

function readInitialCompactMode(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(max-width: 640px)').matches;
}

export function UsageTab({
  api,
  herdrStatus,
  visible,
  onOpenChat,
  onToast,
}: UsageTabProps) {
  const [data, setData] = useState<UsageDashboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Operational controls
  const [range, setRange] = useState<UsageRange>('7d');
  const [metric, setMetric] = useState<UsageMetric>('cost');
  const [splitBy, setSplitBy] = useState<DailySplitBy>('model');
  const [sortBy, setSortBy] = useState<LeaderboardSort>('tps');

  // Filters & single-day drilldown
  const [machineFilter, setMachineFilter] = useState<string | null>(null);
  const [harnessFilter, setHarnessFilter] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState<string | null>(null);
  const [pinnedDate, setPinnedDate] = useState<string | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [expandedModel, setExpandedModel] = useState<string | null>(null);

  // Drawers & menus (tracked here so Android Back closes them in priority order)
  const [machineMenuOpen, setMachineMenuOpen] = useState(false);
  const [pricingOpen, setPricingOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(readInitialCompactMode);

  const reqSeqRef = useRef(0);
  const lastFetchedAtRef = useRef(0);
  const hasDataRef = useRef(false);
  hasDataRef.current = data !== null;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = () => setIsCompactViewport(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const hasActiveFilter = Boolean(machineFilter || harnessFilter || modelFilter || pinnedDate);

  // Strictly gate Android/Browser Back by `visible`
  useAndroidBack(
    visible &&
      (machineMenuOpen ||
        pricingOpen ||
        settingsOpen ||
        expandedModel !== null ||
        hasActiveFilter),
    () => {
      if (machineMenuOpen) {
        setMachineMenuOpen(false);
      } else if (pricingOpen) {
        setPricingOpen(false);
      } else if (settingsOpen) {
        setSettingsOpen(false);
      } else if (expandedModel !== null) {
        setExpandedModel(null);
      } else if (pinnedDate !== null) {
        setPinnedDate(null);
      } else {
        setMachineFilter(null);
        setHarnessFilter(null);
        setModelFilter(null);
      }
    },
  );

  const loadUsage = useCallback(
    async (forceRefresh = false) => {
      const seq = ++reqSeqRef.current;
      if (forceRefresh || hasDataRef.current) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const res = await api.getUsage(forceRefresh);
        if (seq !== reqSeqRef.current) return;
        setData(res);
        setError(null);
        lastFetchedAtRef.current = Date.now();
        if (forceRefresh) {
          onToast('用量与速度已刷新', 'ok');
        }
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        const msg = err instanceof Error ? err.message : '加载用量数据失败';
        setError(msg);
        if (forceRefresh) {
          onToast(msg, 'warn');
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [api, onToast],
  );

  // Visibility-gated initial load & periodic polling (zero idle requests when hidden)
  useEffect(() => {
    if (!visible) return;
    const stale = Date.now() - lastFetchedAtRef.current > 45_000;
    if (!hasDataRef.current || stale) {
      void loadUsage(false);
    }
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadUsage(false);
    }, 60_000);
    return () => clearInterval(timer);
  }, [visible, api, loadUsage]);

  const handleFeedUrlSaved = useCallback(
    (savedUrl: string) => {
      setSettingsOpen(false);
      onToast(savedUrl ? '远程数据源已保存' : '已切换为本机扫描模式', 'ok');
      void loadUsage(true);
    },
    [loadUsage, onToast],
  );

  const {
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
  } = useUsageViewModel({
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
  });

  // Handlers
  const handleSelectRange = useCallback((nextRange: UsageRange) => {
    setRange(nextRange);
    setPinnedDate(null);
    setHoveredDate(null);
  }, []);

  const handleSelectDate = useCallback((date: string | null, toggle = true) => {
    if (!date) {
      setPinnedDate(null);
      return;
    }
    setPinnedDate((cur) => (toggle && cur === date ? null : date));
  }, []);

  const toggleSeriesFromLegend = useCallback((split: DailySplitBy, key: string) => {
    if (split === 'model') {
      setModelFilter((cur) => (cur === key ? null : key));
    } else if (split === 'harness') {
      setHarnessFilter((cur) => (cur === key ? null : key));
    } else if (split === 'machine') {
      setMachineFilter((cur) => (cur === key ? null : key));
    }
  }, []);

  const toggleModelFilter = useCallback((model: string) => {
    setModelFilter((cur) => (cur === model ? null : model));
  }, []);

  const toggleHarnessFilter = useCallback((harness: string) => {
    setHarnessFilter((cur) => (cur === harness ? null : harness));
  }, []);

  const toggleMachineFilter = useCallback((machineId: string | null) => {
    setMachineFilter((cur) => (cur === machineId ? null : machineId));
    setMachineMenuOpen(false);
  }, []);

  const toggleExpandModel = useCallback((model: string) => {
    setExpandedModel((cur) => (cur === model ? null : model));
  }, []);

  const clearAllFilters = useCallback(() => {
    setMachineFilter(null);
    setHarnessFilter(null);
    setModelFilter(null);
    setPinnedDate(null);
    setHoveredDate(null);
  }, []);

  const sourceBadge =
    data?.feed.source === 'remote' || data?.feed.source === 'merged'
      ? '远程多端'
      : data?.feed.source === 'local'
        ? '本机扫描'
        : loading
          ? '加载中'
          : '等待数据';

  const syncTimestamp = activeMachine?.updatedAt || data?.feed.updatedAt || data?.speed.scannedAt;
  const pricingList = data?.pricing ?? [];

  return (
    <div className="scrollbar-thin h-full w-full overflow-y-auto overflow-x-hidden">
      <div className="pd-usage-container mx-auto w-full max-w-4xl px-4 pt-3 pb-10 sm:px-6">
        {/* Top Page Title & Action Row */}
        <div className="pd-usage-header">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h1 className="font-head text-[24px] font-bold leading-tight text-[var(--primary)] sm:text-[28px]">
                用量与速度
              </h1>
              <span className="pd-usage-source-pill">{sourceBadge}</span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadUsage(true)}
              disabled={refreshing || loading}
              className="pd-usage-toggle"
              title="刷新用量与本机测速"
              aria-label="刷新用量数据"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              className={`pd-usage-toggle ${settingsOpen ? 'is-active' : ''}`}
              aria-expanded={settingsOpen}
              aria-label="数据源设置"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>数据源</span>
            </button>
          </div>
        </div>

        {/* Inline Hairline Feed URL Drawer */}
        {settingsOpen && (
          <UsageFeedSettingsDrawer
            api={api}
            visible={visible}
            onClose={() => setSettingsOpen(false)}
            onSaved={handleFeedUrlSaved}
          />
        )}

        {data?.feed.feedError && (
          <div className="pd-usage-notice" role="status">
            远程同步暂不可用，已展示本地数据：{data.feed.feedError}
          </div>
        )}

        {/* Controls Bar: Range · Machine · Metric · Sync */}
        <UsageControlsBar
          range={range}
          onSelectRange={handleSelectRange}
          metric={metric}
          onSelectMetric={setMetric}
          machineTotals={machineTotals}
          activeMachine={activeMachine}
          allMachinesTotalTokens={allMachinesTotalTokens}
          machineMenuOpen={machineMenuOpen}
          onSetMachineMenuOpen={setMachineMenuOpen}
          onSelectMachine={toggleMachineFilter}
          syncTimestamp={syncTimestamp}
        />

        {/* Loading / Initial Error State */}
        {loading && !data ? (
          <div className="pd-usage-loading flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            <span>正在汇总用量与速度…</span>
          </div>
        ) : error && !data ? (
          <div className="pd-usage-empty space-y-2">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => void loadUsage(true)}
              className="pd-usage-toggle is-active"
            >
              重试
            </button>
          </div>
        ) : (
          <>
            <UsageOverviewSection
              range={range}
              metric={metric}
              todayYmd={todayYmd}
              isCompactViewport={isCompactViewport}
              displayStats={displayStats}
              periodDelta={periodDelta}
              speedHeadline={speedHeadline}
              liveFleet={liveFleet}
              pricingList={pricingList}
              activeModelSet={activeModelSet}
              pricingOpen={pricingOpen}
              onTogglePricing={() => setPricingOpen((v) => !v)}
              onClosePricing={() => setPricingOpen(false)}
              hasActiveFilter={hasActiveFilter}
              pinnedDate={pinnedDate}
              hoveredDate={hoveredDate}
              activeMachine={activeMachine}
              harnessFilter={harnessFilter}
              modelFilter={modelFilter}
              onClearPinnedDate={() => setPinnedDate(null)}
              onToggleMachineFilter={toggleMachineFilter}
              onToggleHarnessFilter={toggleHarnessFilter}
              onToggleModelFilter={toggleModelFilter}
              onClearAllFilters={clearAllFilters}
              scopedAllTimeRows={scopedAllTimeRows}
              stackedDailyChart={stackedDailyChart}
              splitOptions={splitOptions}
              onChangeSplit={setSplitBy}
              activeSeriesKey={activeSeriesKey}
              onToggleSeries={toggleSeriesFromLegend}
              tpsSeries={tpsSeries}
              onHoverDate={setHoveredDate}
              onSelectDate={handleSelectDate}
              machineTotals={machineTotals}
              harnessBuckets={harnessBreakdownStats.byHarness}
              onOpenChat={onOpenChat}
            />

            <UsageTokenComposition stats={displayStats} />

            <UsageBreakdownSection
              metric={metric}
              sortBy={sortBy}
              onChangeSortBy={setSortBy}
              leaderboard={leaderboard}
              harnessBuckets={harnessBreakdownStats.byHarness}
              harnessSpeedMap={harnessSpeedMap}
              machineTotals={machineTotals}
              activeMachine={activeMachine}
              harnessFilter={harnessFilter}
              modelFilter={modelFilter}
              expandedModel={expandedModel}
              onToggleExpandModel={toggleExpandModel}
              onToggleModelFilter={toggleModelFilter}
              onToggleHarnessFilter={toggleHarnessFilter}
              onToggleMachineFilter={toggleMachineFilter}
            />

            <UsageLivePaceSection
              liveFleet={liveFleet}
              recent1hSamples={data?.speed.recent1hSamples}
              recent1hP50Tps={data?.speed.recent1hP50Tps}
              filteredRecentSamples={filteredRecentSamples}
              onOpenChat={onOpenChat}
            />

            {/* Methodology Footnote */}
            <p className="pd-usage-footnote">
              日边界按 Asia/Shanghai (UTC+8) 统计；折算金额按参考价目表统一估算。有效步速（Effective Step TPS）只读采自本机 CLI 日志，剔除耗时 &lt; 2s、&gt; 600s 或输出 &lt; 150 tokens 的短步噪声后统计 P10 / P50 / P90；PocketDeck 托管流式会话另行记录首字延迟（TTFT）与解码速率（Decode TPS）。速度分层：≥ 150 tok/s 极速、60–149 tok/s 流畅、&lt; 60 tok/s 偏慢。
            </p>
          </>
        )}
      </div>
    </div>
  );
}
