import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  X,
} from 'lucide-react';
import { useAndroidBack } from '../lib/android-bridge';
import type { AssistantStep, TimelineItem, ToolCallBlock, TurnTimelineItem } from '../lib/chat-reducer';
import {
  buildTurnBlocks,
  describeToolCall,
  formatUsageCompact,
  formatUsageTooltip,
  sanitizeDisplayText,
  summarizeActivityBlock,
  type DescribedToolCall,
  type TurnActivityItem,
} from '../lib/timeline-groups';
import { MarkdownView } from './MarkdownView';

export type ThinkingDisplayMode = 'auto' | 'expanded' | 'collapsed';

interface TimelineViewProps {
  items: TimelineItem[];
  emptyTitle?: string;
  emptySubtitle?: string;
  thinkingMode?: ThinkingDisplayMode;
  isActiveStream?: boolean;
  onOpenFileRef?: (filePath: string) => void;
  resolveImageUrl?: (filePath: string) => string | undefined;
  hasMoreHistory?: boolean;
  loadingMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
}

const MAX_INLINE_LINES = 24;
const MAX_INLINE_CHARS = 1800;

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy (e.g. non-HTTPS Tailscale/LAN origins)
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

function clampInlineBlock(
  text: string,
  expanded: boolean,
): { display: string; truncated: boolean; totalLines: number } {
  const lines = text.split('\n');
  const totalLines = lines.length;
  if (expanded) {
    return { display: text, truncated: false, totalLines };
  }
  if (totalLines <= MAX_INLINE_LINES && text.length <= MAX_INLINE_CHARS) {
    return { display: text, truncated: false, totalLines };
  }
  const byLines = lines.slice(0, MAX_INLINE_LINES).join('\n');
  const display = byLines.length > MAX_INLINE_CHARS ? `${byLines.slice(0, MAX_INLINE_CHARS)}…` : byLines;
  return { display, truncated: true, totalLines };
}

function firstLinePreview(text: string, maxLen = 54): string {
  const clean = sanitizeDisplayText(text).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function DiffStatsInline({ stats }: { stats?: { added: number; removed: number } }) {
  if (!stats || (stats.added === 0 && stats.removed === 0)) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px]">
      {stats.added > 0 && <span className="text-[var(--ok)]">+{stats.added}</span>}
      {stats.removed > 0 && <span className="text-[var(--danger)]">-{stats.removed}</span>}
    </span>
  );
}

function ToolDetailDrawer({ tool, detail }: { tool: ToolCallBlock; detail: DescribedToolCall }) {
  const [showFullOutput, setShowFullOutput] = useState(false);
  const cleanedOutput = tool.output !== undefined ? sanitizeDisplayText(tool.output).trim() : '';
  const hasDiff = Boolean(detail.diffHunks && detail.diffHunks.length > 0);
  const showMultiFileHeaders =
    hasDiff && new Set(detail.diffHunks!.map((h) => h.file).filter(Boolean)).size > 1;

  if (!hasDiff && !detail.command && !detail.cleanParams && !cleanedOutput) {
    return null;
  }

  const cmdOutClamp = clampInlineBlock(cleanedOutput, showFullOutput);
  const genericBody = detail.cleanParams
    ? `${detail.cleanParams}${cleanedOutput ? `\n\n${cleanedOutput}` : ''}`
    : cleanedOutput;
  const genericClamp = clampInlineBlock(genericBody, showFullOutput);
  const diffErrClamp = clampInlineBlock(cleanedOutput, showFullOutput);

  return (
    <div className="mt-1.5 mb-2 min-w-0 space-y-1.5">
      {hasDiff && (
        <div className="pd-mini-diff py-1">
          {detail.diffHunks!.map((hunk, hIdx) => (
            <div key={hIdx} className={hIdx > 0 ? 'mt-1 border-t border-[var(--border)] pt-1' : ''}>
              {showMultiFileHeaders && hunk.file && (
                <div className="px-2.5 py-0.5 text-[10px] font-semibold text-[var(--secondary)]">
                  {hunk.file}
                </div>
              )}
              {hunk.removed.map((line, lIdx) => (
                <div key={`r_${lIdx}`} className="pd-diff-line pd-diff-del">
                  - {line}
                </div>
              ))}
              {hunk.added.map((line, lIdx) => (
                <div key={`a_${lIdx}`} className="pd-diff-line pd-diff-add">
                  + {line}
                </div>
              ))}
              {hunk.truncated && (
                <div className="px-2.5 py-0.5 text-[10px] text-[var(--secondary)]">…更多变更已折叠</div>
              )}
            </div>
          ))}
        </div>
      )}

      {detail.command && (
        <div className="min-w-0 space-y-1">
          <pre className="pd-term-box pd-term-box-inline p-2.5 whitespace-pre-wrap break-words">
            <span className="text-[var(--accent)]">$ </span>
            <span>{detail.command}</span>
            {cleanedOutput && (
              <>
                {'\n'}
                <span
                  style={{
                    color: tool.isError ? 'var(--danger)' : 'var(--code-block-fg)',
                    opacity: tool.isError ? 1 : 0.86,
                  }}
                >
                  {cmdOutClamp.display}
                </span>
              </>
            )}
          </pre>
          {(cmdOutClamp.truncated || (showFullOutput && cmdOutClamp.totalLines > MAX_INLINE_LINES)) && (
            <button
              type="button"
              onClick={() => setShowFullOutput((v) => !v)}
              className="px-1 py-0.5 font-mono text-[10.5px] text-[var(--accent)] active:opacity-75"
            >
              {showFullOutput ? '收起输出' : `展开全部输出（共 ${cmdOutClamp.totalLines} 行）`}
            </button>
          )}
        </div>
      )}

      {!hasDiff && !detail.command && (detail.cleanParams || cleanedOutput) && (
        <div className="min-w-0 space-y-1">
          <pre
            className="pd-term-box pd-term-box-inline p-2.5 whitespace-pre-wrap break-words"
            style={{ color: tool.isError ? 'var(--danger)' : undefined }}
          >
            {genericClamp.display}
          </pre>
          {(genericClamp.truncated || (showFullOutput && genericClamp.totalLines > MAX_INLINE_LINES)) && (
            <button
              type="button"
              onClick={() => setShowFullOutput((v) => !v)}
              className="px-1 py-0.5 font-mono text-[10.5px] text-[var(--accent)] active:opacity-75"
            >
              {showFullOutput ? '收起输出' : `展开全部输出（共 ${genericClamp.totalLines} 行）`}
            </button>
          )}
        </div>
      )}

      {hasDiff && tool.isError && cleanedOutput && (
        <div className="min-w-0 space-y-1">
          <pre
            className="pd-term-box pd-term-box-inline p-2 whitespace-pre-wrap break-words"
            style={{ color: 'var(--danger)' }}
          >
            {diffErrClamp.display}
          </pre>
          {(diffErrClamp.truncated || (showFullOutput && diffErrClamp.totalLines > MAX_INLINE_LINES)) && (
            <button
              type="button"
              onClick={() => setShowFullOutput((v) => !v)}
              className="px-1 py-0.5 font-mono text-[10.5px] text-[var(--accent)] active:opacity-75"
            >
              {showFullOutput ? '收起输出' : `展开全部输出（共 ${diffErrClamp.totalLines} 行）`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ToolTraceRow({ tool, defaultOpen = false }: { tool: ToolCallBlock; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const detail = describeToolCall(tool);
  const isRunning = tool.status === 'running';
  const isError = tool.status === 'error' || Boolean(tool.isError);

  const canExpand = Boolean(
    (detail.diffHunks && detail.diffHunks.length > 0) ||
      detail.command ||
      detail.cleanParams ||
      (tool.output && tool.output.trim()),
  );

  return (
    <div className="min-w-0">
      <div
        role={canExpand ? 'button' : undefined}
        tabIndex={canExpand ? 0 : undefined}
        onClick={() => canExpand && setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (!canExpand) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        className={`flex min-h-[26px] w-full min-w-0 items-center gap-2 py-0.5 text-left ${
          canExpand ? 'cursor-pointer active:opacity-70' : ''
        }`}
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${isRunning ? 'animate-pulse' : ''}`}
          style={{
            backgroundColor: isError ? 'var(--danger)' : isRunning ? 'var(--accent)' : 'var(--tertiary)',
          }}
        />
        <span
          className="shrink-0 whitespace-nowrap text-[11.5px] font-medium"
          style={{
            color: isError ? 'var(--danger)' : isRunning ? 'var(--accent)' : 'var(--secondary)',
          }}
        >
          {detail.verb}
        </span>
        {detail.target && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--content)]">
            {detail.target}
          </span>
        )}
        <DiffStatsInline stats={detail.diffStats} />
        {canExpand &&
          (open ? (
            <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-[var(--secondary)] opacity-60" />
          ) : (
            <ChevronRight className="ml-auto h-3 w-3 shrink-0 text-[var(--secondary)] opacity-50" />
          ))}
      </div>
      {open && canExpand && <ToolDetailDrawer tool={tool} detail={detail} />}
    </div>
  );
}

function ThinkingTraceRow({
  text,
  streaming,
  thinkingMode,
}: {
  text: string;
  streaming: boolean;
  thinkingMode: ThinkingDisplayMode;
}) {
  const [open, setOpen] = useState(thinkingMode === 'expanded');
  const [showFullThinking, setShowFullThinking] = useState(false);

  useEffect(() => {
    if (thinkingMode === 'expanded') setOpen(true);
    else if (thinkingMode === 'collapsed') setOpen(false);
  }, [thinkingMode]);

  const cleaned = sanitizeDisplayText(text).trim();
  const preview = firstLinePreview(cleaned, 48);
  const thinkingClamp = clampInlineBlock(cleaned, showFullThinking);

  return (
    <div className="min-w-0">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        className="flex min-h-[26px] w-full min-w-0 cursor-pointer items-center gap-2 py-0.5 text-left active:opacity-70"
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${streaming ? 'animate-pulse' : ''}`}
          style={{ backgroundColor: streaming ? 'var(--warm)' : 'var(--tertiary)' }}
        />
        <span
          className="shrink-0 whitespace-nowrap text-[11.5px] font-medium"
          style={{ color: streaming ? 'var(--warm)' : 'var(--secondary)' }}
        >
          {streaming ? '思考中' : '思考'}
        </span>
        {!open && preview && (
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--secondary)] opacity-75">
            {preview}
          </span>
        )}
        {open ? (
          <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-[var(--secondary)] opacity-60" />
        ) : (
          <ChevronRight className="ml-auto h-3 w-3 shrink-0 text-[var(--secondary)] opacity-50" />
        )}
      </div>
      {(open || streaming) && (
        <div className="min-w-0">
          <div
            className={`pt-0.5 pb-1.5 text-[12px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--secondary)] ${
              open ? '' : 'overflow-hidden line-clamp-2 opacity-80'
            }`}
          >
            {open ? thinkingClamp.display : cleaned}
          </div>
          {open &&
            (thinkingClamp.truncated ||
              (showFullThinking && thinkingClamp.totalLines > MAX_INLINE_LINES)) && (
              <button
                type="button"
                onClick={() => setShowFullThinking((v) => !v)}
                className="pb-1 font-mono text-[10.5px] text-[var(--accent)] active:opacity-75"
              >
                {showFullThinking ? '收起思考' : '展开全部思考'}
              </button>
            )}
        </div>
      )}
    </div>
  );
}

const STREAM_WINDOW_ITEMS = 5;

function ActivityTraceBlock({
  items,
  isStreamingBlock,
  hasProseInTurn: _hasProseInTurn,
  thinkingMode,
}: {
  items: TurnActivityItem[];
  isStreamingBlock: boolean;
  hasProseInTurn: boolean;
  thinkingMode: ThinkingDisplayMode;
}) {
  const summary = summarizeActivityBlock(items);
  const shouldAutoOpen = thinkingMode === 'expanded';

  const [expanded, setExpanded] = useState(shouldAutoOpen);
  const [showAllStreaming, setShowAllStreaming] = useState(false);
  const [showFullPureThinking, setShowFullPureThinking] = useState(false);

  useEffect(() => {
    if (thinkingMode === 'expanded') {
      setExpanded(true);
    } else if (thinkingMode === 'collapsed') {
      setExpanded(false);
    }
  }, [thinkingMode]);

  // Case 1: Pure single thinking step with zero tools -> ultra-quiet inline toggle
  if (summary.toolCount === 0 && items.length === 1 && items[0]?.kind === 'thinking') {
    const onlyThinking = items[0];
    const cleaned = sanitizeDisplayText(onlyThinking.text).trim();
    const preview = firstLinePreview(cleaned, 46);
    const pureClamp = clampInlineBlock(cleaned, showFullPureThinking);

    return (
      <div className="min-w-0 py-0.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-h-[26px] w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-[12px] text-[var(--secondary)] active:opacity-70"
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 opacity-65" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 opacity-65" />
          )}
          <span
            className="shrink-0 whitespace-nowrap font-medium"
            style={{ color: isStreamingBlock ? 'var(--warm)' : 'var(--secondary)' }}
          >
            {isStreamingBlock ? '思考中…' : '已思考'}
          </span>
          {!expanded && preview && <span className="min-w-0 flex-1 truncate opacity-70">{preview}</span>}
        </button>
        {expanded && (
          <div className="pd-trace-rail mt-1 min-w-0 py-0.5 text-[12px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--secondary)]">
            {pureClamp.display}
            {(pureClamp.truncated || (showFullPureThinking && pureClamp.totalLines > MAX_INLINE_LINES)) && (
              <div className="mt-1">
                <button
                  type="button"
                  onClick={() => setShowFullPureThinking((v) => !v)}
                  className="font-mono text-[10.5px] text-[var(--accent)] active:opacity-75"
                >
                  {showFullPureThinking ? '收起思考' : '展开全部思考'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Case 2: Single tool with zero thinking -> 1-tap inline row directly, no double-expand
  if (summary.toolCount === 1 && summary.thinkingCount === 0 && items[0]?.kind === 'tool') {
    return (
      <div className="py-0.5">
        <ToolTraceRow tool={items[0].tool} defaultOpen={false} />
      </div>
    );
  }

  // Case 3: Collapsed multi-step trace (or 1 tool + thinking) -> single borderless quiet line
  if (!expanded) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded(true);
          }
        }}
        className="flex min-h-[28px] w-full min-w-0 cursor-pointer items-center gap-1.5 py-0.5 text-left text-[12px] text-[var(--secondary)] active:opacity-70"
      >
        <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-65" />
        <span className="max-w-[calc(100%-20px)] shrink-0 truncate font-medium text-[var(--secondary)]">
          {summary.headline}
        </span>
        {summary.targetsPreview && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] opacity-80">
            {summary.targetsPreview}
          </span>
        )}
        {summary.singleTool && <DiffStatsInline stats={summary.singleTool.diffStats} />}
      </div>
    );
  }

  // Always cap large tool runs to the latest 5 steps by default so tool calls never flood the whole screen
  const hiddenSteps =
    !showAllStreaming && items.length > STREAM_WINDOW_ITEMS ? items.length - STREAM_WINDOW_ITEMS : 0;
  const visibleItems = hiddenSteps > 0 ? items.slice(hiddenSteps) : items;

  return (
    <div className="min-w-0 py-0.5">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded(false);
          }
        }}
        className="mb-1 flex min-h-[28px] w-full min-w-0 cursor-pointer items-center gap-1.5 py-0.5 text-left text-[12px] text-[var(--secondary)] active:opacity-70"
      >
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-65" />
        <span className="max-w-[calc(100%-20px)] shrink-0 truncate font-medium">
          {isStreamingBlock
            ? `执行中 · ${summary.headline}`
            : summary.hasError
              ? '执行出现异常'
              : summary.headline}
        </span>
        {summary.targetsPreview && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] opacity-75">
            {summary.targetsPreview}
          </span>
        )}
      </div>
      <div className="pd-trace-rail min-w-0 space-y-0.5">
        {hiddenSteps > 0 && (
          <button
            type="button"
            onClick={() => setShowAllStreaming(true)}
            className="py-0.5 text-left font-mono text-[11px] text-[var(--accent)] active:opacity-75"
          >
            … 展开更早 {hiddenSteps} 步（共 {items.length} 步）
          </button>
        )}
        {showAllStreaming && items.length > STREAM_WINDOW_ITEMS && (
          <button
            type="button"
            onClick={() => setShowAllStreaming(false)}
            className="py-0.5 text-left font-mono text-[11px] text-[var(--secondary)] active:text-[var(--accent)]"
          >
            收起为最近 {STREAM_WINDOW_ITEMS} 步
          </button>
        )}
        {visibleItems.map((entry, idx) => {
          const isLastItem = idx === visibleItems.length - 1;
          if (entry.kind === 'thinking') {
            return (
              <ThinkingTraceRow
                key={entry.id}
                text={entry.text}
                streaming={isStreamingBlock && isLastItem}
                thinkingMode={thinkingMode}
              />
            );
          }
          return <ToolTraceRow key={entry.id} tool={entry.tool} defaultOpen={false} />;
        })}
      </div>
    </div>
  );
}

interface TurnCardProps {
  turn: TurnTimelineItem;
  isLatestTurn: boolean;
  thinkingMode: ThinkingDisplayMode;
  isActiveStream: boolean;
  onOpenFileRef?: (filePath: string) => void;
}

function areTurnCardPropsEqual(prev: TurnCardProps, next: TurnCardProps): boolean {
  if (
    prev.isLatestTurn !== next.isLatestTurn ||
    prev.isActiveStream !== next.isActiveStream ||
    prev.thinkingMode !== next.thinkingMode ||
    prev.onOpenFileRef !== next.onOpenFileRef
  ) {
    return false;
  }
  const a = prev.turn;
  const b = next.turn;
  if (a === b) return true;
  if (
    a.turnId !== b.turnId ||
    a.status !== b.status ||
    a.durationMs !== b.durationMs ||
    a.error !== b.error ||
    a.model !== b.model ||
    a.steps.length !== b.steps.length ||
    a.usage?.inputTokens !== b.usage?.inputTokens ||
    a.usage?.outputTokens !== b.usage?.outputTokens ||
    a.usage?.costUsd !== b.usage?.costUsd
  ) {
    return false;
  }
  for (let i = 0; i < a.steps.length; i += 1) {
    const sa = a.steps[i]!;
    const sb = b.steps[i]!;
    if (sa.kind !== sb.kind || sa.id !== sb.id) return false;
    if (sa.kind === 'tool' && sb.kind === 'tool') {
      if (
        sa.tool.status !== sb.tool.status ||
        sa.tool.isError !== sb.tool.isError ||
        sa.tool.output?.length !== sb.tool.output?.length ||
        sa.tool.input.length !== sb.tool.input.length
      ) {
        return false;
      }
    } else if (sa.kind !== 'tool' && sb.kind !== 'tool') {
      if (sa.text.length !== sb.text.length || sa.text !== sb.text) return false;
    }
  }
  return true;
}

const TurnCard = memo(function TurnCard({
  turn,
  isLatestTurn,
  thinkingMode,
  isActiveStream,
  onOpenFileRef,
}: TurnCardProps) {
  const [copiedTurn, setCopiedTurn] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);
  const isStreaming = turn.status === 'streaming' && isActiveStream;
  const copyableText = turn.steps
    .filter((s): s is Extract<AssistantStep, { kind: 'text' }> => s.kind === 'text')
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join('\n\n');
  const mergedUsage =
    turn.usage || turn.model
      ? {
          ...turn.usage,
          model: turn.usage?.model ?? turn.model,
        }
      : undefined;
  const metricsLabel = formatUsageCompact(mergedUsage, turn.durationMs);
  const metricsTooltip = formatUsageTooltip(mergedUsage);
  const blocks = buildTurnBlocks(turn.steps);
  const hasProseInTurn = blocks.some((b) => b.kind === 'text');

  const showFooter =
    !isStreaming &&
    Boolean(copyableText || metricsLabel || turn.status === 'aborted' || turn.status === 'error');

  const activityBlocks = blocks.filter((b) => b.kind === 'activity');
  const replyBlocks = blocks.filter((b) => b.kind !== 'activity');
  const hasReplyBubble =
    replyBlocks.length > 0 || Boolean(turn.error) || (isStreaming && blocks.length === 0);

  return (
    <div className="flex flex-col items-start min-w-0 gap-2">
      {activityBlocks.map((block, idx) => (
        <div key={block.id} className="w-full min-w-0 px-1">
          <ActivityTraceBlock
            items={block.items}
            isStreamingBlock={
              isStreaming && isLatestTurn && idx === activityBlocks.length - 1 && replyBlocks.length === 0
            }
            hasProseInTurn={hasProseInTurn}
            thinkingMode={thinkingMode}
          />
        </div>
      ))}

      {hasReplyBubble && (
        <div className="pd-assistant-bubble min-w-0 max-w-[94%] space-y-2.5 px-3.5 py-2.5">
          {replyBlocks.map((block) => {
            if (block.kind === 'note') {
              return (
                <div
                  key={block.id}
                  className="rounded-lg px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor:
                      block.level === 'error'
                        ? 'var(--danger-soft)'
                        : block.level === 'warn'
                          ? 'var(--warn-soft)'
                          : 'var(--code-bg)',
                    color:
                      block.level === 'error'
                        ? 'var(--danger)'
                        : block.level === 'warn'
                          ? 'var(--warn)'
                          : 'var(--secondary)',
                  }}
                >
                  {sanitizeDisplayText(block.text)}
                </div>
              );
            }
            return (
              <MarkdownView
                key={block.id}
                text={sanitizeDisplayText(block.text)}
                onOpenFileRef={onOpenFileRef}
              />
            );
          })}

          {isStreaming && blocks.length === 0 && (
            <div className="flex items-center gap-2 py-1 text-xs text-[var(--secondary)]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
              <span>思考中…</span>
            </div>
          )}

          {turn.error && (
            <div
              className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs"
              style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-all">{sanitizeDisplayText(turn.error)}</span>
            </div>
          )}
        </div>
      )}

      {showFooter && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-0.5 text-[11px] text-[var(--secondary)] opacity-75">
          {turn.status === 'aborted' && <span className="text-[var(--warn)]">已中断</span>}
          {turn.status === 'error' && !turn.error && <span className="text-[var(--danger)]">执行失败</span>}
          {metricsLabel && (
            <span
              className="min-w-0 truncate font-mono text-[10.5px] tabular-nums"
              title={metricsTooltip || undefined}
            >
              {metricsLabel}
            </span>
          )}
          {copyableText && (
            <button
              type="button"
              onClick={() => {
                void copyTextToClipboard(copyableText).then((ok) => {
                  if (!ok) return;
                  setCopiedTurn(true);
                  if (copyTimerRef.current !== null) {
                    window.clearTimeout(copyTimerRef.current);
                  }
                  copyTimerRef.current = window.setTimeout(() => {
                    setCopiedTurn(false);
                    copyTimerRef.current = null;
                  }, 1400);
                });
              }}
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-[var(--secondary)] active:text-[var(--accent)]"
              title="复制回复"
            >
              {copiedTurn ? (
                <>
                  <Check className="h-3 w-3 text-[var(--ok)]" />
                  <span className="text-[var(--ok)]">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>复制</span>
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}, areTurnCardPropsEqual);

const ATTACHED_FILES_BLOCK_RE = /\n*[ \t]*Attached files:[ \t]*\n((?:[ \t]*- [^\n]+\n?)+)\s*$/;
const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|heic|heif|svg)$/i;

function splitUserMessageAttachments(
  rawText: string,
  explicitAttachments?: Array<{ name: string; path: string; mimeType: string }>,
): { displayText: string; badges: Array<{ key: string; path: string; label: string; isImage: boolean }> } {
  const badges: Array<{ key: string; path: string; label: string; isImage: boolean }> = [];
  const seenKeys = new Set<string>();

  for (const att of explicitAttachments ?? []) {
    const isImage = att.mimeType.startsWith('image/') || IMAGE_FILE_EXT_RE.test(att.name || att.path);
    const key = att.path || att.name;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    badges.push({
      key,
      path: att.path,
      label: att.name || '文件',
      isImage,
    });
  }

  let displayText = rawText;
  const match = rawText.match(ATTACHED_FILES_BLOCK_RE);
  if (match?.[1]) {
    displayText = rawText.slice(0, match.index ?? 0).trimEnd();
    for (const line of match[1].split('\n')) {
      const cleaned = line.replace(/^[ \t]*- /, '').trim();
      if (!cleaned) continue;
      const sepIdx = cleaned.lastIndexOf(': ');
      const name = sepIdx >= 0 ? cleaned.slice(0, sepIdx).trim() : cleaned;
      const filePath = sepIdx >= 0 ? cleaned.slice(sepIdx + 2).trim() : cleaned;
      const key = filePath || name;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const isImage = IMAGE_FILE_EXT_RE.test(name) || IMAGE_FILE_EXT_RE.test(filePath);
      badges.push({
        key,
        path: filePath,
        label: name || '文件',
        isImage,
      });
    }
  }

  return { displayText, badges };
}

interface LightboxImageState {
  url: string;
  label: string;
  path: string;
}

function ImageLightboxPortal({
  image,
  hostRef,
  onClose,
  onOpenFileRef,
}: {
  image: LightboxImageState;
  hostRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onOpenFileRef?: (filePath: string) => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [zoomWidthPx, setZoomWidthPx] = useState<number | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  useAndroidBack(true, onClose);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Auto-close lightbox portal if host container becomes hidden (e.g. parent tab switched to display: none)
  useEffect(() => {
    const el = hostRef.current;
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
        onClose();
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
  }, [hostRef, onClose]);

  if (typeof document === 'undefined') return null;

  const handleToggleZoom = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!zoomed) {
      const rect = imgRef.current?.getBoundingClientRect();
      setZoomWidthPx(rect && rect.width > 0 ? Math.round(rect.width * 2) : null);
      setZoomed(true);
    } else {
      setZoomed(false);
    }
  };

  return createPortal(
    <div
      className="pt-safe pb-safe fixed inset-0 z-[80] flex flex-col bg-black/92 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={image.label || '图片预览'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
        <span className="min-w-0 truncate text-[13px] font-medium text-white/85">
          {image.label || '图片预览'}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {onOpenFileRef && image.path && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenFileRef(image.path);
              }}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-white/12 px-3 text-[12px] font-medium text-white active:bg-white/20"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>打开文件</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/12 text-white active:bg-white/20"
            aria-label="关闭图片预览"
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        className={`flex min-h-0 flex-1 overflow-auto p-3 sm:p-6 ${
          zoomed ? 'items-start justify-start' : 'items-center justify-center'
        }`}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <button
          type="button"
          onClick={handleToggleZoom}
          aria-label={zoomed ? '缩小图片' : '放大图片'}
          className={`flex shrink-0 border-0 bg-transparent p-0 focus:outline-none ${
            zoomed ? 'cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in items-center justify-center'
          }`}
        >
          <img
            ref={imgRef}
            src={image.url}
            alt={image.label || '预览图片'}
            draggable={false}
            style={zoomed && zoomWidthPx ? { width: `${zoomWidthPx}px` } : undefined}
            className={`block select-none rounded-lg transition-transform duration-200 ease-out ${
              zoomed
                ? zoomWidthPx
                  ? 'h-auto max-w-none'
                  : 'h-auto w-[200vw] max-w-none'
                : 'max-h-[calc(100dvh-6rem)] max-w-full object-contain'
            }`}
          />
        </button>
      </div>
    </div>,
    document.body,
  );
}

const UserMessageBubble = memo(function UserMessageBubble({
  item,
  resolveImageUrl,
  onOpenFileRef,
}: {
  item: Extract<TimelineItem, { kind: 'user' }>;
  resolveImageUrl?: (filePath: string) => string | undefined;
  onOpenFileRef?: (filePath: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [brokenPaths, setBrokenPaths] = useState<Record<string, true>>({});
  const [lightbox, setLightbox] = useState<LightboxImageState | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const handleCloseLightbox = useCallback(() => setLightbox(null), []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const { displayText, badges } = splitUserMessageAttachments(item.text, item.attachments);
  const copyableText = displayText.trim();
  const imageBadges = badges.filter((b) => b.isImage);
  const fileBadges = badges.filter((b) => !b.isImage);

  return (
    <div ref={hostRef} className="flex flex-col items-end">
      <div className="pd-user-bubble max-w-[86%] px-3.5 py-2 text-[14.5px] leading-relaxed">
        {displayText.trim() && <div className="whitespace-pre-wrap break-words">{displayText}</div>}
        {imageBadges.length > 0 && (
          <div className={`${displayText.trim() ? 'mt-2' : ''} flex flex-wrap justify-end gap-1.5`}>
            {imageBadges.map((badge, i) => {
              const imgUrl =
                !brokenPaths[badge.key] && badge.path ? resolveImageUrl?.(badge.path) : undefined;
              if (imgUrl) {
                return (
                  <button
                    key={`${badge.key}_${i}`}
                    type="button"
                    onClick={() => setLightbox({ url: imgUrl, label: badge.label, path: badge.path })}
                    className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--entry)] active:opacity-85"
                    aria-label="查看图片"
                  >
                    <img
                      src={imgUrl}
                      alt=""
                      loading="lazy"
                      onError={() => setBrokenPaths((prev) => ({ ...prev, [badge.key]: true }))}
                      className="block max-h-44 max-w-[200px] object-cover"
                    />
                  </button>
                );
              }
              return (
                <span
                  key={`${badge.key}_${i}`}
                  role="img"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--entry)]/90 text-[var(--accent)]"
                  title={badge.label}
                  aria-label={badge.label}
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                </span>
              );
            })}
          </div>
        )}
        {fileBadges.length > 0 && (
          <div
            className={`${displayText.trim() || imageBadges.length > 0 ? 'mt-2' : ''} flex flex-wrap gap-1.5`}
          >
            {fileBadges.map((badge, i) => (
              <span
                key={`${badge.key}_${i}`}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--entry)]/90 px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
              >
                <FileText className="h-3 w-3" />
                <span className="max-w-[140px] truncate">{badge.label}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      {copyableText && (
        <div className="mt-1 flex items-center justify-end pr-1 text-[11px] text-[var(--secondary)] opacity-70">
          <button
            type="button"
            onClick={() => {
              void copyTextToClipboard(displayText).then((ok) => {
                if (!ok) return;
                setCopied(true);
                if (copyTimerRef.current !== null) {
                  window.clearTimeout(copyTimerRef.current);
                }
                copyTimerRef.current = window.setTimeout(() => {
                  setCopied(false);
                  copyTimerRef.current = null;
                }, 1400);
              });
            }}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-[var(--secondary)] active:text-[var(--accent)]"
            title="复制消息"
            aria-label="复制消息"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-[var(--ok)]" />
                <span className="text-[var(--ok)]">已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      )}
      {lightbox && (
        <ImageLightboxPortal
          image={lightbox}
          hostRef={hostRef}
          onClose={handleCloseLightbox}
          onOpenFileRef={onOpenFileRef}
        />
      )}
    </div>
  );
});

const INITIAL_VISIBLE_ITEMS = 28;

function getTimelineItemKey(item: TimelineItem | undefined): string {
  if (!item) return '';
  return item.kind === 'turn' ? item.turnId : `${item.kind}_${item.seq}`;
}

export const TimelineView = memo(function TimelineView({
  items,
  emptyTitle = '还没有消息',
  emptySubtitle = '输入指令开始对话',
  thinkingMode = 'auto',
  isActiveStream = true,
  onOpenFileRef,
  resolveImageUrl,
  hasMoreHistory = false,
  loadingMoreHistory = false,
  onLoadMoreHistory,
}: TimelineViewProps) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_ITEMS);
  const [prevFirstKey, setPrevFirstKey] = useState(() => getTimelineItemKey(items[0]));
  const firstKey = getTimelineItemKey(items[0]);

  if (firstKey !== prevFirstKey) {
    const prevIdx = prevFirstKey ? items.findIndex((it) => getTimelineItemKey(it) === prevFirstKey) : -1;
    setPrevFirstKey(firstKey);
    if (prevIdx > 0 && visibleCount < items.length && visibleCount >= items.length - prevIdx) {
      // Reveal newly prepended history immediately so parent scroll restoration measures true height
      setVisibleCount(items.length);
    }
  }

  useEffect(() => {
    if (items.length <= INITIAL_VISIBLE_ITEMS && visibleCount !== INITIAL_VISIBLE_ITEMS) {
      setVisibleCount(INITIAL_VISIBLE_ITEMS);
    }
  }, [items.length, visibleCount]);

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <div className="font-head text-base font-medium text-[var(--secondary)]">{emptyTitle}</div>
        <div className="mt-1 text-xs text-[var(--secondary)] opacity-80">{emptySubtitle}</div>
      </div>
    );
  }

  let lastTurnId = '';
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i];
    if (it && it.kind === 'turn') {
      lastTurnId = it.turnId;
      break;
    }
  }

  const hiddenCount = Math.max(0, items.length - visibleCount);
  const renderedItems = hiddenCount > 0 ? items.slice(hiddenCount) : items;

  return (
    <div className="min-w-0 w-full space-y-5">
      {hiddenCount > 0 ? (
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + 30)}
            className="rounded-full border border-[var(--border)] bg-[var(--entry)] px-3 py-1 text-[11px] text-[var(--secondary)] active:text-[var(--accent)]"
          >
            加载更早 {hiddenCount} 条记录
          </button>
          {hiddenCount > 30 && (
            <button
              type="button"
              onClick={() => setVisibleCount(items.length)}
              className="rounded-full px-2.5 py-1 text-[11px] text-[var(--accent)]"
            >
              全部
            </button>
          )}
        </div>
      ) : (
        hasMoreHistory &&
        onLoadMoreHistory && (
          <div className="flex items-center justify-center">
            <button
              type="button"
              disabled={loadingMoreHistory}
              onClick={onLoadMoreHistory}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--entry)] px-3 py-1 text-[11px] text-[var(--secondary)] active:text-[var(--accent)] disabled:opacity-60"
            >
              {loadingMoreHistory ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>加载中…</span>
                </>
              ) : (
                <span>加载更早历史</span>
              )}
            </button>
          </div>
        )
      )}
      {renderedItems.map((item) => {
        if (item.kind === 'user') {
          return (
            <UserMessageBubble
              key={`u_${item.seq}`}
              item={item}
              resolveImageUrl={resolveImageUrl}
              onOpenFileRef={onOpenFileRef}
            />
          );
        }

        if (item.kind === 'system') {
          return (
            <div
              key={`s_${item.seq}`}
              className="py-0.5 text-center text-[11.5px]"
              style={{
                color:
                  item.level === 'error'
                    ? 'var(--danger)'
                    : item.level === 'warn'
                      ? 'var(--warn)'
                      : 'var(--secondary)',
              }}
            >
              {item.text}
            </div>
          );
        }

        return (
          <TurnCard
            key={item.turnId}
            turn={item}
            isLatestTurn={item.turnId === lastTurnId}
            thinkingMode={thinkingMode}
            isActiveStream={isActiveStream}
            onOpenFileRef={onOpenFileRef}
          />
        );
      })}
    </div>
  );
});
