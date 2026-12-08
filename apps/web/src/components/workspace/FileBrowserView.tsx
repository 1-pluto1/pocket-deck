import { useMemo } from 'react';
import {
  ChevronRight,
  Code2,
  File as FileIcon,
  Folder,
  Image as ImageIcon,
  Loader2,
  Search,
} from 'lucide-react';
import type { FileEntry } from '@pocket-deck/shared';
import { formatBytes } from './diff-utils';

export interface FileBrowserViewProps {
  relPath: string;
  entries: FileEntry[];
  fileQuery: string;
  loading: boolean;
  error: string | null;
  onFileQueryChange: (query: string) => void;
  onLoadDir: (nextRel: string) => void;
  onOpenFile: (entry: FileEntry) => void;
}

export function FileBrowserView({
  relPath,
  entries,
  fileQuery,
  loading,
  error,
  onFileQueryChange,
  onLoadDir,
  onOpenFile,
}: FileBrowserViewProps) {
  const breadcrumbs = useMemo(
    () => (relPath ? relPath.split('/').filter(Boolean) : []),
    [relPath],
  );

  const filteredEntries = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, fileQuery]);

  return (
    <div className="space-y-3">
      {/* Breadcrumbs */}
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-[var(--border)] pb-2 font-mono text-xs">
        <button
          type="button"
          onClick={() => onLoadDir('')}
          className={`shrink-0 ${!relPath ? 'font-semibold text-[var(--accent)]' : 'text-[var(--secondary)]'}`}
        >
          根目录
        </button>
        {breadcrumbs.map((seg, idx) => {
          const sub = breadcrumbs.slice(0, idx + 1).join('/');
          const isLast = idx === breadcrumbs.length - 1;
          return (
            <div key={sub} className="flex shrink-0 items-center gap-1">
              <span className="text-[var(--tertiary)]">/</span>
              <button
                type="button"
                onClick={() => onLoadDir(sub)}
                className={
                  isLast
                    ? 'font-semibold text-[var(--primary)]'
                    : 'text-[var(--secondary)] active:text-[var(--accent)]'
                }
              >
                {seg}
              </button>
            </div>
          );
        })}
      </div>

      {entries.length > 10 && (
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--secondary)]" />
          <input
            type="search"
            value={fileQuery}
            onChange={(e) => onFileQueryChange(e.target.value)}
            placeholder="过滤当前目录文件…"
            className="h-8 w-full rounded-full border border-[var(--border)] bg-[var(--entry)] pl-8 pr-3 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      )}

      {error && (
        <div
          className="rounded-xl p-3 text-xs"
          style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-8 text-xs text-[var(--secondary)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
          读取中…
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)] border-b border-[var(--border)]">
          {relPath && !fileQuery && (
            <button
              type="button"
              onClick={() => {
                const parent = breadcrumbs.slice(0, -1).join('/');
                onLoadDir(parent);
              }}
              className="flex min-h-[42px] w-full items-center gap-2.5 py-2 text-left text-xs text-[var(--accent)]"
            >
              <Folder className="h-4 w-4" />
              <span className="font-mono">..</span>
            </button>
          )}
          {filteredEntries.map((entry) => {
            const isImg = /\.(png|jpe?g|webp|gif|svg)$/i.test(entry.name);
            return (
              <button
                key={entry.path}
                type="button"
                onClick={() => onOpenFile(entry)}
                className="flex min-h-[44px] w-full items-center justify-between gap-2 py-2.5 text-left active:opacity-70"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {entry.isDir ? (
                    <Folder className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  ) : isImg ? (
                    <ImageIcon className="h-4 w-4 shrink-0 text-[var(--ok)]" />
                  ) : /\.(ts|tsx|js|jsx|py|rs|go|sh|json|md|css|html|yaml|yml)$/i.test(entry.name) ? (
                    <Code2 className="h-4 w-4 shrink-0 text-[var(--warm)]" />
                  ) : (
                    <FileIcon className="h-4 w-4 shrink-0 text-[var(--secondary)]" />
                  )}
                  <span className="truncate font-mono text-[13px] text-[var(--primary)]">
                    {entry.name}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-[var(--secondary)]">
                  <span>{entry.isDir ? '' : formatBytes(entry.sizeBytes)}</span>
                  <ChevronRight className="h-3.5 w-3.5 opacity-45" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
