import { fmtInt, fmtPct, fmtTok, type LedgerSummary } from '../../lib/usage-analytics';

export interface UsageTokenCompositionProps {
  stats: LedgerSummary;
}

export function UsageTokenComposition({ stats }: UsageTokenCompositionProps) {
  const compTotal = stats.totalTokens;
  const compSegments = [
    { cls: 'seg-in', label: '输入', value: stats.inputTokens },
    { cls: 'seg-cr', label: '缓存读', value: stats.cacheReadTokens },
    { cls: 'seg-cw', label: '缓存写', value: stats.cacheWriteTokens },
    { cls: 'seg-out', label: '输出', value: stats.outputTokens },
  ];

  return (
    <section className="pd-usage-section pd-usage-comp-section">
      <div className="pd-usage-section-head mb-2.5">
        <h2>Token 构成</h2>
        <span className="pd-usage-section-meta">
          {fmtTok(compTotal)} total · {fmtTok(stats.uncachedTokens)} uncached
        </span>
      </div>
      <div className="pd-usage-comp-bar" role="img" aria-label="Token 类型构成">
        {compSegments.map((seg) =>
          compTotal > 0 && seg.value > 0 ? (
            <div
              key={seg.cls}
              className={`pd-usage-comp-seg ${seg.cls}`}
              style={{ width: `${((seg.value / compTotal) * 100).toFixed(4)}%` }}
              title={`${seg.label}: ${fmtInt(seg.value)} (${fmtPct(seg.value, compTotal)})`}
            />
          ) : null,
        )}
      </div>
      <div className="pd-usage-comp-legend">
        {compSegments.map((seg) => (
          <div key={seg.cls} className="pd-usage-comp-item">
            <span className={`pd-usage-dot ${seg.cls}`} aria-hidden="true" />
            <span>{seg.label}</span>
            <strong title={`${fmtInt(seg.value)} tokens`}>{fmtTok(seg.value)}</strong>
            <span>({fmtPct(seg.value, compTotal)})</span>
          </div>
        ))}
      </div>
    </section>
  );
}
