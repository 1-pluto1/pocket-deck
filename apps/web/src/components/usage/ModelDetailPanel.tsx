import {
  classifySpeedTier,
  fmtInt,
  fmtMs,
  fmtRatePct,
  fmtTok,
  fmtTps,
  fmtTpsNum,
  fmtUsd,
  speedTierLabel,
  type ModelLeaderboardRow,
} from '../../lib/usage-analytics';

export interface ModelDetailPanelProps {
  row: ModelLeaderboardRow;
  scaleMaxTps: number;
  isFiltered: boolean;
  harnessFilter: string | null;
  onToggleModelFilter: (model: string) => void;
  onToggleHarnessFilter: (harness: string) => void;
}

export function ModelDetailPanel({
  row,
  scaleMaxTps,
  isFiltered,
  harnessFilter,
  onToggleModelFilter,
  onToggleHarnessFilter,
}: ModelDetailPanelProps) {
  const safeScale = Math.max(scaleMaxTps, row.p90Tps ?? row.p50Tps ?? 1, 1);
  const p10Pct = row.p10Tps !== undefined ? Math.min(100, (row.p10Tps / safeScale) * 100) : 0;
  const p50Pct = row.p50Tps !== undefined ? Math.min(100, (row.p50Tps / safeScale) * 100) : 0;
  const p90Pct = row.p90Tps !== undefined ? Math.min(100, (row.p90Tps / safeScale) * 100) : p50Pct;
  const maxHarnessTps = Math.max(1, ...row.harnesses.map((h) => h.p50Tps));

  return (
    <div className="pd-usage-detail">
      {row.hasSpeed && row.p50Tps !== undefined && (
        <div className="pd-usage-range-strip">
          <div className="pd-usage-range-labels">
            <span className="inline-flex items-center gap-1.5">
              <span className={`pd-usage-tier-dot tier-${row.tier}`} aria-hidden="true" />
              <strong className="font-medium text-[var(--primary)]">
                {speedTierLabel(row.tier)}
              </strong>
              <span>步速区间 (tok/s)</span>
            </span>
            <span className="font-mono text-[11.5px] tabular-nums text-[var(--content)]">
              P10 {fmtTpsNum(row.p10Tps)} · <strong>P50 {fmtTpsNum(row.p50Tps)}</strong> · P90{' '}
              {fmtTpsNum(row.p90Tps)}
            </span>
          </div>
          <div className="pd-usage-range-track" aria-hidden="true">
            <div
              className={`pd-usage-range-span tier-${row.tier}`}
              style={{
                left: `${p10Pct.toFixed(2)}%`,
                width: `${Math.max(1.5, p90Pct - p10Pct).toFixed(2)}%`,
              }}
            />
            <div
              className={`pd-usage-range-p50 tier-${row.tier}`}
              style={{ left: `${p50Pct.toFixed(2)}%` }}
            />
          </div>
        </div>
      )}

      <div className="pd-usage-detail-grid">
        <div className="pd-usage-detail-cell">
          <span className="pd-usage-detail-k">Decode 速率</span>
          <span className="pd-usage-detail-v">
            {row.decodeP50Tps !== undefined ? fmtTps(row.decodeP50Tps) : '—'}
          </span>
        </div>
        <div className="pd-usage-detail-cell">
          <span className="pd-usage-detail-k">首字 TTFT</span>
          <span className="pd-usage-detail-v">
            {fmtMs(row.p50TtftMs ?? row.avgTtftMs)}
          </span>
        </div>
        <div className="pd-usage-detail-cell">
          <span className="pd-usage-detail-k">单步均耗</span>
          <span className="pd-usage-detail-v">{fmtMs(row.avgDurationMs)}</span>
        </div>
        <div className="pd-usage-detail-cell">
          <span className="pd-usage-detail-k">缓存命中</span>
          <span className="pd-usage-detail-v">{fmtRatePct(row.cacheHitRate)}</span>
        </div>
        <div className="pd-usage-detail-cell">
          <span className="pd-usage-detail-k">输出占比</span>
          <span className="pd-usage-detail-v">{fmtRatePct(row.outputShare)}</span>
        </div>
        <div className="pd-usage-detail-cell">
          <span className="pd-usage-detail-k">$/1M out</span>
          <span className="pd-usage-detail-v">
            {row.usdPer1MOut !== undefined ? fmtUsd(row.usdPer1MOut) : '—'}
          </span>
        </div>
      </div>

      {row.harnesses.length > 0 && (
        <div className="mt-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-[var(--secondary)]">
            <span>按工具拆解对比</span>
            <span>点击可交叉筛选</span>
          </div>
          <div className="pd-usage-harness-table">
            {row.harnesses.map((h) => {
              const hTier = classifySpeedTier(h.p50Tps);
              const barPct = Math.max(3, (h.p50Tps / maxHarnessTps) * 100);
              const selected = harnessFilter === h.harness;
              return (
                <button
                  key={h.harness}
                  type="button"
                  onClick={() => onToggleHarnessFilter(h.harness)}
                  className={`pd-usage-harness-row text-left transition ${
                    selected ? 'bg-[var(--accent-soft)]/60' : 'hover:bg-[var(--accent)]/5'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className={`pd-usage-tier-dot tier-${hTier}`} aria-hidden="true" />
                    <span className="truncate font-medium text-[var(--primary)]">{h.harness}</span>
                  </div>
                  <div className="pd-usage-harness-bar-col">
                    <div className="pd-usage-row-bar-wrap h-[6px]">
                      <div
                        className={`pd-usage-row-bar tier-${hTier}`}
                        style={{ width: `${barPct.toFixed(1)}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-x-2.5 text-right text-[11.5px] tabular-nums text-[var(--secondary)]">
                    <span className="font-semibold text-[var(--primary)]">
                      {fmtTps(h.p50Tps)}
                    </span>
                    <span>缓存 {fmtRatePct(h.cacheHitRate)}</span>
                    <span>n={fmtInt(h.samples)}</span>
                    <span>{fmtTok(h.outputTokens)} out</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pt-1 text-[11.5px] text-[var(--secondary)]">
        <span className="tabular-nums">
          输入 {fmtTok(row.inputTokens)} · 缓存读 {fmtTok(row.cacheReadTokens)} · 输出{' '}
          {fmtTok(row.outputTokens)}
          {row.samples > 0 ? ` · 样本 ${fmtInt(row.samples)}` : ''}
        </span>
        <button
          type="button"
          onClick={() => onToggleModelFilter(row.model)}
          className={`pd-usage-toggle ${isFiltered ? 'is-active' : ''}`}
        >
          {isFiltered ? '取消只看此模型' : '只看此模型'}
        </button>
      </div>
    </div>
  );
}
