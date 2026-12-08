import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CornerLeftUp,
  Eye,
  EyeOff,
  Folder,
  FolderGit2,
  FolderOpen,
  Keyboard,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import type { FileEntry } from '@pocket-deck/shared';
import { useAndroidBack } from '../lib/android-bridge';
import type { PocketDeckApi } from '../lib/api';
import {
  computeRelativeBrowsePath,
  getPathBasename,
  joinBrowsePath,
  normalizeDirPath,
  shortenPathForDisplay,
  type WorkspaceSuggestion,
} from '../lib/workspace-picker';

interface DirectorySelectorFieldProps {
  value: string;
  suggestions: WorkspaceSuggestion[];
  onChange: (nextPath: string) => void;
  onOpenBrowser: () => void;
}

/**
 * Compact sketch-paper directory selector card + 1-tap quick workspace chips.
 * Replaces ugly native <select> + duplicate path <input> pairs inside modals.
 */
export function DirectorySelectorField({
  value,
  suggestions,
  onChange,
  onOpenBrowser,
}: DirectorySelectorFieldProps) {
  const cleanValue = normalizeDirPath(value);
  const folderName = getPathBasename(cleanValue) || '选择工作目录';
  const shortPath = shortenPathForDisplay(cleanValue) || '点此浏览或选择项目目录';
  const quickChips = suggestions.slice(0, 6);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-xs font-medium text-[var(--secondary)]">工作目录</label>
        <button
          type="button"
          onClick={onOpenBrowser}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] active:opacity-75"
        >
          <FolderOpen className="h-3 w-3" />
          <span>浏览全部</span>
        </button>
      </div>

      {/* Tactile Selected Directory Card */}
      <button
        type="button"
        onClick={onOpenBrowser}
        className="flex w-full items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--theme)] px-3 py-2.5 text-left transition active:border-[var(--accent)] active:bg-[var(--accent-soft)]/30"
      >
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          <FolderGit2 className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-head truncate text-[15px] font-bold text-[var(--primary)]">
            {folderName}
          </div>
          <div className="truncate font-mono text-[11px] text-[var(--secondary)]">
            {shortPath}
          </div>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--secondary)] opacity-60" />
      </button>

      {/* 1-Tap Quick Workspace Pills */}
      {quickChips.length > 1 && (
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pt-0.5">
          {quickChips.map((item) => {
            const active = cleanValue === item.path;
            return (
              <button
                key={item.path}
                type="button"
                onClick={() => onChange(item.path)}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium transition active:opacity-75"
                style={
                  active
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                    : {
                        backgroundColor: 'var(--theme)',
                        color: 'var(--secondary)',
                        border: '1px solid var(--border)',
                      }
                }
                title={item.shortPath}
              >
                {item.activeAgents > 0 && (
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: active ? 'var(--accent)' : 'var(--ok)' }}
                  />
                )}
                <span className="max-w-[116px] truncate">{item.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface DirectoryPickerSheetProps {
  api: PocketDeckApi;
  open: boolean;
  visible?: boolean;
  value: string;
  browseRoot: string;
  suggestions: WorkspaceSuggestion[];
  onSelect: (nextPath: string) => void;
  onClose: () => void;
}

/**
 * Full-featured mobile-first Directory Picker bottom sheet with:
 * - Quick Projects tab (ranked active/recent/discovered workspaces)
 * - Live Folder Browser tab (breadcrumbs, subfolder drill-down, hidden-dir toggle)
 * - Optional manual path entry (tucked neatly out of sight by default)
 */
export function DirectoryPickerSheet({
  api,
  open,
  visible = true,
  value,
  browseRoot,
  suggestions,
  onSelect,
  onClose,
}: DirectoryPickerSheetProps) {
  const [tab, setTab] = useState<'quick' | 'browse'>('quick');
  const [query, setQuery] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [manualDraft, setManualDraft] = useState(value);
  const [showHidden, setShowHidden] = useState(false);

  const cleanRoot = normalizeDirPath(browseRoot);
  const [browseRel, setBrowseRel] = useState('');
  const [dirEntries, setDirEntries] = useState<FileEntry[]>([]);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);

  useAndroidBack(visible && open, () => {
    if (tab === 'browse' && browseRel) {
      const parentRel = browseRel.split('/').filter(Boolean).slice(0, -1).join('/');
      setBrowseRel(parentRel);
    } else {
      onClose();
    }
  });

  // Reset transient view state when sheet opens
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setManualDraft(value);
    setManualOpen(false);
    setDirError(null);
    const initialRel = computeRelativeBrowsePath(cleanRoot, value);
    setBrowseRel(initialRel);
    setTab(suggestions.length > 0 ? 'quick' : 'browse');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || tab !== 'browse' || !cleanRoot) return;
    let cancelled = false;
    setDirLoading(true);
    setDirError(null);
    void api
      .listFiles(cleanRoot, browseRel)
      .then((res) => {
        if (cancelled) return;
        setDirEntries(res.entries.filter((e) => e.isDir));
      })
      .catch((err) => {
        if (cancelled) return;
        setDirError(err instanceof Error ? err.message : '无法读取该目录');
        setDirEntries([]);
      })
      .finally(() => {
        if (!cancelled) setDirLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, open, tab, cleanRoot, browseRel]);

  const filteredSuggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return suggestions;
    return suggestions.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.shortPath.toLowerCase().includes(q) ||
        item.path.toLowerCase().includes(q),
    );
  }, [suggestions, query]);

  const filteredSubdirs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return dirEntries.filter((entry) => {
      if (!showHidden && entry.name.startsWith('.')) return false;
      if (!q) return true;
      return entry.name.toLowerCase().includes(q);
    });
  }, [dirEntries, showHidden, query]);

  if (!open) return null;

  const currentBrowseFullPath = joinBrowsePath(cleanRoot, browseRel);
  const currentBrowseShort = shortenPathForDisplay(currentBrowseFullPath);
  const breadcrumbs = browseRel ? browseRel.split('/').filter(Boolean) : [];
  const selectedNorm = normalizeDirPath(value);

  const drillIntoPath = (absPath: string) => {
    const rel = computeRelativeBrowsePath(cleanRoot, absPath);
    setBrowseRel(rel);
    setQuery('');
    setTab('browse');
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="pd-surface flex h-[82dvh] max-h-[640px] w-full max-w-md flex-col rounded-t-3xl shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile Sheet Drag Handle */}
        <div className="flex justify-center pt-2.5 pb-1 sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 pt-2 pb-2.5 sm:pt-3.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
              aria-label="返回"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <h3 className="font-head text-base font-bold text-[var(--primary)]">选择工作目录</h3>
          </div>

          <button
            type="button"
            onClick={() => {
              setManualOpen((v) => !v);
              setManualDraft(tab === 'browse' ? currentBrowseFullPath : value);
            }}
            className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition"
            style={
              manualOpen
                ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                : { backgroundColor: 'var(--code-bg)', color: 'var(--secondary)' }
            }
          >
            <Keyboard className="h-3 w-3" />
            <span>手动输入</span>
          </button>
        </div>

        {/* Optional Collapsible Manual Path Bar */}
        {manualOpen && (
          <div className="mx-4 mb-2.5 flex items-center gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--theme)] p-1.5">
            <input
              type="text"
              value={manualDraft}
              onChange={(e) => setManualDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && manualDraft.trim()) {
                  e.preventDefault();
                  onSelect(normalizeDirPath(manualDraft));
                  onClose();
                }
              }}
              placeholder="/path/to/workspace"
              autoFocus
              className="h-8 min-w-0 flex-1 bg-transparent px-2 font-mono text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:outline-none"
            />
            <button
              type="button"
              disabled={!manualDraft.trim()}
              onClick={() => {
                onSelect(normalizeDirPath(manualDraft));
                onClose();
              }}
              className="h-8 shrink-0 rounded-full bg-[var(--accent)] px-3 text-[11px] font-medium text-[var(--entry)] disabled:opacity-45"
            >
              确定
            </button>
          </div>
        )}

        {/* Search + Segmented Mode Switcher */}
        <div className="space-y-2.5 border-b border-[var(--border)] px-4 pb-3">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--secondary)]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tab === 'quick' ? '搜索项目名或路径…' : '筛选当前目录子文件夹…'}
              className="h-9 w-full rounded-full border border-[var(--border)] bg-[var(--theme)] pl-8 pr-8 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 flex h-6 w-6 items-center justify-center rounded-full text-[var(--secondary)]"
                aria-label="清空搜索"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="pd-pill-group">
              <button
                type="button"
                onClick={() => setTab('quick')}
                className={`pd-pill-tab ${tab === 'quick' ? 'is-active' : ''}`}
              >
                常用项目 ({suggestions.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('browse')}
                className={`pd-pill-tab ${tab === 'browse' ? 'is-active' : ''}`}
              >
                浏览目录
              </button>
            </div>

            {tab === 'browse' && (
              <button
                type="button"
                onClick={() => setShowHidden((v) => !v)}
                className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[10.5px] font-mono transition"
                style={
                  showHidden
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { color: 'var(--secondary)' }
                }
                title="显示隐藏目录（如 .herdr）"
              >
                {showHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                <span>.*</span>
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        {tab === 'quick' ? (
          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4">
            {filteredSuggestions.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <Folder className="h-6 w-6 text-[var(--tertiary)]" />
                <div className="text-xs text-[var(--secondary)]">没有匹配的常用项目</div>
                {cleanRoot && (
                  <button
                    type="button"
                    onClick={() => setTab('browse')}
                    className="rounded-full bg-[var(--accent-soft)] px-3 py-1 text-xs font-medium text-[var(--accent)]"
                  >
                    去浏览文件夹
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)]">
                {filteredSuggestions.map((item) => {
                  const isSelected = selectedNorm === item.path;
                  const canDrill = Boolean(
                    cleanRoot &&
                      (item.path === cleanRoot || item.path.startsWith(`${cleanRoot}/`)),
                  );
                  return (
                    <div key={item.path} className="flex items-center gap-1.5 py-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          onSelect(item.path);
                          onClose();
                        }}
                        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-0.5 text-left transition active:opacity-70"
                      >
                        <div
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                          style={
                            isSelected
                              ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                              : { backgroundColor: 'var(--theme)', color: 'var(--secondary)' }
                          }
                        >
                          <FolderGit2 className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-head truncate text-[15px] font-bold ${
                                isSelected ? 'text-[var(--accent)]' : 'text-[var(--primary)]'
                              }`}
                            >
                              {item.name}
                            </span>
                            {item.isCurrent && (
                              <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent)]">
                                当前
                              </span>
                            )}
                            {item.activeAgents > 0 && (
                              <span
                                className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium"
                                style={{ backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }}
                              >
                                {item.activeAgents} 运行
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--secondary)]">
                            {item.parentPath === item.shortPath ? item.shortPath : item.parentPath}
                          </div>
                        </div>
                        {isSelected && (
                          <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        )}
                      </button>

                      {canDrill && (
                        <button
                          type="button"
                          onClick={() => drillIntoPath(item.path)}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                          title="浏览子目录"
                          aria-label={`浏览 ${item.name} 子目录`}
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Breadcrumb bar */}
            <div className="no-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border)] bg-[var(--theme)]/60 px-4 py-2 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => setBrowseRel('')}
                className={`shrink-0 rounded-md px-1.5 py-0.5 ${
                  breadcrumbs.length === 0
                    ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                    : 'text-[var(--secondary)] active:text-[var(--accent)]'
                }`}
              >
                {shortenPathForDisplay(cleanRoot) || '/'}
              </button>
              {breadcrumbs.map((seg, idx) => {
                const targetRel = breadcrumbs.slice(0, idx + 1).join('/');
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <div key={targetRel} className="flex shrink-0 items-center gap-1">
                    <span className="text-[var(--tertiary)]">/</span>
                    <button
                      type="button"
                      onClick={() => setBrowseRel(targetRel)}
                      className={`rounded-md px-1.5 py-0.5 ${
                        isLast
                          ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                          : 'text-[var(--secondary)] active:text-[var(--accent)]'
                      }`}
                    >
                      {seg}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Folder List */}
            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4">
              {browseRel && (
                <button
                  type="button"
                  onClick={() => {
                    const parentRel = breadcrumbs.slice(0, -1).join('/');
                    setBrowseRel(parentRel);
                  }}
                  className="flex w-full items-center gap-2.5 border-b border-[var(--border)] py-2.5 text-left text-xs text-[var(--secondary)] active:text-[var(--accent)]"
                >
                  <CornerLeftUp className="h-3.5 w-3.5 shrink-0" />
                  <span>返回上一级</span>
                </button>
              )}

              {dirLoading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--secondary)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                  <span>读取目录…</span>
                </div>
              ) : dirError ? (
                <div
                  className="my-4 rounded-xl px-3 py-2.5 text-xs"
                  style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                >
                  {dirError}
                </div>
              ) : filteredSubdirs.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--secondary)]">
                  {query.trim()
                    ? '当前目录下没有匹配的文件夹'
                    : '该目录下没有子文件夹，可直接选定当前目录'}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {filteredSubdirs.map((entry) => {
                    const entryFull = joinBrowsePath(cleanRoot, entry.path);
                    const isSelected = selectedNorm === entryFull;
                    return (
                      <div key={entry.path} className="flex items-center gap-2 py-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            setQuery('');
                            setBrowseRel(entry.path);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left active:opacity-70"
                        >
                          <Folder className="h-4 w-4 shrink-0 text-[var(--warm)]" />
                          <span className="truncate font-mono text-[13px] font-medium text-[var(--primary)]">
                            {entry.name}
                          </span>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelect(entryFull);
                            onClose();
                          }}
                          className="h-7 shrink-0 rounded-full bg-[var(--accent-soft)] px-2.5 text-[11px] font-medium text-[var(--accent)] active:opacity-75"
                        >
                          选定
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Sticky Current-Directory Confirm Footer */}
            {cleanRoot && (
              <div className="border-t border-[var(--border)] bg-[var(--theme)]/85 px-4 py-3 pb-safe">
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <span className="font-head truncate text-sm font-bold text-[var(--primary)]">
                    {getPathBasename(currentBrowseFullPath) || '/'}
                  </span>
                  <span className="truncate font-mono text-[10.5px] text-[var(--secondary)]">
                    {currentBrowseShort}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSelect(currentBrowseFullPath);
                    onClose();
                  }}
                  className="touch-target flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-sm font-medium text-[var(--entry)] active:opacity-85"
                >
                  <Check className="h-4 w-4" />
                  <span>选定当前目录</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
