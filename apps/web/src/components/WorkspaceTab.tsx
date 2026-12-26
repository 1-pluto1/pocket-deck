import type { FileEntry, GitStatusResponse, HerdrStatus, ServerInfo, Snippet } from '@pocket-deck/shared';
import { ChevronDown, FolderGit2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAndroidBack } from '../lib/android-bridge';
import type { PocketDeckApi } from '../lib/api';
import { getParentRelDir } from '../lib/file-ref';
import {
  buildWorkspaceSuggestions,
  getPathBasename,
  isStaleWorkspacePath,
  loadRecentWorkspaces,
  pruneStaleRecentWorkspaces,
  recordRecentWorkspace,
  removeRecentWorkspace,
  shortenPathForDisplay,
} from '../lib/workspace-picker';
import { DirectoryPickerSheet } from './DirectoryPicker';
import {
  loadCodeFontSize,
  loadCodeWrap,
  type PreviewFile,
  saveCodeFontSize,
  saveCodeWrap,
} from './workspace/diff-utils';
import { FileBrowserView } from './workspace/FileBrowserView';
import { FilePreviewView } from './workspace/FilePreviewView';
import { GitDiffReader, GitStatusList } from './workspace/GitDiffView';
import { type SnippetResultEntry, SnippetsView } from './workspace/SnippetsView';

export interface PendingWorkspaceFileOpen {
  id: number;
  cwd: string;
  file: PreviewFile;
  returnToChat?: boolean;
}

interface WorkspaceTabProps {
  api: PocketDeckApi;
  serverInfo: ServerInfo | null;
  herdrStatus?: HerdrStatus | null;
  activeCwd: string;
  visible?: boolean;
  pendingFileOpen?: PendingWorkspaceFileOpen | null;
  onConsumePendingFileOpen?: () => void;
  onReturnToChat?: () => void;
  onOpenFileRef?: (filePath: string, preferredCwd?: string) => void;
  onChangeCwd: (cwd: string) => void;
  onAskAgent?: (promptDraft: string) => void;
  onDetailModeChange?: (inDetail: boolean) => void;
}

type SubTab = 'git' | 'files' | 'snippets';

export function WorkspaceTab({
  api,
  serverInfo,
  herdrStatus,
  activeCwd,
  visible = true,
  pendingFileOpen,
  onConsumePendingFileOpen,
  onReturnToChat,
  onOpenFileRef,
  onChangeCwd,
  onAskAgent,
  onDetailModeChange,
}: WorkspaceTabProps) {
  const [subTab, setSubTab] = useState<SubTab>('git');

  // Shared reader display preferences (code defaults to horizontal scroll; docs wrap cleanly)
  const [codeFontSize, setCodeFontSize] = useState<number>(() => loadCodeFontSize());
  const [codeWrap, setCodeWrap] = useState<boolean>(() => loadCodeWrap());
  const [docWrap, setDocWrap] = useState<boolean>(true);
  const [renderMd, setRenderMd] = useState<boolean>(true);

  const updateFontSize = (delta: number) => {
    setCodeFontSize((cur) => {
      const next = Math.max(11, Math.min(17, cur + delta));
      saveCodeFontSize(next);
      return next;
    });
  };

  const toggleWrap = () => {
    setCodeWrap((cur) => {
      const next = !cur;
      saveCodeWrap(next);
      return next;
    });
  };

  // Git state
  const [gitStatus, setGitStatus] = useState<GitStatusResponse | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState<string | null>(null);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState<string>('');
  const [diffLoading, setDiffLoading] = useState(false);

  // Files state
  const [relPath, setRelPath] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [fileQuery, setFileQuery] = useState('');
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<PreviewFile | null>(null);
  const [returnToChatOnClose, setReturnToChatOnClose] = useState(false);

  // Snippets state (persisted across sub-tab switches)
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [snippetsLoading, setSnippetsLoading] = useState(false);
  const [snippetResults, setSnippetResults] = useState<Record<string, SnippetResultEntry>>({});
  const [dirPickerOpen, setDirPickerOpen] = useState(false);
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>(() => loadRecentWorkspaces());

  const workspaceValidationCtx = useMemo(
    () => ({
      defaultCwd: serverInfo?.defaultCwd,
      allowedRoot: serverInfo?.allowedRoot,
      workspaces: serverInfo?.workspaces,
      agentCwds: (herdrStatus?.agents ?? []).map((a) => a.cwd),
    }),
    [serverInfo?.defaultCwd, serverInfo?.allowedRoot, serverInfo?.workspaces, herdrStatus?.agents],
  );

  useEffect(() => {
    if (!serverInfo) return;
    setRecentWorkspaces(pruneStaleRecentWorkspaces(workspaceValidationCtx));
  }, [serverInfo, workspaceValidationCtx]);

  const cwd =
    activeCwd && !isStaleWorkspacePath(activeCwd, workspaceValidationCtx)
      ? activeCwd
      : herdrStatus?.agents?.[0]?.cwd || serverInfo?.defaultCwd || '';

  const workspaceSuggestions = useMemo(
    () =>
      buildWorkspaceSuggestions({
        activeCwd: cwd,
        defaultCwd: serverInfo?.defaultCwd,
        workspaces: serverInfo?.workspaces,
        agentCwds: (herdrStatus?.agents ?? []).map((a) => a.cwd),
        recentCwds: recentWorkspaces,
      }),
    [cwd, serverInfo?.defaultCwd, serverInfo?.workspaces, herdrStatus?.agents, recentWorkspaces],
  );

  const fallbackIfMissingDir = useCallback(
    (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/does not exist|enoent|not a directory|outside allowed/i.test(msg)) {
        return false;
      }
      const fallback = herdrStatus?.agents?.[0]?.cwd || serverInfo?.defaultCwd || '';
      if (cwd && fallback && fallback !== cwd) {
        setRecentWorkspaces(removeRecentWorkspace(cwd));
        onChangeCwd(fallback);
        return true;
      }
      return false;
    },
    [cwd, herdrStatus?.agents, serverInfo?.defaultCwd, onChangeCwd],
  );

  const loadGit = useCallback(async () => {
    if (!cwd) return;
    setGitLoading(true);
    setGitError(null);
    try {
      const status = await api.getGitStatus(cwd);
      setGitStatus(status);
      if (status.files.length === 0) {
        setSelectedDiffFile(null);
        setDiffText('');
      }
    } catch (err) {
      if (fallbackIfMissingDir(err)) return;
      setGitError(err instanceof Error ? err.message : '无法加载 Git 状态');
    } finally {
      setGitLoading(false);
    }
  }, [api, cwd, fallbackIfMissingDir]);

  const openFileDiff = useCallback(
    async (filePath?: string) => {
      /* v8 ignore next */
      if (!cwd) return;
      setSelectedDiffFile(filePath ?? '__ALL__');
      setDiffLoading(true);
      setDiffText('');
      try {
        const res = await api.getGitDiff(cwd, filePath);
        setDiffText(res.diff);
      } catch (err) {
        setDiffText(err instanceof Error ? err.message : '加载 Diff 失败');
      } finally {
        setDiffLoading(false);
      }
    },
    [api, cwd],
  );

  const closeDiff = useCallback(() => {
    setSelectedDiffFile(null);
    setDiffText('');
  }, []);

  const loadDir = useCallback(
    async (nextRel: string) => {
      if (!cwd) return;
      setFilesLoading(true);
      setFilesError(null);
      try {
        const res = await api.listFiles(cwd, nextRel);
        const sorted = [...res.entries].sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        setRelPath(res.rel);
        setEntries(sorted);
        setFileQuery('');
        setPreviewFile(null);
      } catch (err) {
        if (!nextRel && fallbackIfMissingDir(err)) return;
        setFilesError(err instanceof Error ? err.message : '读取目录失败');
      } finally {
        setFilesLoading(false);
      }
    },
    [api, cwd, fallbackIfMissingDir],
  );

  const openFile = async (entry: FileEntry) => {
    /* v8 ignore next */
    if (!cwd) return;
    if (entry.isDir) {
      await loadDir(entry.path);
      return;
    }
    setFilesLoading(true);
    setFilesError(null);
    try {
      const data = await api.getFileContent(cwd, entry.path);
      setReturnToChatOnClose(false);
      setPreviewFile({
        rel: entry.path,
        mimeType: data.mimeType,
        isBinary: data.isBinary,
        sizeBytes: data.sizeBytes,
        content: data.content,
        rawUrl: api.getRawFileUrl(cwd, entry.path, data.rawUrl),
      });
    } catch (err) {
      setFilesError(err instanceof Error ? err.message : '预览文件失败');
    } finally {
      setFilesLoading(false);
    }
  };

  const loadSnippets = useCallback(async () => {
    setSnippetsLoading(true);
    try {
      const list = await api.listSnippets();
      setSnippets(list);
    } catch {
      // ignore
    } finally {
      setSnippetsLoading(false);
    }
  }, [api]);

  const prevCwdRef = useRef(cwd);
  const prevApiRef = useRef(api);
  const previewFileRef = useRef(previewFile);
  previewFileRef.current = previewFile;
  const relPathRef = useRef(relPath);
  relPathRef.current = relPath;
  const wasVisibleRef = useRef(visible);

  // Reset stale workspace sub-view state whenever cwd or api changes externally
  useEffect(() => {
    const cwdChanged = prevCwdRef.current !== cwd;
    const apiChanged = prevApiRef.current !== api;
    if (!cwdChanged && !apiChanged) return;
    prevCwdRef.current = cwd;
    prevApiRef.current = api;
    setRelPath('');
    relPathRef.current = '';
    setFileQuery('');
    setPreviewFile(null);
    previewFileRef.current = null;
    setReturnToChatOnClose(false);
    setSelectedDiffFile(null);
    setDiffText('');
    setGitStatus(null);
    setEntries([]);
    setGitError(null);
    setFilesError(null);
    if (apiChanged) {
      setSnippets([]);
      setSnippetResults({});
    }
  }, [cwd, api]);

  // Open a specific file jumped to from a chat `file://#L` chip
  useEffect(() => {
    if (!pendingFileOpen) return;
    const parentRel = getParentRelDir(pendingFileOpen.file.rel);
    setSubTab('files');
    setRelPath(parentRel);
    relPathRef.current = parentRel;
    setFileQuery('');
    setFilesError(null);
    setPreviewFile(pendingFileOpen.file);
    previewFileRef.current = pendingFileOpen.file;
    setReturnToChatOnClose(Boolean(pendingFileOpen.returnToChat));
    onConsumePendingFileOpen?.();
  }, [pendingFileOpen, onConsumePendingFileOpen]);

  // Clear one-shot return-to-chat flag if user navigates away from WorkspaceTab via another route
  useEffect(() => {
    if (wasVisibleRef.current && !visible && returnToChatOnClose) {
      setReturnToChatOnClose(false);
    }
    wasVisibleRef.current = visible;
  }, [visible, returnToChatOnClose]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload only on visibility/subTab/cwd/api changes; omit load callbacks to avoid refetching on herdr polls
  useEffect(() => {
    if (!visible) return;
    if (subTab === 'git') {
      void loadGit();
    } else if (subTab === 'files') {
      // Returning to WorkspaceTab with unchanged cwd/api while a file preview is open must NOT wipe previewFile
      if (!previewFileRef.current && !pendingFileOpen) {
        void loadDir(relPathRef.current);
      }
    } else {
      void loadSnippets();
    }
  }, [visible, subTab, cwd, api]);

  const closePreviewFile = useCallback(() => {
    setPreviewFile(null);
    previewFileRef.current = null;
    if (returnToChatOnClose) {
      setReturnToChatOnClose(false);
      onReturnToChat?.();
    }
  }, [returnToChatOnClose, onReturnToChat]);

  const handleAskAgentFromPreview = useMemo(() => {
    if (!onAskAgent) return undefined;
    return (draft: string) => {
      setReturnToChatOnClose(false);
      onAskAgent(draft);
    };
  }, [onAskAgent]);

  const handleOpenFileRefFromPreview = useMemo(() => {
    if (!onOpenFileRef) return undefined;
    return (filePath: string) => onOpenFileRef(filePath, cwd);
  }, [onOpenFileRef, cwd]);

  const switchCwd = (nextCwd: string) => {
    onChangeCwd(nextCwd);
    setRelPath('');
    relPathRef.current = '';
    setFileQuery('');
    setPreviewFile(null);
    previewFileRef.current = null;
    setSelectedDiffFile(null);
    setDiffText('');
    setGitStatus(null);
  };

  const inReaderDetail = Boolean(
    (subTab === 'files' && previewFile) || (subTab === 'git' && selectedDiffFile),
  );
  useEffect(() => {
    onDetailModeChange?.(inReaderDetail);
  }, [inReaderDetail, onDetailModeChange]);

  // Android back gesture: only active when WorkspaceTab is visible (and directory sheet is closed)
  useAndroidBack(visible && !dirPickerOpen && Boolean(subTab === 'files' && relPath && !previewFile), () => {
    const segs = relPath.split('/').filter(Boolean);
    void loadDir(segs.slice(0, -1).join('/'));
  });
  useAndroidBack(visible && !dirPickerOpen && Boolean(subTab === 'files' && previewFile), closePreviewFile);
  useAndroidBack(visible && !dirPickerOpen && Boolean(subTab === 'git' && selectedDiffFile), closeDiff);

  // Full-height file reader view
  if (subTab === 'files' && previewFile) {
    return (
      <FilePreviewView
        file={previewFile}
        cwd={cwd}
        codeFontSize={codeFontSize}
        codeWrap={codeWrap}
        docWrap={docWrap}
        renderMd={renderMd}
        onClose={closePreviewFile}
        onToggleRenderMd={() => setRenderMd((v) => !v)}
        onToggleCodeWrap={toggleWrap}
        onToggleDocWrap={() => setDocWrap((v) => !v)}
        onUpdateFontSize={updateFontSize}
        onAskAgent={handleAskAgentFromPreview}
        onOpenFileRef={handleOpenFileRefFromPreview}
      />
    );
  }

  // Full-height git diff reader view
  if (subTab === 'git' && selectedDiffFile) {
    return (
      <GitDiffReader
        cwd={cwd}
        gitStatus={gitStatus}
        selectedDiffFile={selectedDiffFile}
        diffText={diffText}
        diffLoading={diffLoading}
        codeFontSize={codeFontSize}
        codeWrap={codeWrap}
        onClose={closeDiff}
        onSelectFileDiff={(filePath) => void openFileDiff(filePath)}
        onToggleWrap={toggleWrap}
        onUpdateFontSize={updateFontSize}
        onAskAgent={onAskAgent}
      />
    );
  }

  // Browse view (Git changed files / File tree / Snippets)
  return (
    <div className="flex h-full flex-col bg-transparent">
      {/* Single-Row Compact Tabs + Directory Picker */}
      <div className="pd-bar flex items-center gap-1.5 border-b px-3 py-2 sm:px-4">
        <div className="pd-pill-group shrink-0 !p-0.5">
          {[
            { id: 'git' as const, label: 'Diff' },
            { id: 'files' as const, label: '文件' },
            { id: 'snippets' as const, label: '命令' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`pd-pill-tab whitespace-nowrap !px-2.5 !py-1 !text-[11.5px] ${subTab === tab.id ? 'is-active' : ''}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setDirPickerOpen(true)}
          className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--entry)] px-2.5 text-left transition active:border-[var(--accent)] active:bg-[var(--accent-soft)]/30"
          aria-label="切换项目目录"
          title={shortenPathForDisplay(cwd)}
        >
          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="font-head min-w-0 flex-1 truncate text-[12.5px] font-bold text-[var(--primary)]">
            {getPathBasename(cwd) || '选择目录'}
          </span>
          <span className="hidden max-w-[45%] min-w-0 truncate font-mono text-[11px] text-[var(--secondary)] sm:inline">
            {shortenPathForDisplay(cwd)}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--secondary)]" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (subTab === 'git') void loadGit();
            else if (subTab === 'files') void loadDir(relPath);
            else void loadSnippets();
          }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
          aria-label="刷新"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Content */}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-4 pb-8">
        <div className="mx-auto max-w-2xl">
          {subTab === 'git' && (
            <GitStatusList
              cwd={cwd}
              gitStatus={gitStatus}
              gitLoading={gitLoading}
              gitError={gitError}
              onOpenFileDiff={(filePath) => void openFileDiff(filePath)}
              onAskAgent={onAskAgent}
            />
          )}

          {subTab === 'files' && (
            <FileBrowserView
              relPath={relPath}
              entries={entries}
              fileQuery={fileQuery}
              loading={filesLoading}
              error={filesError}
              onFileQueryChange={setFileQuery}
              onLoadDir={(nextRel) => void loadDir(nextRel)}
              onOpenFile={(entry) => void openFile(entry)}
            />
          )}

          {subTab === 'snippets' && (
            <SnippetsView
              api={api}
              cwd={cwd}
              snippets={snippets}
              loading={snippetsLoading}
              results={snippetResults}
              onSnippetsChange={setSnippets}
              onResultsChange={setSnippetResults}
            />
          )}
        </div>
      </div>
      {/* Sketch-Paper Directory Picker Bottom Sheet */}
      <DirectoryPickerSheet
        api={api}
        open={dirPickerOpen}
        visible={visible}
        value={cwd}
        browseRoot={serverInfo?.allowedRoot || serverInfo?.defaultCwd || ''}
        suggestions={workspaceSuggestions}
        onSelect={(nextPath) => {
          setRecentWorkspaces(recordRecentWorkspace(nextPath));
          switchCwd(nextPath);
        }}
        onClose={() => setDirPickerOpen(false)}
      />
    </div>
  );
}
