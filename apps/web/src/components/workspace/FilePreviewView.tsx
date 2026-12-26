import { ArrowLeft, Check, Copy, ExternalLink, Loader2, MessageSquare, WrapText } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { detectCodeLanguage, highlightCodeLines, TOKEN_COLOR_VAR } from '../../lib/code-highlight';
import { MarkdownView } from '../MarkdownView';
import { formatBytes, INITIAL_LINE_LIMIT, PROSE_DOC_RE, type PreviewFile } from './diff-utils';

const LazyPdfPreviewView = lazy(() =>
  import('./PdfPreviewView').then((m) => ({ default: m.PdfPreviewView })),
);

export interface FilePreviewViewProps {
  file: PreviewFile;
  cwd: string;
  codeFontSize: number;
  codeWrap: boolean;
  docWrap: boolean;
  renderMd: boolean;
  onClose: () => void;
  onToggleRenderMd: () => void;
  onToggleCodeWrap: () => void;
  onToggleDocWrap: () => void;
  onUpdateFontSize: (delta: number) => void;
  onAskAgent?: (promptDraft: string) => void;
  onOpenFileRef?: (filePath: string) => void;
}

export function FilePreviewView({
  file,
  cwd,
  codeFontSize,
  codeWrap,
  docWrap,
  renderMd,
  onClose,
  onToggleRenderMd,
  onToggleCodeWrap,
  onToggleDocWrap,
  onUpdateFontSize,
  onAskAgent,
  onOpenFileRef,
}: FilePreviewViewProps) {
  const [copiedFile, setCopiedFile] = useState(false);
  const [selectedLine, setSelectedLine] = useState<number | null>(file.focusLine ?? null);
  const [visibleLinesLimit, setVisibleLinesLimit] = useState<number>(() =>
    file.focusLine && file.focusLine > INITIAL_LINE_LIMIT ? file.focusLine + 80 : INITIAL_LINE_LIMIT,
  );
  const [forceRawForFocus, setForceRawForFocus] = useState<boolean>(() => Boolean(file.focusLine));
  const readerBodyRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const isMd = /\.(md|markdown)$/i.test(file.rel);
  const effectiveRenderMd = isMd && renderMd && !forceRawForFocus;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset selection, raw toggle, and copy state when file identity, content, or focus target changes
  useEffect(() => {
    const targetLine = file.focusLine ?? null;
    setSelectedLine(targetLine);
    setVisibleLinesLimit(
      targetLine && targetLine > INITIAL_LINE_LIMIT ? targetLine + 80 : INITIAL_LINE_LIMIT,
    );
    setForceRawForFocus(Boolean(targetLine));
    setCopiedFile(false);
  }, [file.rel, file.content, file.focusLine, file.focusEndLine, file.focusSeq]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-scroll to focusLine when file identity, content, or focusSeq changes
  useEffect(() => {
    if (!file.focusLine || effectiveRenderMd) return;
    const targetLine = file.focusLine;
    const rafId = window.requestAnimationFrame(() => {
      const container = readerBodyRef.current;
      /* v8 ignore next */
      if (!container) return;
      const row = container.querySelector<HTMLElement>(`[data-line-no="${targetLine}"]`);
      row?.scrollIntoView?.({ block: 'center', behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [file.rel, file.content, file.focusLine, file.focusSeq, effectiveRenderMd]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const rawCodeLines = useMemo(() => {
    if (file.content === undefined) return [];
    return file.content.split('\n');
  }, [file.content]);

  const highlightedLines = useMemo(() => {
    if (file.content === undefined) return [];
    if (effectiveRenderMd) return [];
    const lang = detectCodeLanguage(file.rel);
    return highlightCodeLines(file.content, lang);
  }, [file.content, file.rel, effectiveRenderMd]);

  const isProseDoc = PROSE_DOC_RE.test(file.rel);
  const activeWrap = isProseDoc ? docWrap : codeWrap;
  const toggleActiveWrap = () => {
    if (isProseDoc) {
      onToggleDocWrap();
    } else {
      onToggleCodeWrap();
    }
  };
  const isImg = file.mimeType.startsWith('image/');
  const isPdf = file.mimeType.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(file.rel);
  const fileName = file.rel.split('/').pop() || file.rel;
  const totalLines = rawCodeLines.length;
  const shownLines = highlightedLines.slice(0, visibleLinesLimit);
  const remainingLines = Math.max(0, totalLines - visibleLinesLimit);

  const handleAskWithLine = () => {
    /* v8 ignore next */
    if (!onAskAgent) return;
    if (selectedLine !== null && rawCodeLines[selectedLine - 1] !== undefined) {
      const snippet = rawCodeLines[selectedLine - 1]!.trim();
      onAskAgent(`请查看文件 \`${file.rel}\` 第 ${selectedLine} 行 (${cwd})：\n\`${snippet}\`\n`);
    } else {
      onAskAgent(`请查看文件 \`${file.rel}\` (${cwd})：`);
    }
  };

  const handleCopyFile = () => {
    navigator.clipboard
      ?.writeText(file.content || '')
      .then(() => {
        setCopiedFile(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedFile(false);
          copyTimerRef.current = null;
        }, 1500);
      })
      .catch(() => {});
  };

  return (
    <div className="flex h-full w-full min-w-0 max-w-full flex-col overflow-x-hidden bg-transparent">
      {/* Clean 2-Row Mobile-Friendly Reader Bar (never overflows narrow screens) */}
      <div className="pd-bar shrink-0 border-b">
        <div className="flex items-center justify-between gap-2 px-2.5 pt-2 pb-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--primary)] active:bg-[var(--accent-soft)]"
              aria-label="返回文件列表"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-[var(--primary)]">
              {fileName}
            </div>
          </div>

          {onAskAgent && (
            <button
              type="button"
              onClick={handleAskWithLine}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 text-[11px] font-medium text-[var(--accent)] active:opacity-80"
            >
              <MessageSquare className="h-3 w-3" />
              <span>{selectedLine !== null ? `问 L${selectedLine}` : '问 Agent'}</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-3 pb-2 text-[11px] text-[var(--secondary)]">
          <span className="truncate font-mono text-[10.5px]">
            {!isImg && !isPdf && !file.isBinary ? `${totalLines} 行 · ` : ''}
            {formatBytes(file.sizeBytes)}
          </span>

          <div className="flex shrink-0 items-center gap-1">
            {isMd && (
              <button
                type="button"
                onClick={() => {
                  if (forceRawForFocus) {
                    setForceRawForFocus(false);
                    if (!renderMd) onToggleRenderMd();
                  } else {
                    onToggleRenderMd();
                  }
                }}
                className="h-6 rounded-full bg-[var(--code-bg)] px-2.5 text-[11px] font-medium text-[var(--content)]"
              >
                {effectiveRenderMd ? '源码' : '排版'}
              </button>
            )}
            {!isImg && !isPdf && !file.isBinary && !effectiveRenderMd && (
              <>
                <button
                  type="button"
                  onClick={toggleActiveWrap}
                  className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition"
                  style={
                    activeWrap
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { backgroundColor: 'var(--code-bg)', color: 'var(--secondary)' }
                  }
                  aria-label="切换自动换行"
                >
                  <WrapText className="h-3 w-3" />
                  <span>{activeWrap ? '换行' : '横滑'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateFontSize(-1)}
                  className="flex h-6 w-6 items-center justify-center rounded-full font-mono text-[11px] text-[var(--secondary)] active:bg-[var(--code-bg)]"
                  aria-label="缩小字号"
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateFontSize(1)}
                  className="flex h-6 w-6 items-center justify-center rounded-full font-mono text-[11px] text-[var(--secondary)] active:bg-[var(--code-bg)]"
                  aria-label="放大字号"
                >
                  A+
                </button>
              </>
            )}
            {isPdf && (
              <a
                href={file.rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--code-bg)] px-2 text-[11px] font-medium text-[var(--content)] active:opacity-80"
                aria-label="在新窗口打开或下载 PDF"
              >
                <ExternalLink className="h-3 w-3" />
                <span>新窗口</span>
              </a>
            )}
            {!isPdf && file.content !== undefined && (
              <button
                type="button"
                onClick={handleCopyFile}
                className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--code-bg)] px-2 text-[11px] text-[var(--content)] active:opacity-80"
                title="复制全文"
                aria-label="复制全文"
              >
                {copiedFile ? <Check className="h-3 w-3 text-[var(--ok)]" /> : <Copy className="h-3 w-3" />}
                <span>{copiedFile ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Full-Viewport Reader Body (strictly bounded within viewport width) */}
      <div
        ref={readerBodyRef}
        className={`scrollbar-thin min-h-0 w-full min-w-0 max-w-full flex-1 ${
          isPdf
            ? 'flex flex-col overflow-hidden'
            : !isImg && !file.isBinary && !effectiveRenderMd && !activeWrap
              ? 'overflow-y-auto overflow-x-auto'
              : 'overflow-y-auto overflow-x-hidden'
        }`}
        style={{
          backgroundColor:
            !isImg && !isPdf && !file.isBinary && !effectiveRenderMd ? 'var(--code-view-bg)' : 'transparent',
          WebkitOverflowScrolling: 'touch',
        }}
      >
        {isImg ? (
          <div className="flex min-h-full items-center justify-center p-4">
            <img
              src={file.rawUrl}
              alt={file.rel}
              className="max-h-full max-w-full rounded-xl border border-[var(--border)] object-contain"
            />
          </div>
        ) : isPdf ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center gap-2 p-6 text-xs text-[var(--secondary)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                加载 PDF 查看器…
              </div>
            }
          >
            <LazyPdfPreviewView rawUrl={file.rawUrl} fileName={fileName} sizeBytes={file.sizeBytes} />
          </Suspense>
        ) : file.isBinary ? (
          <div className="flex h-full items-center justify-center p-6 text-xs text-[var(--secondary)]">
            二进制文件（{formatBytes(file.sizeBytes)}）暂不支持文本预览
          </div>
        ) : effectiveRenderMd ? (
          <div className="mx-auto w-full max-w-2xl overflow-x-hidden px-4 py-4 pb-12">
            <MarkdownView text={file.content ?? ''} onOpenFileRef={onOpenFileRef} />
          </div>
        ) : (
          <div
            className="py-2 pb-12 font-mono"
            style={{
              fontSize: `${codeFontSize}px`,
              lineHeight: 1.62,
            }}
          >
            <div className={activeWrap ? 'w-full max-w-full' : 'inline-block min-w-full'}>
              {shownLines.map((tokens, idx) => {
                const lineNo = idx + 1;
                const isSelected = selectedLine === lineNo;
                const isInFocusRange =
                  !isSelected &&
                  file.focusLine !== undefined &&
                  file.focusEndLine !== undefined &&
                  selectedLine === file.focusLine &&
                  lineNo > file.focusLine &&
                  lineNo <= file.focusEndLine;
                return (
                  <div
                    key={lineNo}
                    data-line-no={lineNo}
                    onClick={() => setSelectedLine((cur) => (cur === lineNo ? null : lineNo))}
                    className="flex cursor-pointer items-start pr-4 transition-colors"
                    style={
                      isSelected
                        ? {
                            backgroundColor: 'var(--accent-soft)',
                            boxShadow: 'inset 3px 0 0 var(--accent)',
                          }
                        : isInFocusRange
                          ? {
                              backgroundColor: 'var(--accent-soft)',
                              opacity: 0.92,
                            }
                          : undefined
                    }
                  >
                    <span
                      className={`w-9 shrink-0 select-none pr-2 pl-1 text-right tabular-nums sm:w-11 sm:pr-3 sm:pl-2 ${
                        activeWrap ? '' : 'sticky left-0 z-10'
                      }`}
                      style={{
                        backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--code-view-bg)',
                        color: isSelected ? 'var(--accent)' : 'var(--code-gutter)',
                        fontSize: `${Math.max(10, codeFontSize - 2)}px`,
                        lineHeight: 'inherit',
                      }}
                    >
                      {lineNo}
                    </span>
                    <span
                      className={`min-w-0 flex-1 pl-1 text-[var(--primary)] ${
                        activeWrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'
                      }`}
                    >
                      {tokens.length === 0
                        ? '\u00a0'
                        : tokens.map((tok, ti) => {
                            const color = TOKEN_COLOR_VAR[tok.kind];
                            if (!color) return <span key={ti}>{tok.text}</span>;
                            return (
                              <span
                                key={ti}
                                style={{
                                  color,
                                  fontStyle: tok.kind === 'cm' ? 'italic' : undefined,
                                }}
                              >
                                {tok.text}
                              </span>
                            );
                          })}
                    </span>
                  </div>
                );
              })}
            </div>

            {remainingLines > 0 && (
              <div className="mt-4 flex items-center justify-center gap-2 px-4">
                <button
                  type="button"
                  onClick={() => setVisibleLinesLimit((n) => n + 400)}
                  className="rounded-full border border-[var(--border)] bg-[var(--entry)] px-4 py-1.5 text-xs text-[var(--primary)]"
                >
                  加载更多（剩余 {remainingLines} 行）
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleLinesLimit(totalLines)}
                  className="rounded-full bg-[var(--accent-soft)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent)]"
                >
                  全部显示
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
