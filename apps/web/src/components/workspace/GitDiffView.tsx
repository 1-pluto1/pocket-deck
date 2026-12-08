import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Loader2,
  MessageSquare,
  WrapText,
} from 'lucide-react';
import type { GitStatusResponse } from '@pocket-deck/shared';
import { parseUnifiedDiff } from './diff-utils';

export interface GitStatusListProps {
  cwd: string;
  gitStatus: GitStatusResponse | null;
  gitLoading: boolean;
  gitError: string | null;
  onOpenFileDiff: (filePath?: string) => void;
  onAskAgent?: (promptDraft: string) => void;
}

export function GitStatusList({
  cwd,
  gitStatus,
  gitLoading,
  gitError,
  onOpenFileDiff,
  onAskAgent,
}: GitStatusListProps) {
  return (
    <div className="space-y-4">
      {gitLoading && !gitStatus && (
        <div className="flex items-center justify-center py-10 text-xs text-[var(--secondary)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
          加载中…
        </div>
      )}

      {gitError && (
        <div
          className="rounded-xl p-3 text-xs"
          style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
        >
          {gitError}
        </div>
      )}

      {gitStatus && !gitStatus.isGitRepo && (
        <div className="border-y border-[var(--border)] py-8 text-center text-xs text-[var(--secondary)]">
          当前目录不是 Git 仓库
        </div>
      )}

      {gitStatus?.isGitRepo && (
        <>
          <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-[var(--accent)]" />
              <span className="font-mono text-sm font-semibold text-[var(--primary)]">
                {gitStatus.branch || 'HEAD'}
              </span>
              {gitStatus.ahead || gitStatus.behind ? (
                <span className="font-mono text-[11px] text-[var(--secondary)]">
                  ↑{gitStatus.ahead ?? 0} ↓{gitStatus.behind ?? 0}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-[var(--secondary)]">{gitStatus.files.length} 处改动</span>
              {gitStatus.files.length > 0 && onAskAgent && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAgent(
                      `请审查当前仓库 (${cwd}) 的 ${gitStatus.files.length} 处未提交改动，指出潜在问题并给出提交建议。`,
                    )
                  }
                  className="rounded-full bg-[var(--code-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--content)] active:opacity-75"
                >
                  AI 审查
                </button>
              )}
              {gitStatus.files.length > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenFileDiff(undefined)}
                  className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]"
                >
                  查看全部
                </button>
              )}
            </div>
          </div>

          {gitStatus.files.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--secondary)]">
              工作区干净，暂无未提交改动
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)] border-b border-[var(--border)]">
              {gitStatus.files.map((f) => {
                const isAdd = f.status.includes('?') || f.status.includes('A');
                const isDel = f.status.includes('D');
                return (
                  <button
                    key={`${f.staged ? 's' : 'u'}_${f.path}`}
                    type="button"
                    onClick={() => onOpenFileDiff(f.path)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-2 px-1 py-2.5 text-left transition active:opacity-70"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="w-5 shrink-0 font-mono text-[11px] font-semibold"
                        style={{
                          color: isAdd ? 'var(--ok)' : isDel ? 'var(--danger)' : 'var(--warn)',
                        }}
                      >
                        {f.status}
                      </span>
                      <span className="truncate font-mono text-xs text-[var(--primary)]">{f.path}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                      {f.additions !== undefined && (
                        <span style={{ color: 'var(--ok)' }}>+{f.additions}</span>
                      )}
                      {f.deletions !== undefined && (
                        <span style={{ color: 'var(--danger)' }}>-{f.deletions}</span>
                      )}
                      <ChevronRight className="h-3.5 w-3.5 text-[var(--secondary)] opacity-55" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export interface GitDiffReaderProps {
  cwd: string;
  gitStatus: GitStatusResponse | null;
  selectedDiffFile: string;
  diffText: string;
  diffLoading: boolean;
  codeFontSize: number;
  codeWrap: boolean;
  onClose: () => void;
  onSelectFileDiff: (filePath?: string) => void;
  onToggleWrap: () => void;
  onUpdateFontSize: (delta: number) => void;
  onAskAgent?: (promptDraft: string) => void;
}

export function GitDiffReader({
  cwd,
  gitStatus,
  selectedDiffFile,
  diffText,
  diffLoading,
  codeFontSize,
  codeWrap,
  onClose,
  onSelectFileDiff,
  onToggleWrap,
  onUpdateFontSize,
  onAskAgent,
}: GitDiffReaderProps) {
  const [selectedDiffRowIdx, setSelectedDiffRowIdx] = useState<number | null>(null);

  useEffect(() => {
    setSelectedDiffRowIdx(null);
  }, [selectedDiffFile, diffText]);

  const parsedDiffRows = useMemo(() => (diffText ? parseUnifiedDiff(diffText) : []), [diffText]);

  const gitFiles = gitStatus?.files ?? [];
  const currentIdx = gitFiles.findIndex((f) => f.path === selectedDiffFile);
  const titleLabel =
    selectedDiffFile === '__ALL__'
      ? '全部未提交变更'
      : selectedDiffFile.split('/').pop() || selectedDiffFile;
  const selectedDiffRow =
    selectedDiffRowIdx !== null ? parsedDiffRows[selectedDiffRowIdx] : undefined;

  return (
    <div className="flex h-full w-full min-w-0 max-w-full flex-col overflow-x-hidden bg-transparent">
      <div className="pd-bar shrink-0 border-b">
        <div className="flex items-center justify-between gap-2 px-2.5 pt-2 pb-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--primary)] active:bg-[var(--accent-soft)]"
              aria-label="返回变更列表"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-[var(--primary)]">
              {titleLabel}
            </div>
          </div>

          {onAskAgent && (
            <button
              type="button"
              onClick={() =>
                onAskAgent(
                  selectedDiffFile === '__ALL__'
                    ? `请帮我检查当前仓库 (${cwd}) 的未提交改动：`
                    : `请帮我检查文件 \`${selectedDiffFile}\` 的当前改动：`,
                )
              }
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 text-[11px] font-medium text-[var(--accent)]"
            >
              <MessageSquare className="h-3 w-3" />
              <span>问 Agent</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-3 pb-2 text-[11px] text-[var(--secondary)]">
          <div className="flex min-w-0 items-center gap-1">
            {currentIdx >= 0 && gitFiles.length > 1 ? (
              <>
                <button
                  type="button"
                  disabled={currentIdx <= 0}
                  onClick={() => {
                    const prev = gitFiles[currentIdx - 1];
                    if (prev) onSelectFileDiff(prev.path);
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--code-bg)] text-[var(--primary)] disabled:opacity-35"
                  aria-label="上一个文件"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="px-1 font-mono text-[10.5px]">
                  {currentIdx + 1}/{gitFiles.length}
                </span>
                <button
                  type="button"
                  disabled={currentIdx >= gitFiles.length - 1}
                  onClick={() => {
                    const next = gitFiles[currentIdx + 1];
                    if (next) onSelectFileDiff(next.path);
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--code-bg)] text-[var(--primary)] disabled:opacity-35"
                  aria-label="下一个文件"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <span className="truncate font-mono text-[10.5px]">
                {selectedDiffFile === '__ALL__' ? `${gitFiles.length} 个文件` : selectedDiffFile}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onToggleWrap}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium"
              style={
                codeWrap
                  ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                  : { backgroundColor: 'var(--code-bg)', color: 'var(--secondary)' }
              }
              aria-label="切换自动换行"
            >
              <WrapText className="h-3 w-3" />
              <span>{codeWrap ? '换行' : '横滑'}</span>
            </button>
            <button
              type="button"
              onClick={() => onUpdateFontSize(-1)}
              className="flex h-6 w-6 items-center justify-center rounded-full font-mono text-[11px] text-[var(--secondary)]"
              aria-label="缩小字号"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => onUpdateFontSize(1)}
              className="flex h-6 w-6 items-center justify-center rounded-full font-mono text-[11px] text-[var(--secondary)]"
              aria-label="放大字号"
            >
              A+
            </button>
          </div>
        </div>
      </div>

      <div
        className={`scrollbar-thin min-h-0 w-full min-w-0 max-w-full flex-1 overflow-y-auto ${
          codeWrap ? 'overflow-x-hidden' : 'overflow-x-auto'
        }`}
        style={{ backgroundColor: 'var(--code-view-bg)' }}
      >
        {diffLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            <span>加载 Diff…</span>
          </div>
        ) : parsedDiffRows.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--secondary)]">无 Diff 输出</div>
        ) : (
          <div
            className="py-2 pb-12 font-mono"
            style={{ fontSize: `${codeFontSize}px`, lineHeight: 1.6 }}
          >
            <div className={codeWrap ? 'w-full max-w-full' : 'inline-block min-w-full'}>
              {parsedDiffRows.map((row, idx) => {
                const rowStyle: CSSProperties =
                  row.kind === 'add'
                    ? { backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }
                    : row.kind === 'del'
                      ? { backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }
                      : row.kind === 'hunk'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                        : row.kind === 'meta'
                          ? { backgroundColor: 'var(--code-bg)', color: 'var(--secondary)', fontWeight: 600 }
                          : { color: 'var(--content)' };
                const displayLineNo = row.newNo ?? row.oldNo;
                const selectable = Boolean(onAskAgent && row.kind !== 'meta' && row.kind !== 'hunk');
                const isSelected = selectedDiffRowIdx === idx;
                return (
                  <div
                    key={idx}
                    style={{
                      ...rowStyle,
                      ...(isSelected ? { outline: '1px solid var(--accent)', outlineOffset: '-1px' } : {}),
                    }}
                    onClick={() => {
                      if (!selectable) return;
                      setSelectedDiffRowIdx((cur) => (cur === idx ? null : idx));
                    }}
                    className={`flex items-start pr-2.5 sm:pr-4 ${selectable ? 'cursor-pointer' : ''}`}
                  >
                    <span
                      className={`w-9 shrink-0 select-none pr-2 pl-1 text-right tabular-nums opacity-75 sm:w-10 sm:pr-2.5 sm:pl-1.5 ${
                        codeWrap ? '' : 'sticky left-0 z-10'
                      }`}
                      style={{
                        backgroundColor:
                          row.kind === 'add'
                            ? 'var(--ok-soft)'
                            : row.kind === 'del'
                              ? 'var(--danger-soft)'
                              : row.kind === 'hunk'
                                ? 'var(--accent-soft)'
                                : row.kind === 'meta'
                                  ? 'var(--code-bg)'
                                  : 'var(--code-view-bg)',
                        fontSize: `${Math.max(10, codeFontSize - 2)}px`,
                      }}
                    >
                      {displayLineNo ?? ''}
                    </span>
                    <span
                      className={`min-w-0 flex-1 ${
                        codeWrap
                          ? 'whitespace-pre-wrap [overflow-wrap:anywhere]'
                          : 'whitespace-pre'
                      }`}
                    >
                      {row.text || '\u00a0'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {onAskAgent && selectedDiffRow && (
        <div className="pd-bar flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 text-xs">
          <span className="truncate font-mono text-[11px] text-[var(--secondary)]">
            {selectedDiffFile === '__ALL__' ? 'Diff' : selectedDiffFile}
            {(() => {
              const no = selectedDiffRow.newNo ?? selectedDiffRow.oldNo;
              return no ? `:${no}` : '';
            })()}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedDiffRowIdx(null)}
              className="h-7 rounded-full px-2.5 text-[11px] text-[var(--secondary)]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                const no = selectedDiffRow.newNo ?? selectedDiffRow.oldNo;
                const loc =
                  selectedDiffFile === '__ALL__'
                    ? `当前仓库 (${cwd})`
                    : `\`${selectedDiffFile}${no ? `:${no}` : ''}\``;
                onAskAgent(
                  `请检查 ${loc} 这处改动并说明或优化：\n\`\`\`diff\n${selectedDiffRow.text}\n\`\`\``,
                );
                setSelectedDiffRowIdx(null);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--accent)] px-3 text-[11px] font-medium text-[var(--entry)]"
            >
              <MessageSquare className="h-3 w-3" />
              <span>发给 Agent</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
