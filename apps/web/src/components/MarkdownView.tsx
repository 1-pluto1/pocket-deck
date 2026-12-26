import { Check, Columns2, Copy, Maximize2, X } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import 'katex/dist/katex.min.css';
import '../styles/math.css';
import { useAndroidBack } from '../lib/android-bridge';
import { renderMarkdownToHtml } from '../lib/markdown';

interface MarkdownViewProps {
  text: string;
  className?: string;
  onOpenFileRef?: (filePath: string) => void;
}

interface ExpandedTableState {
  html: string;
  cols: number;
  rows: number;
  markdownCopy: string;
}

type TableDensity = 'compact' | 'normal' | 'large';

const DENSITY_CYCLE: TableDensity[] = ['normal', 'compact', 'large'];
const DENSITY_LABEL: Record<TableDensity, string> = {
  compact: '紧凑',
  normal: '标准',
  large: '大字',
};

function extractTableAsMarkdown(tableEl: HTMLTableElement): string {
  const readRow = (tr: Element) =>
    Array.from(tr.children).map((cell) =>
      /* v8 ignore next */
      (cell.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'),
    );

  const headRowEl = tableEl.querySelector('thead tr');
  const bodyRowEls = Array.from(tableEl.querySelectorAll('tbody tr'));
  const headers = headRowEl ? readRow(headRowEl) : [];
  if (headers.length === 0 && bodyRowEls.length === 0) return '';

  const lines: string[] = [];
  if (headers.length > 0) {
    lines.push(`| ${headers.join(' | ')} |`);
    lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
  }
  for (const tr of bodyRowEls) {
    lines.push(`| ${readRow(tr).join(' | ')} |`);
  }
  return lines.join('\n');
}

export const MarkdownView = memo(function MarkdownView({
  text,
  className = '',
  onOpenFileRef,
}: MarkdownViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [expandedTable, setExpandedTable] = useState<ExpandedTableState | null>(null);
  const [density, setDensity] = useState<TableDensity>('normal');
  const [stickyFirstCol, setStickyFirstCol] = useState(false);
  const [copiedTable, setCopiedTable] = useState(false);

  useAndroidBack(Boolean(expandedTable), () => setExpandedTable(null));

  useEffect(() => {
    if (!expandedTable) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExpandedTable(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expandedTable]);

  // Auto-close fullscreen table portal if host container becomes hidden (e.g. parent tab switched to display: none)
  useEffect(() => {
    if (!expandedTable) return;
    const el = containerRef.current;
    /* v8 ignore next */
    if (!el) return;

    const hadLayoutRect = el.getClientRects().length > 0;
    const isElementHidden = (target: HTMLElement): boolean => {
      if (!target.isConnected) return true;
      if (hadLayoutRect && target.getClientRects().length === 0) return true;
      let cur: HTMLElement | null = target;
      while (cur) {
        if (cur.hidden) return true;
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          const style = window.getComputedStyle(cur);
          if (style.display === 'none' || style.visibility === 'hidden') return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const closeIfHidden = () => {
      if (isElementHidden(el)) {
        setExpandedTable(null);
      }
    };

    closeIfHidden();

    const mutationObservers: MutationObserver[] = [];
    if (typeof MutationObserver !== 'undefined') {
      let node: HTMLElement | null = el;
      while (node && node !== document.body) {
        const mo = new MutationObserver(closeIfHidden);
        mo.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
        mutationObservers.push(mo);
        node = node.parentElement;
      }
    }

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(closeIfHidden);
      resizeObserver.observe(el);
    }

    return () => {
      for (const mo of mutationObservers) mo.disconnect();
      resizeObserver?.disconnect();
    };
  }, [expandedTable]);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const expandTableBtn = target.closest<HTMLButtonElement>('button[data-pd-table-expand]');
      if (expandTableBtn) {
        const card = expandTableBtn.closest('.pd-table-card');
        const tableEl = card?.querySelector<HTMLTableElement>('table');
        if (!tableEl) return;
        const cols = tableEl.querySelectorAll('thead th').length;
        const rows = tableEl.querySelectorAll('tbody tr').length;
        setDensity('normal');
        setStickyFirstCol(false);
        setCopiedTable(false);
        setExpandedTable({
          html: tableEl.outerHTML,
          cols,
          rows,
          markdownCopy: extractTableAsMarkdown(tableEl),
        });
        return;
      }

      const copyBtn = target.closest<HTMLButtonElement>('button[data-pd-copy]');
      if (copyBtn) {
        const block = copyBtn.closest('.pd-code-block');
        const codeText = block?.querySelector('pre code')?.textContent ?? '';
        if (!codeText) return;
        navigator.clipboard
          ?.writeText(codeText)
          .then(() => {
            const prev = copyBtn.textContent;
            copyBtn.textContent = '已复制 ✓';
            setTimeout(() => {
              copyBtn.textContent = prev || '复制';
            }, 1400);
          })
          .catch(() => {});
        return;
      }

      const fileBtn = target.closest<HTMLButtonElement>('button[data-pd-file-path]');
      if (fileBtn) {
        const filePath = fileBtn.dataset.pdFilePath;
        if (!filePath) return;
        if (onOpenFileRef) {
          setExpandedTable(null);
          onOpenFileRef(filePath);
          return;
        }
        navigator.clipboard
          ?.writeText(filePath)
          .then(() => {
            fileBtn.dataset.copied = '1';
            setTimeout(() => {
              delete fileBtn.dataset.copied;
            }, 1200);
          })
          .catch(() => {});
      }
    },
    [onOpenFileRef],
  );

  const html = useMemo(() => renderMarkdownToHtml(text), [text]);

  const cycleDensity = () => {
    setDensity((cur) => {
      const idx = DENSITY_CYCLE.indexOf(cur);
      /* v8 ignore next */
      return DENSITY_CYCLE[(idx + 1) % DENSITY_CYCLE.length] ?? 'normal';
    });
  };

  return (
    <>
      <div
        ref={containerRef}
        onClick={handleClick}
        className={`pd-md min-w-0 max-w-full ${className}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {expandedTable &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="pt-safe pb-safe fixed inset-0 z-50 flex h-full w-full max-w-full flex-col overflow-hidden bg-[var(--theme)] text-[var(--primary)]"
            role="dialog"
            aria-modal="true"
            aria-label="表格全屏视图"
          >
            {/* Fullscreen Table Header */}
            <div className="pd-bar flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 sm:px-4">
              <div className="flex min-w-0 items-center gap-2">
                <Maximize2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="font-head truncate text-[15px] font-bold text-[var(--primary)]">
                  表格视图
                </span>
                <span className="shrink-0 font-mono text-[11px] text-[var(--secondary)]">
                  {expandedTable.cols} 列 × {expandedTable.rows} 行
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={cycleDensity}
                  className="inline-flex h-8 items-center rounded-full bg-[var(--code-bg)] px-2.5 text-[11.5px] font-medium text-[var(--content)] active:opacity-75"
                  title="切换表格字号与紧凑度"
                >
                  {DENSITY_LABEL[density]}
                </button>
                {expandedTable.cols >= 2 && (
                  <button
                    type="button"
                    onClick={() => setStickyFirstCol((v) => !v)}
                    className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition active:opacity-75"
                    style={
                      stickyFirstCol
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { backgroundColor: 'var(--code-bg)', color: 'var(--content)' }
                    }
                    title="横向滑动时固定首列"
                  >
                    <Columns2 className="h-3.5 w-3.5" />
                    <span className="hidden xs:inline sm:inline">固首列</span>
                  </button>
                )}
                {expandedTable.markdownCopy && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard
                        ?.writeText(expandedTable.markdownCopy)
                        .then(() => {
                          setCopiedTable(true);
                          setTimeout(() => setCopiedTable(false), 1500);
                        })
                        .catch(() => {});
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--code-bg)] px-2.5 text-[11.5px] font-medium text-[var(--content)] active:opacity-75"
                    title="复制 Markdown 表格"
                  >
                    {copiedTable ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--ok)]" />
                        <span className="text-[var(--ok)]">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setExpandedTable(null)}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
                  aria-label="关闭表格全屏"
                  title="关闭 (Esc)"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* 2D Scrollable Table Viewport with Sticky Header & Optional Sticky First Column */}
            <div className="pd-table-fs-scroll scrollbar-thin min-h-0 w-full min-w-0 max-w-full flex-1 p-2.5 sm:p-4">
              <div
                onClick={handleClick}
                className="pd-md pd-table-fs-wrap"
                data-density={density}
                data-sticky-col={stickyFirstCol ? '1' : '0'}
                dangerouslySetInnerHTML={{ __html: expandedTable.html }}
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
});
