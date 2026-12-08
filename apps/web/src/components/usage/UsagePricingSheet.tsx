import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { ModelPriceRate } from '@pocket-deck/shared';

interface UsagePricingSheetProps {
  pricing: ModelPriceRate[];
  activeModels: Set<string>;
  onClose: () => void;
}

function fmtRatePer1M(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '—';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  if (usd < 10) return `$${usd.toFixed(2).replace(/0$/, '')}`;
  return `$${usd.toFixed(2).replace(/\.00$/, '')}`;
}

export function UsagePricingSheet({
  pricing,
  activeModels,
  onClose,
}: UsagePricingSheetProps) {
  const [onlyActive, setOnlyActive] = useState(true);

  const visibleRows = useMemo(() => {
    if (!onlyActive || activeModels.size === 0) return pricing;
    const filtered = pricing.filter((p) => activeModels.has(p.model));
    return filtered.length > 0 ? filtered : pricing;
  }, [pricing, activeModels, onlyActive]);

  const showCacheWrite = useMemo(
    () => visibleRows.some((r) => r.cacheWritePer1M > 0),
    [visibleRows],
  );

  const canToggleScope = activeModels.size > 0 && pricing.length > activeModels.size;

  return (
    <div className="pd-usage-pricing" role="region" aria-label="模型参考价目表">
      <div className="pd-usage-pricing-head">
        <div>
          <h3 className="pd-usage-pricing-title">参考价目表</h3>
          <p className="pd-usage-pricing-sub">
            单位 USD / 1M tokens，用于将各模型用量折算为统一等值金额。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canToggleScope && (
            <div className="pd-usage-tabs pd-usage-tabs-sm">
              <button
                type="button"
                aria-pressed={onlyActive}
                onClick={() => setOnlyActive(true)}
                className={`pd-usage-tab ${onlyActive ? 'is-active' : ''}`}
              >
                当前周期
              </button>
              <button
                type="button"
                aria-pressed={!onlyActive}
                onClick={() => setOnlyActive(false)}
                className={`pd-usage-tab ${!onlyActive ? 'is-active' : ''}`}
              >
                全部 ({pricing.length})
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            className="pd-usage-toggle"
            aria-label="关闭价目表"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {visibleRows.length === 0 ? (
        <p className="pd-usage-empty">当前范围暂无匹配的模型费率记录。</p>
      ) : (
        <div className="pd-usage-pricing-wrap">
          <table className="pd-usage-pricing-table">
            <thead>
              <tr>
                <th>模型</th>
                <th className="is-num">输入</th>
                <th className="is-num">缓存读</th>
                {showCacheWrite && <th className="is-num">缓存写</th>}
                <th className="is-num">输出</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.model}>
                  <td className="pd-usage-pricing-model">
                    <span>{row.model}</span>
                    {row.estimated && (
                      <span className="pd-usage-pricing-est" title="按同系列费率估算">
                        估算
                      </span>
                    )}
                  </td>
                  <td className="is-num">{fmtRatePer1M(row.inputPer1M)}</td>
                  <td className="is-num">{fmtRatePer1M(row.cacheReadPer1M)}</td>
                  {showCacheWrite && (
                    <td className="is-num">{fmtRatePer1M(row.cacheWritePer1M)}</td>
                  )}
                  <td className="is-num">{fmtRatePer1M(row.outputPer1M)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
