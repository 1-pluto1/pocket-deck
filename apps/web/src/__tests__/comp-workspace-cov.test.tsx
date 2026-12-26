import type { FileEntry, GitStatusResponse, HerdrStatus, ServerInfo, Snippet } from '@pocket-deck/shared';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceTab } from '../components/WorkspaceTab';
import {
  CODE_FONT_KEY,
  CODE_WRAP_KEY,
  formatBytes,
  loadCodeFontSize,
  loadCodeWrap,
  parseUnifiedDiff,
  saveCodeFontSize,
  saveCodeWrap,
} from '../components/workspace/diff-utils';
import { FileBrowserView } from '../components/workspace/FileBrowserView';
import { FilePreviewView } from '../components/workspace/FilePreviewView';
import { GitDiffReader, GitStatusList } from '../components/workspace/GitDiffView';
import { isPdfPreviewFile, PdfPreviewView } from '../components/workspace/PdfPreviewView';
import { type SnippetResultEntry, SnippetsView } from '../components/workspace/SnippetsView';
import { __resetBackBridgeForTests } from '../lib/android-bridge';
import { PocketDeckApi } from '../lib/api';

const pdfMockState = vi.hoisted(() => ({
  getDocument: vi.fn(),
  GlobalWorkerOptions: { workerSrc: '' },
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: pdfMockState.GlobalWorkerOptions,
  getDocument: pdfMockState.getDocument,
}));

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/mock/pdf.worker.min.mjs',
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

function mount(node: React.ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return host;
}

async function flushAsync(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

function makeTouchEvent(
  type: string,
  touches: Array<{ x: number; y: number }>,
  changed?: Array<{ x: number; y: number }>,
) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const toList = (pts: Array<{ x: number; y: number }>) =>
    pts.map((p) => ({ clientX: p.x, clientY: p.y })) as unknown as Touch[];
  Object.defineProperty(ev, 'touches', { value: toList(touches) });
  Object.defineProperty(ev, 'changedTouches', { value: toList(changed ?? touches) });
  return ev;
}

function makeServerInfo(overrides: Partial<ServerInfo> = {}): ServerInfo {
  return {
    name: 'dev-host',
    version: '0.3.2',
    hostname: 'dev-host',
    platform: 'linux',
    defaultCwd: '/workspace/app',
    allowedRoot: '/workspace',
    workspaces: ['/workspace/app', '/workspace/other'],
    engines: ['claude', 'codex', 'agy'],
    ...overrides,
  } as unknown as ServerInfo;
}

function makeHerdrStatus(cwd = '/workspace/app'): HerdrStatus {
  return {
    available: true,
    agents: [
      {
        paneId: 'w1:p1',
        windowIndex: 1,
        paneIndex: 1,
        title: 'codex',
        engine: 'codex',
        cwd,
        agentStatus: 'working',
      },
    ],
    panes: [],
  } as unknown as HerdrStatus;
}

const SAMPLE_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,3 +10,3 @@ export function foo() {',
  ' const keep = 1;',
  '-const oldVal = 2;',
  '+const newVal = 3;',
  '+',
  '@@ malformed hunk header',
  'untracked context line',
].join('\n');

describe('Workspace coverage: diff-utils', () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('loads/saves font size & wrap preferences with fallback and error guards', () => {
    expect(saveCodeFontSize(14)).toBeUndefined();
    expect(loadCodeFontSize()).toBe(14);
    window.localStorage.setItem(CODE_FONT_KEY, '99');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    expect(loadCodeFontSize()).toBe(12);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    expect(loadCodeFontSize()).toBe(13);

    saveCodeWrap(true);
    expect(loadCodeWrap()).toBe(true);
    saveCodeWrap(false);
    expect(loadCodeWrap()).toBe(false);
    expect(window.localStorage.getItem(CODE_WRAP_KEY)).toBe('0');

    // localStorage throwing
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadCodeFontSize()).toBe(13);
    expect(loadCodeWrap()).toBe(false);
    expect(() => saveCodeFontSize(15)).not.toThrow();
    expect(() => saveCodeWrap(true)).not.toThrow();
  });

  it('formats byte sizes and parses unified diffs including malformed headers', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.00 MB');

    const rows = parseUnifiedDiff(SAMPLE_DIFF);
    expect(rows.some((r) => r.kind === 'meta')).toBe(true);
    expect(rows.some((r) => r.kind === 'hunk')).toBe(true);
    expect(rows.some((r) => r.kind === 'add' && r.newNo === 11)).toBe(true);
    expect(rows.some((r) => r.kind === 'del' && r.oldNo === 11)).toBe(true);
    expect(rows.some((r) => r.kind === 'ctx' && r.oldNo === 10 && r.newNo === 10)).toBe(true);

    // No hunk header -> add/del/ctx have null line numbers
    const rawRows = parseUnifiedDiff('+only add\n-only del\n plain');
    expect(rawRows[0]).toEqual({ kind: 'add', oldNo: null, newNo: null, text: '+only add' });
    expect(rawRows[1]).toEqual({ kind: 'del', oldNo: null, newNo: null, text: '-only del' });
    expect(rawRows[2]).toEqual({ kind: 'ctx', oldNo: null, newNo: null, text: ' plain' });
  });
});

describe('Workspace coverage: FileBrowserView & SnippetsView', () => {
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.restoreAllMocks();
  });

  it('covers FileBrowserView breadcrumbs, filter input, error, loading, parent dir, and file icons', () => {
    const entries: FileEntry[] = [
      { name: 'src', path: 'a/b/src', isDir: true, sizeBytes: 0, mtimeMs: 0 },
      { name: 'logo.png', path: 'a/b/logo.png', isDir: false, sizeBytes: 1200, mtimeMs: 0 },
      { name: 'index.ts', path: 'a/b/index.ts', isDir: false, sizeBytes: 400, mtimeMs: 0 },
      { name: 'archive.bin', path: 'a/b/archive.bin', isDir: false, sizeBytes: 900, mtimeMs: 0 },
      ...Array.from({ length: 8 }, (_, i) => ({
        name: `file-${i}.md`,
        path: `a/b/file-${i}.md`,
        isDir: false,
        sizeBytes: 100,
        mtimeMs: 0,
      })),
    ];
    const onLoadDir = vi.fn();
    const onOpenFile = vi.fn();
    const onFileQueryChange = vi.fn();

    const host = mount(
      createElement(FileBrowserView, {
        relPath: 'a/b',
        entries,
        fileQuery: '',
        loading: false,
        error: 'oops',
        onFileQueryChange,
        onLoadDir,
        onOpenFile,
      }),
    );

    expect(host.textContent).toContain('oops');
    // Breadcrumbs: 根目录, a, b
    const clickBtn = (txt: string) => {
      const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === txt)!;
      act(() => btn.click());
    };
    clickBtn('根目录');
    expect(onLoadDir).toHaveBeenCalledWith('');
    clickBtn('a');
    expect(onLoadDir).toHaveBeenCalledWith('a');
    clickBtn('..');
    expect(onLoadDir).toHaveBeenCalledWith('a');

    // Click an entry
    const imgBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('logo.png'),
    )!;
    act(() => imgBtn.click());
    expect(onOpenFile).toHaveBeenCalledWith(entries[1]);

    // Filter input
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'logo');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onFileQueryChange).toHaveBeenCalledWith('logo');

    // Filtered view + loading view
    const filteredHost = mount(
      createElement(FileBrowserView, {
        relPath: '',
        entries,
        fileQuery: 'logo',
        loading: false,
        error: null,
        onFileQueryChange,
        onLoadDir,
        onOpenFile,
      }),
    );
    expect(filteredHost.textContent).toContain('logo.png');
    expect(filteredHost.textContent).not.toContain('archive.bin');

    const loadingHost = mount(
      createElement(FileBrowserView, {
        relPath: '',
        entries: [],
        fileQuery: '',
        loading: true,
        error: null,
        onFileQueryChange,
        onLoadDir,
        onOpenFile,
      }),
    );
    expect(loadingHost.textContent).toContain('读取中');
  });

  it('covers SnippetsView loading, add/cancel/empty-submit/fail, run success/Error/non-Error, toggle result, delete success/fail', async () => {
    const snippets: Snippet[] = [
      { id: 's1', name: 'Status', command: 'git status', category: 'Git' },
      { id: 's2', name: 'NoCat', command: 'ls', category: '' },
    ];
    let currentSnippets = [...snippets];
    let currentResults: Record<string, SnippetResultEntry> = {
      s2: {
        result: { exitCode: undefined as unknown as number, stdout: '', stderr: '', durationMs: 5 },
        open: true,
      },
    };
    const api = {
      runSnippet: vi
        .fn()
        .mockResolvedValueOnce({ exitCode: 0, stdout: 'clean', stderr: '', durationMs: 12 })
        .mockRejectedValueOnce(new Error('run boom'))
        .mockRejectedValueOnce('plain boom'),
      createSnippet: vi
        .fn()
        .mockResolvedValueOnce({ id: 's3', name: 'Test', command: 'pnpm test', category: 'Custom' })
        .mockRejectedValueOnce(new Error('create fail')),
      deleteSnippet: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('del fail')),
    } as unknown as PocketDeckApi;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const render = (loading = false) => {
      act(() => {
        root.render(
          createElement(SnippetsView, {
            api,
            cwd: '',
            snippets: currentSnippets,
            loading,
            results: currentResults,
            onSnippetsChange: (updater) => {
              currentSnippets = typeof updater === 'function' ? updater(currentSnippets) : updater;
              render(loading);
            },
            onResultsChange: (updater) => {
              currentResults = typeof updater === 'function' ? updater(currentResults) : updater;
              render(loading);
            },
          }),
        );
      });
    };
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    // Empty loading state
    currentSnippets = [];
    render(true);
    expect(host.textContent).toContain('加载中');

    // Populated state
    currentSnippets = [...snippets];
    render(false);
    expect(host.textContent).toContain('(无输出)');
    expect(host.textContent).toContain('exit ?');

    // Toggle open/close on s2 result
    const resToggle = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('exit ?'),
    )!;
    act(() => resToggle.click());
    expect(currentResults.s2!.open).toBe(false);
    act(() => resToggle.click());
    expect(currentResults.s2!.open).toBe(true);

    // Run s1: success, Error catch, non-Error catch
    const getRunBtn = () =>
      Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === '运行')!;
    await act(async () => {
      getRunBtn().click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('clean');
    await act(async () => {
      getRunBtn().click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('run boom');
    await act(async () => {
      getRunBtn().click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('执行失败');

    // Open add form, cancel, reopen, empty submit guard, create success with blank category, create fail
    const setVal = (el: HTMLInputElement, v: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const addBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('新增'))!;
    act(() => addBtn.click());
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '取消')!
        .click(),
    );
    act(() => addBtn.click());

    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(api.createSnippet).not.toHaveBeenCalled();

    const inputs = host.querySelectorAll('form input');
    act(() => {
      setVal(inputs[0] as HTMLInputElement, 'Test');
      setVal(inputs[1] as HTMLInputElement, '   ');
      setVal(inputs[2] as HTMLInputElement, 'pnpm test');
    });
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(api.createSnippet).toHaveBeenCalledWith({
      name: 'Test',
      command: 'pnpm test',
      category: 'Custom',
    });

    // Trigger create failure catch
    act(() => addBtn.click());
    const inputs2 = host.querySelectorAll('form input');
    act(() => {
      setVal(inputs2[0] as HTMLInputElement, 'Fail');
      setVal(inputs2[2] as HTMLInputElement, 'bad');
    });
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    // Delete success & delete failure
    const delBtns = host.querySelectorAll<HTMLButtonElement>('button[aria-label="删除"]');
    await act(async () => {
      delBtns[0]!.click();
      await Promise.resolve();
    });
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('button[aria-label="删除"]')[0]!.click();
      await Promise.resolve();
    });
  });
});

describe('Workspace coverage: GitDiffView', () => {
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('covers GitStatusList loading, error, non-repo, clean repo, ahead/behind, and dirty files', () => {
    const onOpenFileDiff = vi.fn();
    const onAskAgent = vi.fn();

    const loadingHost = mount(
      createElement(GitStatusList, {
        cwd: '/workspace/app',
        gitStatus: null,
        gitLoading: true,
        gitError: 'git fail',
        onOpenFileDiff,
      }),
    );
    expect(loadingHost.textContent).toContain('加载中');
    expect(loadingHost.textContent).toContain('git fail');

    const nonRepo = mount(
      createElement(GitStatusList, {
        cwd: '/workspace/app',
        gitStatus: { cwd: '/workspace/app', isGitRepo: false, branch: '', files: [] },
        gitLoading: false,
        gitError: null,
        onOpenFileDiff,
      }),
    );
    expect(nonRepo.textContent).toContain('不是 Git 仓库');

    const cleanRepo = mount(
      createElement(GitStatusList, {
        cwd: '/workspace/app',
        gitStatus: { cwd: '/workspace/app', isGitRepo: true, branch: '', files: [] },
        gitLoading: false,
        gitError: null,
        onOpenFileDiff,
      }),
    );
    expect(cleanRepo.textContent).toContain('HEAD');
    expect(cleanRepo.textContent).toContain('工作区干净');

    const dirtyStatus: GitStatusResponse = {
      cwd: '/workspace/app',
      isGitRepo: true,
      branch: 'main',
      ahead: 2,
      behind: 1,
      files: [
        { path: 'src/add.ts', status: 'A', staged: true, additions: 5, deletions: 0 },
        { path: 'src/del.ts', status: 'D', staged: false, deletions: 3 },
        { path: 'src/mod.ts', status: 'M', staged: false },
      ],
    };
    const dirtyHost = mount(
      createElement(GitStatusList, {
        cwd: '/workspace/app',
        gitStatus: dirtyStatus,
        gitLoading: false,
        gitError: null,
        onOpenFileDiff,
        onAskAgent,
      }),
    );
    expect(dirtyHost.textContent).toContain('↑2 ↓1');
    act(() =>
      Array.from(dirtyHost.querySelectorAll('button'))
        .find((b) => b.textContent === 'AI 审查')!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalled();
    act(() =>
      Array.from(dirtyHost.querySelectorAll('button'))
        .find((b) => b.textContent === '查看全部')!
        .click(),
    );
    expect(onOpenFileDiff).toHaveBeenCalledWith(undefined);
    act(() =>
      Array.from(dirtyHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('src/add.ts'))!
        .click(),
    );
    expect(onOpenFileDiff).toHaveBeenCalledWith('src/add.ts');
  });

  it('covers GitDiffReader loading, empty, multi-file nav, wrap/font, row selection, and Ask Agent', () => {
    const gitStatus: GitStatusResponse = {
      cwd: '/workspace/app',
      isGitRepo: true,
      branch: 'main',
      files: [
        { path: 'src/a.ts', status: 'M', staged: false },
        { path: 'src/b.ts', status: 'M', staged: false },
      ],
    };
    const onClose = vi.fn();
    const onSelectFileDiff = vi.fn();
    const onToggleWrap = vi.fn();
    const onUpdateFontSize = vi.fn();
    const onAskAgent = vi.fn();

    const loadingHost = mount(
      createElement(GitDiffReader, {
        cwd: '/workspace/app',
        gitStatus,
        selectedDiffFile: '__ALL__',
        diffText: '',
        diffLoading: true,
        codeFontSize: 13,
        codeWrap: false,
        onClose,
        onSelectFileDiff,
        onToggleWrap,
        onUpdateFontSize,
        onAskAgent,
      }),
    );
    expect(loadingHost.textContent).toContain('加载 Diff');
    act(() =>
      Array.from(loadingHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('问 Agent'))!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalledWith(expect.stringContaining('/workspace/app'));

    const emptyHost = mount(
      createElement(GitDiffReader, {
        cwd: '/workspace/app',
        gitStatus: null,
        selectedDiffFile: 'src/b.ts',
        diffText: '',
        diffLoading: false,
        codeFontSize: 12,
        codeWrap: true,
        onClose,
        onSelectFileDiff,
        onToggleWrap,
        onUpdateFontSize,
      }),
    );
    expect(emptyHost.textContent).toContain('无 Diff 输出');
    expect(emptyHost.textContent).toContain('换行');

    // Full diff on src/a.ts with navigation, wrap, font, row select/deselect/send
    const host = mount(
      createElement(GitDiffReader, {
        cwd: '/workspace/app',
        gitStatus,
        selectedDiffFile: 'src/a.ts',
        diffText: SAMPLE_DIFF,
        diffLoading: false,
        codeFontSize: 13,
        codeWrap: false,
        onClose,
        onSelectFileDiff,
        onToggleWrap,
        onUpdateFontSize,
        onAskAgent,
      }),
    );
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="下一个文件"]')!.click());
    expect(onSelectFileDiff).toHaveBeenCalledWith('src/b.ts');
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="切换自动换行"]')!.click());
    expect(onToggleWrap).toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="缩小字号"]')!.click());
    expect(onUpdateFontSize).toHaveBeenCalledWith(-1);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="放大字号"]')!.click());
    expect(onUpdateFontSize).toHaveBeenCalledWith(1);
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('问 Agent'))!
        .click(),
    );

    // Click meta row (not selectable), then click add row, cancel, re-click, send to Agent
    const rows = host.querySelectorAll<HTMLDivElement>('div.flex.items-start');
    act(() => rows[0]!.click());
    const addRow = Array.from(rows).find((r) => r.textContent?.includes('+const newVal = 3;'))!;
    act(() => addRow.click());
    expect(host.textContent).toContain('发给 Agent');
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '取消')!
        .click(),
    );
    act(() => addRow.click());
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('发给 Agent'))!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalledWith(expect.stringContaining('+const newVal = 3;'));

    // Also test prev button enabled when on src/b.ts + __ALL__ row bar with no lineNo
    const hostB = mount(
      createElement(GitDiffReader, {
        cwd: '/workspace/app',
        gitStatus,
        selectedDiffFile: 'src/b.ts',
        diffText: '+no-line',
        diffLoading: false,
        codeFontSize: 13,
        codeWrap: true,
        onClose,
        onSelectFileDiff,
        onToggleWrap,
        onUpdateFontSize,
        onAskAgent,
      }),
    );
    act(() => hostB.querySelector<HTMLButtonElement>('button[aria-label="上一个文件"]')!.click());
    expect(onSelectFileDiff).toHaveBeenCalledWith('src/a.ts');
    const hostAll = mount(
      createElement(GitDiffReader, {
        cwd: '/workspace/app',
        gitStatus,
        selectedDiffFile: '__ALL__',
        diffText: '+no-line\n',
        diffLoading: false,
        codeFontSize: 13,
        codeWrap: true,
        onClose,
        onSelectFileDiff,
        onToggleWrap,
        onUpdateFontSize,
        onAskAgent,
      }),
    );
    const noLineAdd = Array.from(hostAll.querySelectorAll<HTMLDivElement>('div.flex.items-start')).find((r) =>
      r.textContent?.includes('+no-line'),
    )!;
    act(() => noLineAdd.click());
    act(() =>
      Array.from(hostAll.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('发给 Agent'))!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalledWith(expect.stringContaining('当前仓库 (/workspace/app)'));

    // Single-file with no line numbers + trailing slash title fallback + ahead/behind solo + row deselect
    const soloAheadHost = mount(
      createElement(GitStatusList, {
        cwd: '/workspace/app',
        gitStatus: { cwd: '/workspace/app', isGitRepo: true, branch: 'feat', ahead: 3, files: [] },
        gitLoading: false,
        gitError: null,
        onOpenFileDiff: vi.fn(),
      }),
    );
    expect(soloAheadHost.textContent).toContain('↑3 ↓0');
    const soloBehindHost = mount(
      createElement(GitStatusList, {
        cwd: '/workspace/app',
        gitStatus: { cwd: '/workspace/app', isGitRepo: true, branch: 'feat', behind: 2, files: [] },
        gitLoading: false,
        gitError: null,
        onOpenFileDiff: vi.fn(),
      }),
    );
    expect(soloBehindHost.textContent).toContain('↑0 ↓2');

    const hostSlash = mount(
      createElement(GitDiffReader, {
        cwd: '/workspace/app',
        gitStatus,
        selectedDiffFile: 'dir/',
        diffText: '+no-line\n',
        diffLoading: false,
        codeFontSize: 13,
        codeWrap: true,
        onClose,
        onSelectFileDiff,
        onToggleWrap,
        onUpdateFontSize,
        onAskAgent,
      }),
    );
    const slashRow = Array.from(hostSlash.querySelectorAll<HTMLDivElement>('div.flex.items-start')).find(
      (r) => r.textContent?.includes('+no-line'),
    )!;
    act(() => slashRow.click());
    act(() => slashRow.click());
    act(() => slashRow.click());
    act(() =>
      Array.from(hostSlash.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('发给 Agent'))!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalledWith(expect.stringContaining('`dir/`'));
  });
});

describe('Workspace coverage: FilePreviewView & PdfPreviewView', () => {
  beforeEach(() => {
    pdfMockState.getDocument.mockReset();
    pdfMockState.GlobalWorkerOptions.workerSrc = '';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(8),
      }),
    );
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('covers FilePreviewView image, binary, markdown toggle, code wrap/font/copy/load-more/ask-line, and PDF lazy view', async () => {
    const onToggleRenderMd = vi.fn();
    const onToggleCodeWrap = vi.fn();
    const onToggleDocWrap = vi.fn();
    const onUpdateFontSize = vi.fn();
    const onAskAgent = vi.fn();
    const onOpenFileRef = vi.fn();

    // Image
    const imgHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'pic.png',
          mimeType: 'image/png',
          isBinary: true,
          sizeBytes: 100,
          rawUrl: '/raw/pic.png',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: true,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );
    expect(imgHost.querySelector('img')?.getAttribute('src')).toBe('/raw/pic.png');

    // Binary
    const binHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'a.bin',
          mimeType: 'application/octet-stream',
          isBinary: true,
          sizeBytes: 512,
          rawUrl: '/raw/a.bin',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: true,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );
    expect(binHost.textContent).toContain('二进制文件');

    // Markdown rendered -> toggle raw -> focusLine raw -> toggle back with renderMd=false
    const mdHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'docs/README.md',
          mimeType: 'text/markdown',
          isBinary: false,
          sizeBytes: 50,
          content: '# Hi\nSee [a.ts](file:///workspace/app/a.ts#L1)',
          rawUrl: '/raw/md',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: true,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
        onOpenFileRef,
      }),
    );
    act(() =>
      Array.from(mdHost.querySelectorAll('button'))
        .find((b) => b.textContent === '源码')!
        .click(),
    );
    expect(onToggleRenderMd).toHaveBeenCalledTimes(1);

    const mdFocusHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'docs/NOTES.md',
          mimeType: 'text/markdown',
          isBinary: false,
          sizeBytes: 50,
          content: 'line1\nline2',
          rawUrl: '/raw/n',
          focusLine: 2,
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: false,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );
    // Toggle docWrap
    act(() => mdFocusHost.querySelector<HTMLButtonElement>('button[aria-label="切换自动换行"]')!.click());
    expect(onToggleDocWrap).toHaveBeenCalledTimes(1);
    // Toggle back to rendered markdown when forceRawForFocus && !renderMd
    act(() =>
      Array.from(mdFocusHost.querySelectorAll('button'))
        .find((b) => b.textContent === '排版')!
        .click(),
    );
    expect(onToggleRenderMd).toHaveBeenCalledTimes(2);

    // Code file > 400 lines: select line, deselect, ask without/with line, wrap, font, load more, copy + timer cleanup
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const longContent = Array.from({ length: 405 }, (_, i) => (i === 1 ? '' : `const x${i} = ${i};`)).join(
      '\n',
    );
    const codeHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'src/big.ts',
          mimeType: 'text/typescript',
          isBinary: false,
          sizeBytes: 1000,
          content: longContent,
          rawUrl: '/raw/big',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: false,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
        onAskAgent,
      }),
    );
    // Ask without selected line
    act(() =>
      Array.from(codeHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('问 Agent'))!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalledWith('请查看文件 `src/big.ts` (/workspace/app)：');
    // Click line 1 to select, ask, click again to deselect
    const line1 = codeHost.querySelector<HTMLElement>('[data-line-no="1"]')!;
    act(() => line1.click());
    act(() =>
      Array.from(codeHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('问 L1'))!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalledWith(expect.stringContaining('第 1 行'));
    act(() => line1.click());

    // Controls: wrap, font +/-, load more, show all, copy (double click clears prior timer)
    act(() => codeHost.querySelector<HTMLButtonElement>('button[aria-label="切换自动换行"]')!.click());
    expect(onToggleCodeWrap).toHaveBeenCalledTimes(1);
    act(() => codeHost.querySelector<HTMLButtonElement>('button[aria-label="缩小字号"]')!.click());
    act(() => codeHost.querySelector<HTMLButtonElement>('button[aria-label="放大字号"]')!.click());
    expect(onUpdateFontSize).toHaveBeenCalledWith(-1);
    expect(onUpdateFontSize).toHaveBeenCalledWith(1);
    act(() =>
      Array.from(codeHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('加载更多'))!
        .click(),
    );
    // Undefined content file edge case + markdown undefined content + trailing slash filename + comment syntax token
    mount(
      createElement(FilePreviewView, {
        file: { rel: 'dir/', mimeType: 'text/plain', isBinary: false, sizeBytes: 0, rawUrl: '/raw/empty' },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: true,
        docWrap: true,
        renderMd: false,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );
    const emptyDocHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'docs/empty.md',
          mimeType: 'text/markdown',
          isBinary: false,
          sizeBytes: 0,
          rawUrl: '/raw/emd',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: true,
        docWrap: true,
        renderMd: true,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );
    expect(emptyDocHost).toBeTruthy();
    // Copy button on a file with empty content string covers `file.content || ''`
    const emptyCodeHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'src/blank.ts',
          mimeType: 'text/typescript',
          isBinary: false,
          sizeBytes: 0,
          content: '',
          rawUrl: '/raw/b',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: true,
        docWrap: true,
        renderMd: false,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );
    act(() => emptyCodeHost.querySelector<HTMLButtonElement>('button[aria-label="复制全文"]')!.click());
    mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'src/comment.ts',
          mimeType: 'text/typescript',
          isBinary: false,
          sizeBytes: 12,
          content: '// a comment',
          rawUrl: '/raw/c',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: false,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );

    const copyBtn = codeHost.querySelector<HTMLButtonElement>('button[aria-label="复制全文"]')!;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
      copyBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1600));
    // Trigger copy again without advancing timer so unmount clears copyTimerRef
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });

    // Focus-line scroll via requestAnimationFrame
    const scrollIntoView = vi.fn();
    const rafHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'src/focus.ts',
          mimeType: 'text/typescript',
          isBinary: false,
          sizeBytes: 40,
          content: 'a\nb\nc',
          rawUrl: '/raw/f',
          focusLine: 2,
          focusSeq: 1,
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: false,
        onClose: vi.fn(),
        onToggleRenderMd,
        onToggleCodeWrap,
        onToggleDocWrap,
        onUpdateFontSize,
      }),
    );
    const targetRow = rafHost.querySelector<HTMLElement>('[data-line-no="2"]')!;
    targetRow.scrollIntoView = scrollIntoView;
    act(() => vi.advanceTimersByTime(50));
    expect(scrollIntoView).toHaveBeenCalled();

    vi.useRealTimers();
  }, 15_000);

  it('covers FilePreviewView show-all button', () => {
    const longContent = Array.from({ length: 405 }, (_, i) => `const y${i} = ${i};`).join('\n');
    const showAllHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'src/all.ts',
          mimeType: 'text/typescript',
          isBinary: false,
          sizeBytes: 1000,
          content: longContent,
          rawUrl: '/raw/all',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: true,
        docWrap: true,
        renderMd: false,
        onClose: vi.fn(),
        onToggleRenderMd: vi.fn(),
        onToggleCodeWrap: vi.fn(),
        onToggleDocWrap: vi.fn(),
        onUpdateFontSize: vi.fn(),
      }),
    );
    act(() =>
      Array.from(showAllHost.querySelectorAll('button'))
        .find((b) => b.textContent === '全部显示')!
        .click(),
    );
    expect(showAllHost.querySelector('[data-line-no="405"]')).not.toBeNull();
  }, 15_000);

  it('covers FilePreviewView lazy PDF viewer branch', async () => {
    const renderTask = { promise: Promise.resolve(), cancel: vi.fn() };
    pdfMockState.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 2,
        getPage: vi.fn().mockResolvedValue({
          getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale }),
          render: vi.fn(() => renderTask),
        }),
      }),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    const pdfHost = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'docs/spec.pdf',
          mimeType: 'application/pdf',
          isBinary: true,
          sizeBytes: 2048,
          rawUrl: '/raw/spec.pdf',
        },
        cwd: '/workspace/app',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: true,
        onClose: vi.fn(),
        onToggleRenderMd: vi.fn(),
        onToggleCodeWrap: vi.fn(),
        onToggleDocWrap: vi.fn(),
        onUpdateFontSize: vi.fn(),
      }),
    );
    await flushAsync();
    expect(pdfHost.textContent).toContain('1/2');
    expect(pdfHost.querySelector('a[aria-label="在新窗口打开或下载 PDF"]')).not.toBeNull();
  });

  it('covers PdfPreviewView navigation, zoom, pinch/double-tap, ResizeObserver, error/retry, and cancel guards', async () => {
    expect(isPdfPreviewFile('application/pdf', 'file.bin')).toBe(true);
    expect(isPdfPreviewFile('application/octet-stream', 'report.PDF')).toBe(true);
    expect(isPdfPreviewFile('text/plain', 'notes.txt')).toBe(false);

    // Mock ResizeObserver
    let roCallback: ResizeObserverCallback | null = null;
    class MockRO {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockRO);

    const cancel1 = vi.fn();
    let nextRenderMode: 'ok' | 'cancel' | 'error' = 'ok';
    let zeroWidth = false;
    const mockPage = {
      getViewport: ({ scale }: { scale: number }) => ({
        width: zeroWidth ? 0 : 4000 * scale,
        height: 6000 * scale,
      }),
      render: vi.fn(() => {
        if (nextRenderMode === 'cancel') {
          const err = new Error('cancelled');
          err.name = 'RenderingCancelledException';
          return { promise: Promise.reject(err), cancel: cancel1 };
        }
        if (nextRenderMode === 'error') {
          return { promise: Promise.reject(new Error('canvas exploded')), cancel: cancel1 };
        }
        return { promise: Promise.resolve(), cancel: cancel1 };
      }),
    };
    const destroyMock = vi.fn().mockResolvedValue(undefined);
    pdfMockState.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 3,
        getPage: vi.fn().mockResolvedValue(mockPage),
      }),
      destroy: destroyMock,
    });

    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
    const host = mount(
      createElement(PdfPreviewView, {
        rawUrl: '/raw/large.pdf',
        fileName: 'large.pdf',
        sizeBytes: 4096,
      }),
    );
    await flushAsync();
    expect(host.textContent).toContain('1/3');

    // Trigger ResizeObserver with empty entry then valid width
    act(() => {
      roCallback?.([] as unknown as ResizeObserverEntry[], {} as ResizeObserver);
      roCallback?.(
        [{ contentRect: { width: 380 } }] as unknown as ResizeObserverEntry[],
        {} as ResizeObserver,
      );
      roCallback?.(
        [{ contentRect: { width: 380 } }] as unknown as ResizeObserverEntry[],
        {} as ResizeObserver,
      );
    });
    await flushAsync();

    // ScrollTo mock + page next (resolves -> triggers scrollTo) + prev (zero width) + zoom in (cancel, then error)
    const viewport = host.querySelector<HTMLDivElement>('div.overflow-auto')!;
    viewport.scrollTo = vi.fn();
    nextRenderMode = 'ok';
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!.click());
    await flushAsync();
    expect(host.textContent).toContain('2/3');
    expect(viewport.scrollTo).toHaveBeenCalled();
    zeroWidth = true;
    nextRenderMode = 'cancel';
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="上一页"]')!.click());
    await flushAsync();
    expect(host.textContent).toContain('1/3');
    zeroWidth = false;
    nextRenderMode = 'error';
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!.click());
    await flushAsync();
    expect(host.textContent).toContain('页面渲染失败：canvas exploded');
    nextRenderMode = 'ok';
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="缩小"]')!.click());
    await flushAsync();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!.click());
    await flushAsync();
    const fitBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '适配')!;
    act(() => fitBtn.click());
    await flushAsync();

    // Pinch-to-zoom + double-tap gestures
    act(() => {
      viewport.dispatchEvent(
        makeTouchEvent('touchstart', [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ]),
      );
      viewport.dispatchEvent(
        makeTouchEvent('touchmove', [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ]),
      );
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 200, y: 0 }]));
    });
    await flushAsync();

    // Double tap zooms 2x -> 1x (after pinch left zoom at 2x), then 1x -> 2x
    let mockNow = 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => mockNow);
    act(() => {
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 50, y: 50 }]));
      mockNow = 1100;
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 50, y: 50 }]));
    });
    await flushAsync();
    mockNow = 2000;
    act(() => {
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 50, y: 50 }]));
      mockNow = 2100;
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 50, y: 50 }]));
    });
    await flushAsync();
    expect(host.textContent).toContain('200%');

    // Rapid 1-finger pan/scroll flicks, touchcancel events, and distant taps must NOT toggle zoom
    mockNow = 2200;
    act(() => {
      // 1-finger pan with touchmove > 14px + small jitter <= 14px first
      viewport.dispatchEvent(makeTouchEvent('touchstart', [{ x: 50, y: 50 }]));
      viewport.dispatchEvent(makeTouchEvent('touchmove', [{ x: 52, y: 52 }]));
      viewport.dispatchEvent(makeTouchEvent('touchmove', [{ x: 50, y: 120 }]));
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 50, y: 120 }]));
      mockNow = 2260;
      // Direct touchend jump without touchmove
      viewport.dispatchEvent(makeTouchEvent('touchstart', [{ x: 50, y: 50 }]));
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 50, y: 120 }]));
      mockNow = 2320;
      // Two rapid touchcancel events (browser native pan takeover)
      viewport.dispatchEvent(makeTouchEvent('touchcancel', [], [{ x: 50, y: 50 }]));
      mockNow = 2380;
      viewport.dispatchEvent(makeTouchEvent('touchcancel', [], [{ x: 50, y: 50 }]));
      // Two rapid taps far apart (> 40px)
      mockNow = 2420;
      viewport.dispatchEvent(makeTouchEvent('touchstart', [{ x: 20, y: 20 }]));
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 20, y: 20 }]));
      mockNow = 2480;
      viewport.dispatchEvent(makeTouchEvent('touchstart', [{ x: 180, y: 180 }]));
      viewport.dispatchEvent(makeTouchEvent('touchend', [], [{ x: 180, y: 180 }]));
    });
    await flushAsync();
    expect(host.textContent).toContain('200%');
    nowSpy.mockRestore();

    // Test MAX_CANVAS_AREA_PX downscale + devicePixelRatio=0 fallback + overlapping render cancel
    let resolveSlow!: () => void;
    const slowCancel = vi.fn();
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 0 });
    const tallPage = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 10000 * scale }),
      render: vi
        .fn()
        .mockImplementationOnce(() => ({
          promise: new Promise<void>((r) => {
            resolveSlow = r;
          }),
          cancel: slowCancel,
        }))
        .mockImplementation(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
    };
    pdfMockState.getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 2, getPage: vi.fn().mockResolvedValue(tallPage) }),
      destroy: vi.fn().mockResolvedValue(undefined),
    });
    const overlapHost = mount(
      createElement(PdfPreviewView, { rawUrl: '/raw/overlap.pdf', fileName: 'overlap.pdf', sizeBytes: 100 }),
    );
    await flushAsync(3);
    act(() => overlapHost.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!.click());
    await flushAsync(3);
    expect(slowCancel).toHaveBeenCalled();
    resolveSlow();
    await flushAsync(2);

    // Test touch guards: <2 touches, dist<=10, touchmove without pinch, 2 changedTouches
    const ovViewport = overlapHost.querySelector<HTMLDivElement>('div.overflow-auto')!;
    act(() => {
      ovViewport.dispatchEvent(makeTouchEvent('touchstart', [{ x: 0, y: 0 }]));
      ovViewport.dispatchEvent(
        makeTouchEvent('touchstart', [
          { x: 0, y: 0 },
          { x: 5, y: 0 },
        ]),
      );
      ovViewport.dispatchEvent(
        makeTouchEvent('touchmove', [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
        ]),
      );
      ovViewport.dispatchEvent(
        makeTouchEvent(
          'touchend',
          [],
          [
            { x: 0, y: 0 },
            { x: 50, y: 0 },
          ],
        ),
      );
    });

    // Unmount first host and confirm destroyMock ran on cleanup
    act(() => cleanups.shift()?.());
    expect(destroyMock).toHaveBeenCalled();

    // Without ResizeObserver + HTTP error + retry + non-Error throw
    vi.stubGlobal('ResizeObserver', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({ ok: false, status: 404 }).mockRejectedValueOnce('raw fetch err'),
    );
    const errHost = mount(
      createElement(PdfPreviewView, {
        rawUrl: '/raw/missing.pdf',
        fileName: 'missing.pdf',
        sizeBytes: 0,
      }),
    );
    await flushAsync();
    expect(errHost.textContent).toContain('HTTP 404');
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    act(() =>
      Array.from(errHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('重新加载'))!
        .click(),
    );
    await flushAsync();
    expect(errHost.textContent).toContain('PDF 加载失败');

    // Unmount during pending getDocument triggers loadingTask.destroy()
    let resolveDoc!: (d: unknown) => void;
    const lateDestroy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(4),
      }),
    );
    pdfMockState.getDocument.mockReturnValue({
      promise: new Promise((r) => {
        resolveDoc = r;
      }),
      destroy: lateDestroy,
    });
    const lateHost = document.createElement('div');
    const lateRoot = createRoot(lateHost);
    act(() =>
      lateRoot.render(
        createElement(PdfPreviewView, { rawUrl: '/raw/late.pdf', fileName: 'late.pdf', sizeBytes: 100 }),
      ),
    );
    await flushAsync(2);
    act(() => lateRoot.unmount());
    resolveDoc({ numPages: 1 });
    await flushAsync(2);
    expect(lateDestroy).toHaveBeenCalled();

    // Unmount during pending arrayBuffer(), pending getPage(), and pending page.render()
    let resolveBuf!: (b: ArrayBuffer) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((r) => {
            resolveBuf = r;
          }),
      }),
    );
    const bufHost = document.createElement('div');
    const bufRoot = createRoot(bufHost);
    act(() =>
      bufRoot.render(
        createElement(PdfPreviewView, { rawUrl: '/raw/buf.pdf', fileName: 'buf.pdf', sizeBytes: 10 }),
      ),
    );
    await flushAsync(2);
    act(() => bufRoot.unmount());
    resolveBuf(new ArrayBuffer(4));
    await flushAsync(2);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) }),
    );
    let resolveGetPage!: (p: unknown) => void;
    pdfMockState.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: () =>
          new Promise((r) => {
            resolveGetPage = r;
          }),
      }),
      destroy: vi.fn().mockResolvedValue(undefined),
    });
    const gpHost = document.createElement('div');
    const gpRoot = createRoot(gpHost);
    act(() =>
      gpRoot.render(
        createElement(PdfPreviewView, { rawUrl: '/raw/gp.pdf', fileName: 'gp.pdf', sizeBytes: 10 }),
      ),
    );
    await flushAsync(2);
    act(() => gpRoot.unmount());
    resolveGetPage({
      getViewport: () => ({ width: 100, height: 100 }),
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    });
    await flushAsync(2);

    const activeCancel = vi.fn();
    pdfMockState.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: vi.fn().mockResolvedValue({
          getViewport: () => ({ width: 100, height: 100 }),
          render: () => ({ promise: new Promise(() => {}), cancel: activeCancel }),
        }),
      }),
      destroy: vi.fn().mockResolvedValue(undefined),
    });
    const actHost = document.createElement('div');
    const actRoot = createRoot(actHost);
    act(() =>
      actRoot.render(
        createElement(PdfPreviewView, { rawUrl: '/raw/act.pdf', fileName: 'act.pdf', sizeBytes: 10 }),
      ),
    );
    await flushAsync(3);
    act(() => actRoot.unmount());
    expect(activeCancel).toHaveBeenCalled();
  });
});

describe('Workspace coverage: WorkspaceTab orchestration', () => {
  beforeEach(() => {
    __resetBackBridgeForTests();
    window.localStorage.clear();
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.restoreAllMocks();
    __resetBackBridgeForTests();
  });

  it('covers git/files/snippets switching, pendingFileOpen return-to-chat, fallbackIfMissingDir, cwd/api switch, and Android Back', async () => {
    const apiA = new PocketDeckApi('http://127.0.0.1:8787', 'tok-a');
    const apiB = new PocketDeckApi('http://127.0.0.1:8788', 'tok-b');
    const serverInfo = makeServerInfo();

    const gitStatusDirty: GitStatusResponse = {
      cwd: '/workspace/app',
      isGitRepo: true,
      branch: 'main',
      files: [{ path: 'src/app.ts', status: 'M', staged: false }],
    };
    vi.spyOn(apiA, 'getGitStatus')
      .mockRejectedValueOnce(new Error('ENOENT: missing dir'))
      .mockResolvedValueOnce(gitStatusDirty)
      .mockRejectedValueOnce(new Error('git status failed'))
      .mockResolvedValueOnce({ cwd: '/workspace/app', isGitRepo: true, branch: 'main', files: [] });
    vi.spyOn(apiA, 'getGitDiff')
      .mockResolvedValueOnce({ cwd: '/workspace/app', diff: SAMPLE_DIFF })
      .mockRejectedValueOnce(new Error('diff failed'));
    vi.spyOn(apiA, 'listFiles')
      .mockResolvedValueOnce({
        cwd: '/workspace/app',
        rel: 'src',
        entries: [
          { name: 'b.ts', path: 'src/b.ts', isDir: false, sizeBytes: 10, mtimeMs: 0 },
          { name: 'a.ts', path: 'src/a.ts', isDir: false, sizeBytes: 20, mtimeMs: 0 },
          { name: 'sub', path: 'src/sub', isDir: true, sizeBytes: 0, mtimeMs: 0 },
          { name: 'sub2', path: 'src/sub2', isDir: true, sizeBytes: 0, mtimeMs: 0 },
        ],
      })
      .mockRejectedValueOnce(new Error('read dir failed'))
      .mockResolvedValue({ cwd: '/workspace/app', rel: '', entries: [] });
    vi.spyOn(apiA, 'getFileContent')
      .mockResolvedValueOnce({
        path: 'src/a.ts',
        mimeType: 'text/typescript',
        isBinary: false,
        sizeBytes: 20,
        content: 'export const a = 1;',
        rawUrl: '/raw/a.ts',
      })
      .mockRejectedValueOnce(new Error('preview failed'));
    vi.spyOn(apiA, 'listSnippets')
      .mockResolvedValueOnce([{ id: 's1', name: 'Ping', command: 'echo hi', category: 'Test' }])
      .mockRejectedValueOnce(new Error('snippets fail'));

    vi.spyOn(apiB, 'getGitStatus').mockResolvedValue({
      cwd: '/workspace/app',
      isGitRepo: true,
      branch: 'main',
      files: [],
    });

    let currentCwd = '/workspace/other';
    const onChangeCwd = vi.fn((next: string) => {
      currentCwd = next;
    });
    const onReturnToChat = vi.fn();
    const onConsumePendingFileOpen = vi.fn();
    const onOpenFileRef = vi.fn();
    const onAskAgent = vi.fn();
    const onDetailModeChange = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    const renderTab = (props: Partial<Parameters<typeof WorkspaceTab>[0]> = {}) => {
      act(() => {
        root.render(
          createElement(WorkspaceTab, {
            api: apiA,
            serverInfo,
            herdrStatus: makeHerdrStatus(),
            activeCwd: currentCwd,
            visible: true,
            onChangeCwd,
            onReturnToChat,
            onConsumePendingFileOpen,
            onOpenFileRef,
            onAskAgent,
            onDetailModeChange,
            ...props,
          }),
        );
      });
    };

    // Hidden mount does not call getGitStatus
    renderTab({ visible: false });
    expect(apiA.getGitStatus).not.toHaveBeenCalled();

    // Visible mount triggers ENOENT fallback -> switches cwd to /workspace/app
    renderTab({ visible: true });
    await flushAsync();
    expect(onChangeCwd).toHaveBeenCalledWith('/workspace/app');

    // Rerender with /workspace/app -> loads dirty git status -> open diff -> close via Back
    renderTab({ activeCwd: '/workspace/app' });
    await flushAsync();
    expect(host.textContent).toContain('src/app.ts');
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('src/app.ts'))!
        .click(),
    );
    await flushAsync();
    expect(onDetailModeChange).toHaveBeenCalledWith(true);
    expect(host.textContent).toContain('newVal');
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });

    // Open diff again (fails), then refresh git (fails), then refresh git (clean)
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('src/app.ts'))!
        .click(),
    );
    await flushAsync();
    expect(host.textContent).toContain('diff failed');
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="返回变更列表"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click());
    await flushAsync();
    expect(host.textContent).toContain('git status failed');
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click());
    await flushAsync();
    expect(host.textContent).toContain('工作区干净');

    // Switch to Files sub-tab: sorted entries, open dir (error), open file (ok), close, open file (error)
    const clickSubTab = (label: string) => {
      const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
      act(() => btn.click());
    };
    clickSubTab('文件');
    await flushAsync();
    expect(host.textContent).toContain('a.ts');
    // Android Back pops relative dir 'src' -> ''
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    await flushAsync();
    expect(host.textContent).toContain('read dir failed');
    // Open file preview and close via Back
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('a.ts'))!
        .click(),
    );
    await flushAsync();
    expect(host.textContent).toContain('export const a = 1;');
    // Font size +/- & wrap toggle inside FilePreviewView backed by WorkspaceTab handlers
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="缩小字号"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="放大字号"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="切换自动换行"]')!.click());
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    // Open file failure
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('a.ts'))!
        .click(),
    );
    await flushAsync();
    expect(host.textContent).toContain('preview failed');
    // Open dir entry
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('sub'))!
        .click(),
    );
    await flushAsync();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click());
    await flushAsync();

    // Switch to Snippets sub-tab + refresh failure
    clickSubTab('命令');
    await flushAsync();
    expect(host.textContent).toContain('Ping');
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click());
    await flushAsync();

    // Open DirectoryPickerSheet and select a workspace, then reopen and close
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="切换项目目录"]')!.click());
    await flushAsync();
    const otherBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('/workspace/other'),
    );
    if (otherBtn) {
      act(() => otherBtn.click());
      await flushAsync();
    } else {
      act(() => host.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!.click());
    }

    // Pending file open with returnToChat -> toggle visible off clears flag; another pendingFileOpen -> Ask Agent / close returns to chat
    renderTab({
      pendingFileOpen: {
        id: 1,
        cwd: '/workspace/app',
        file: {
          rel: 'docs/a.md',
          mimeType: 'text/markdown',
          isBinary: false,
          sizeBytes: 10,
          content: '# Doc',
          rawUrl: '/raw/doc',
        },
        returnToChat: true,
      },
    });
    await flushAsync();
    expect(onConsumePendingFileOpen).toHaveBeenCalled();
    // Navigate away (visible=false) clears returnToChatOnClose
    renderTab({ pendingFileOpen: null, visible: false });
    renderTab({ pendingFileOpen: null, visible: true });
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="返回文件列表"]')!.click());
    expect(onReturnToChat).not.toHaveBeenCalled();

    // Second pending file open -> close directly returns to chat
    renderTab({
      pendingFileOpen: {
        id: 2,
        cwd: '/workspace/app',
        file: {
          rel: 'docs/b.md',
          mimeType: 'text/markdown',
          isBinary: false,
          sizeBytes: 10,
          content: '# DocB [x](file:///workspace/app/x.ts#L1)',
          rawUrl: '/raw/docb',
        },
        returnToChat: true,
      },
    });
    await flushAsync();
    act(() => host.querySelector<HTMLButtonElement>('button[data-pd-file-path]')!.click());
    expect(onOpenFileRef).toHaveBeenCalledWith('/workspace/app/x.ts:1', currentCwd);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="返回文件列表"]')!.click());
    expect(onReturnToChat).toHaveBeenCalledTimes(1);

    // Third pending file open -> toggle markdown, toggle docWrap, Ask Agent clears returnToChatOnClose
    renderTab({
      pendingFileOpen: {
        id: 3,
        cwd: '/workspace/app',
        file: {
          rel: 'docs/c.md',
          mimeType: 'text/markdown',
          isBinary: false,
          sizeBytes: 10,
          content: '# DocC',
          rawUrl: '/raw/docc',
        },
        returnToChat: true,
      },
    });
    await flushAsync();
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '源码')!
        .click(),
    );
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="切换自动换行"]')!.click());
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('问 Agent'))!
        .click(),
    );
    expect(onAskAgent).toHaveBeenCalled();

    // Switch api (apiA -> apiB) resets snippets/results/git state; switch back to Diff to assert apiB.getGitStatus
    renderTab({ api: apiB, pendingFileOpen: null });
    await flushAsync();
    clickSubTab('Diff');
    await flushAsync();
    expect(apiB.getGitStatus).toHaveBeenCalled();

    // Non-Error catches, onSelectFileDiff navigation, breadcrumb onLoadDir, and minimal props
    const apiErr = new PocketDeckApi('http://127.0.0.1:8789', 'tok-e');
    vi.spyOn(apiErr, 'getGitStatus')
      .mockRejectedValueOnce('git-str-err')
      .mockResolvedValue({
        cwd: '/workspace/app',
        isGitRepo: true,
        branch: 'main',
        files: [
          { path: 'a.ts', status: 'M', staged: false },
          { path: 'b.ts', status: 'M', staged: false },
        ],
      });
    vi.spyOn(apiErr, 'getGitDiff')
      .mockRejectedValueOnce('diff-str-err')
      .mockResolvedValue({ cwd: '/workspace/app', diff: SAMPLE_DIFF });
    vi.spyOn(apiErr, 'listFiles')
      .mockRejectedValueOnce('dir-str-err')
      .mockResolvedValueOnce({
        cwd: '/workspace/app',
        rel: 'dir',
        entries: [{ name: 'c.ts', path: 'dir/c.ts', isDir: false, sizeBytes: 5, mtimeMs: 0 }],
      })
      .mockResolvedValue({ cwd: '/workspace/app', rel: '', entries: [] });
    vi.spyOn(apiErr, 'getFileContent').mockRejectedValueOnce('preview-str-err');
    const errHost = mount(
      createElement(WorkspaceTab, {
        api: apiErr,
        serverInfo: { ...serverInfo, allowedRoot: '' },
        activeCwd: '/workspace/app',
        onChangeCwd: vi.fn(),
      }),
    );
    await flushAsync();
    expect(errHost.textContent).toContain('无法加载 Git 状态');
    act(() => errHost.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click());
    await flushAsync();
    act(() =>
      Array.from(errHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('a.ts'))!
        .click(),
    );
    await flushAsync();
    expect(errHost.textContent).toContain('加载 Diff 失败');
    act(() => errHost.querySelector<HTMLButtonElement>('button[aria-label="下一个文件"]')!.click());
    await flushAsync();
    act(() => errHost.querySelector<HTMLButtonElement>('button[aria-label="返回变更列表"]')!.click());
    // Click '查看全部' to cover openFileDiff(undefined) -> filePath ?? '__ALL__'
    act(() =>
      Array.from(errHost.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '查看全部')!
        .click(),
    );
    await flushAsync();
    act(() => errHost.querySelector<HTMLButtonElement>('button[aria-label="返回变更列表"]')!.click());
    act(() =>
      Array.from(errHost.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '文件')!
        .click(),
    );
    await flushAsync();
    expect(errHost.textContent).toContain('读取目录失败');
    act(() => errHost.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click());
    await flushAsync();
    act(() =>
      Array.from(errHost.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('c.ts'))!
        .click(),
    );
    await flushAsync();
    expect(errHost.textContent).toContain('预览文件失败');
    act(() =>
      Array.from(errHost.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '根目录')!
        .click(),
    );
    await flushAsync();

    // Minimal props (no serverInfo, no herdrStatus, no optional callbacks, empty activeCwd) + switch to 文件 covers loadDir(!cwd)
    const minHost = mount(
      createElement(WorkspaceTab, {
        api: apiB,
        serverInfo: null,
        activeCwd: '',
        onChangeCwd: vi.fn(),
      }),
    );
    act(() =>
      Array.from(minHost.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '文件')!
        .click(),
    );

    // Fallback when activeCwd === defaultCwd and ENOENT (returns false) + root listFiles ENOENT fallback
    const apiFb = new PocketDeckApi('http://127.0.0.1:8790', 'tok-f');
    const fbChange = vi.fn();
    vi.spyOn(apiFb, 'getGitStatus').mockRejectedValueOnce(new Error('ENOENT: missing'));
    vi.spyOn(apiFb, 'listFiles').mockRejectedValueOnce(new Error('ENOENT: missing'));
    mount(
      createElement(WorkspaceTab, {
        api: apiFb,
        serverInfo: { ...serverInfo, defaultCwd: '', allowedRoot: '' },
        activeCwd: '/workspace/app',
        onChangeCwd: fbChange,
      }),
    );
    await flushAsync();
    expect(fbChange).not.toHaveBeenCalled();

    // No herdrStatus + serverInfo.defaultCwd fallback + listFiles root ENOENT fallback + dir-before-file sorting
    const apiFb2 = new PocketDeckApi('http://127.0.0.1:8791', 'tok-f2');
    const fb2Change = vi.fn();
    vi.spyOn(apiFb2, 'getGitStatus').mockResolvedValue({
      cwd: '/workspace/other',
      isGitRepo: true,
      branch: 'main',
      files: [],
    });
    vi.spyOn(apiFb2, 'listFiles').mockRejectedValueOnce(new Error('ENOENT: gone'));
    const fb2Host = mount(
      createElement(WorkspaceTab, {
        api: apiFb2,
        serverInfo: { ...serverInfo, defaultCwd: '/workspace/app' },
        activeCwd: '/workspace/other',
        onChangeCwd: fb2Change,
      }),
    );
    await flushAsync();
    act(() =>
      Array.from(fb2Host.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '文件')!
        .click(),
    );
    await flushAsync();
    expect(fb2Change).toHaveBeenCalledWith('/workspace/app');

    // No herdrStatus + empty activeCwd -> cwd falls back to serverInfo.defaultCwd
    const apiFb3 = new PocketDeckApi('http://127.0.0.1:8792', 'tok-f3');
    vi.spyOn(apiFb3, 'getGitStatus').mockResolvedValue({
      cwd: '/workspace/app',
      isGitRepo: true,
      branch: 'main',
      files: [],
    });
    vi.spyOn(apiFb3, 'listFiles').mockResolvedValue({
      cwd: '/workspace/app',
      rel: '',
      entries: [
        { name: 'zdir', path: 'zdir', isDir: true, sizeBytes: 0, mtimeMs: 0 },
        { name: 'afile', path: 'afile', isDir: false, sizeBytes: 1, mtimeMs: 0 },
        { name: 'adir', path: 'adir', isDir: true, sizeBytes: 0, mtimeMs: 0 },
      ],
    });
    const fb3Host = mount(
      createElement(WorkspaceTab, {
        api: apiFb3,
        serverInfo: { ...serverInfo, defaultCwd: '/workspace/app' },
        activeCwd: '',
        onChangeCwd: vi.fn(),
      }),
    );
    await flushAsync();
    act(() =>
      Array.from(fb3Host.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === '文件')!
        .click(),
    );
    await flushAsync();

    // Empty activeCwd with herdrStatus.agents[0].cwd populated covers the first fallback branch of `cwd`
    mount(
      createElement(WorkspaceTab, {
        api: apiB,
        serverInfo,
        herdrStatus: makeHerdrStatus('/workspace/app'),
        activeCwd: '',
        onChangeCwd: vi.fn(),
      }),
    );
    await flushAsync();
  }, 15_000);
});
