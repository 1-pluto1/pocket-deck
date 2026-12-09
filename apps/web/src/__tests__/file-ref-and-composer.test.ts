import { act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView } from '../components/MarkdownView';
import { TimelineView } from '../components/TimelineView';
import { ConversationNoticePills } from '../components/chat/ChatTimelineChrome';
import { ChatToolsSheet } from '../components/chat/ChatToolsSheet';
import { ComposerBar } from '../components/chat/ComposerBar';
import { FilePreviewView } from '../components/workspace/FilePreviewView';
import type { PocketDeckApi } from '../lib/api';
import { buildWrappedCommandSuggestion } from '../lib/cli-permissions';
import { getParentRelDir, parseFileRefTarget, resolveWorkspaceFileTarget } from '../lib/file-ref';
import { isClearContextCommand, resolveHerdrTranscriptLoadPlan } from '../lib/herdr-clear';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeCleanups: Array<() => void> = [];

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
});

function mount(node: React.ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  activeCleanups.push(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return host;
}

describe('file-ref parsing and workspace target resolution', () => {
  it('parses data-pd-file-path and file:// URIs with single lines and line ranges', () => {
    expect(parseFileRefTarget('/repo/apps/web/src/App.tsx:42-55')).toEqual({
      path: '/repo/apps/web/src/App.tsx',
      line: 42,
      endLine: 55,
    });
    expect(parseFileRefTarget('/repo/README.md:12')).toEqual({
      path: '/repo/README.md',
      line: 12,
    });
    expect(parseFileRefTarget('file:///repo/my%20dir/test.ts#L7-L15')).toEqual({
      path: '/repo/my dir/test.ts',
      line: 7,
      endLine: 15,
    });
    expect(parseFileRefTarget('/repo/plain.txt')).toEqual({ path: '/repo/plain.txt' });
    expect(parseFileRefTarget('relative/file.ts:10')).toBeNull();
    expect(parseFileRefTarget('/repo/../secret.txt')).toBeNull();
    expect(parseFileRefTarget('/')).toBeNull();
    expect(parseFileRefTarget('file://evil.example/etc/passwd')).toBeNull();
  });

  it('resolves workspace root preferring preferredCwd, then deepest known workspace, then parent dir', () => {
    expect(
      resolveWorkspaceFileTarget('/workspace/code/app/src/index.ts', {
        preferredCwd: '/workspace/code/app',
        knownCwds: ['/workspace/code', '/workspace/code/app'],
      }),
    ).toEqual({ cwd: '/workspace/code/app', rel: 'src/index.ts' });

    expect(
      resolveWorkspaceFileTarget('/workspace/code/other/pkg/a.ts', {
        preferredCwd: '/workspace/code/app',
        knownCwds: ['/workspace/code', '/workspace/code/other'],
      }),
    ).toEqual({ cwd: '/workspace/code/other', rel: 'pkg/a.ts' });

    expect(
      resolveWorkspaceFileTarget('/srv/notes/report.md', {
        preferredCwd: '/workspace/code/app',
        knownCwds: ['/workspace/code/app'],
      }),
    ).toEqual({ cwd: '/srv/notes', rel: 'report.md' });

    expect(getParentRelDir('apps/web/src/App.tsx')).toBe('apps/web/src');
    expect(getParentRelDir('README.md')).toBe('');
  });
});

describe('MarkdownView clickable file://#L chips', () => {
  it('invokes onOpenFileRef with path and line suffix when clicking a rendered file chip', () => {
    const onOpenFileRef = vi.fn();
    const host = mount(
      createElement(MarkdownView, {
        text: 'See [App.tsx](file:///repo/apps/web/src/App.tsx#L123-L145) for details.',
        onOpenFileRef,
      }),
    );

    const chip = host.querySelector<HTMLButtonElement>('button[data-pd-file-path]');
    expect(chip).not.toBeNull();
    act(() => {
      chip!.click();
    });
    expect(onOpenFileRef).toHaveBeenCalledWith('/repo/apps/web/src/App.tsx:123-145');
  });
});

describe('FilePreviewView line jump & markdown raw focus mode', () => {
  it('expands line limit beyond 400 and highlights focusLine when jumping deep into a file', () => {
    const content = Array.from({ length: 500 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join('\n');
    const host = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'src/big.ts',
          mimeType: 'text/typescript',
          isBinary: false,
          sizeBytes: content.length,
          content,
          rawUrl: '/raw',
          focusLine: 450,
          focusEndLine: 452,
          focusSeq: 1,
        },
        cwd: '/repo',
        codeFontSize: 13,
        codeWrap: false,
        docWrap: true,
        renderMd: true,
        onClose: vi.fn(),
        onToggleRenderMd: vi.fn(),
        onToggleCodeWrap: vi.fn(),
        onToggleDocWrap: vi.fn(),
        onUpdateFontSize: vi.fn(),
        onAskAgent: vi.fn(),
      }),
    );

    expect(host.querySelector('[data-line-no="450"]')).not.toBeNull();
    expect(host.textContent).toContain('问 L450');
  });

  it('opens markdown files with an explicit focusLine in raw source view so the target line is visible', () => {
    const content = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} content`).join('\n');
    const host = mount(
      createElement(FilePreviewView, {
        file: {
          rel: 'docs/NOTES.md',
          mimeType: 'text/markdown',
          isBinary: false,
          sizeBytes: content.length,
          content,
          rawUrl: '/raw',
          focusLine: 12,
          focusSeq: 1,
        },
        cwd: '/repo',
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

    expect(host.querySelector('[data-line-no="12"]')).not.toBeNull();
  });
});

describe('ComposerBar running Stop (Esc) button behavior', () => {
  function renderComposer(opts: {
    promptText: string;
    isRunning: boolean;
    allowSendWhileRunning?: boolean;
    onSend?: () => void;
    onAbort?: () => void;
  }) {
    const onSend = opts.onSend ?? vi.fn();
    const onAbort = opts.onAbort ?? vi.fn();
    const host = mount(
      createElement(ComposerBar, {
        promptText: opts.promptText,
        setPromptText: vi.fn(),
        attachments: [],
        attachmentPreviews: {},
        removeAttachment: vi.fn(),
        uploadingCount: 0,
        sending: false,
        isRunning: opts.isRunning,
        allowSendWhileRunning: opts.allowSendWhileRunning,
        error: null,
        textareaRef: createRef<HTMLTextAreaElement>(),
        fileInputRef: createRef<HTMLInputElement>(),
        onPickFiles: vi.fn(),
        onFileChange: vi.fn(),
        onSend,
        onAbort,
      }),
    );
    return { host, onSend, onAbort };
  }

  it('shows Stop (Esc) when live agent is working and input is empty, and flips to Send once typing', () => {
    const emptyCase = renderComposer({
      promptText: '',
      isRunning: true,
      allowSendWhileRunning: true,
    });
    const stopBtn = emptyCase.host.querySelector<HTMLButtonElement>('button[aria-label="中断"]');
    expect(stopBtn).not.toBeNull();
    expect(stopBtn!.title).toContain('Esc');
    act(() => {
      stopBtn!.click();
    });
    expect(emptyCase.onAbort).toHaveBeenCalledTimes(1);

    const draftCase = renderComposer({
      promptText: 'follow-up steer',
      isRunning: true,
      allowSendWhileRunning: true,
    });
    expect(draftCase.host.querySelector('button[aria-label="中断"]')).toBeNull();
    const sendBtn = draftCase.host.querySelector<HTMLButtonElement>('button[aria-label="发送"]');
    expect(sendBtn).not.toBeNull();
    expect(sendBtn!.disabled).toBe(false);
    act(() => {
      sendBtn!.click();
    });
    expect(draftCase.onSend).toHaveBeenCalledTimes(1);
  });

  it('keeps Stop button locked for managed sessions even when draft text exists', () => {
    const managed = renderComposer({
      promptText: 'queued text',
      isRunning: true,
      allowSendWhileRunning: false,
    });
    expect(managed.host.querySelector('button[aria-label="中断"]')).not.toBeNull();
    expect(managed.host.querySelector('button[aria-label="发送"]')).toBeNull();
  });
});

describe('TimelineView 1-tap copy on user messages', () => {
  it('copies sent user message text in one tap and hides copy button on blank attachment-only messages', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const prevClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    try {
      const host = mount(
        createElement(TimelineView, {
          items: [
            { kind: 'user', seq: 1, timestamp: '2026-12-08T00:00:00Z', text: '请帮我查一下这个报错' },
            {
              kind: 'user',
              seq: 2,
              timestamp: '2026-12-08T00:00:05Z',
              text: '   ',
              attachments: [
                { name: 'shot.png', path: '/workspace/shot.png', mimeType: 'image/png', sizeBytes: 120 },
              ],
            },
          ],
        }),
      );

      const copyButtons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="复制消息"]');
      expect(copyButtons.length).toBe(1);

      await act(async () => {
        copyButtons[0]!.click();
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledWith('请帮我查一下这个报错');
      expect(copyButtons[0]!.textContent).toContain('已复制');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: prevClipboard,
        configurable: true,
      });
    }
  });
});

describe('Herdr /clear & /new instant reset guard', () => {
  it('recognizes bare /clear and /new commands without matching prompts with extra args', () => {
    expect(isClearContextCommand('/clear')).toBe(true);
    expect(isClearContextCommand('  /CLEAR ')).toBe(true);
    expect(isClearContextCommand('/new')).toBe(true);
    expect(isClearContextCommand('/clear all')).toBe(false);
    expect(isClearContextCommand('please /clear')).toBe(false);
  });

  it('prevents stale pre-clear session resurrection until herdr rotates nativeSessionId', () => {
    const guard = { oldSessionId: 'sess-old', baselineSeq: 48, clearedAtMs: 1000 };

    // While herdr still reports sess-old, never reset afterSeq to 0 (no old-message resurrection)
    expect(
      resolveHerdrTranscriptLoadPlan({
        paneId: 'w1:p1',
        nativeSessionId: 'sess-old',
        loadedKey: '',
        currentLastSeq: 0,
        forceFull: false,
        guard,
      }),
    ).toEqual({
      kind: 'guarded_old_session',
      loadKey: 'w1:p1:sess-old',
      sinceSeq: 48,
    });

    // As soon as herdr rotates to sess-new, release the guard and load from afterSeq = 0
    expect(
      resolveHerdrTranscriptLoadPlan({
        paneId: 'w1:p1',
        nativeSessionId: 'sess-new',
        loadedKey: 'w1:p1:sess-old',
        currentLastSeq: 48,
        forceFull: false,
        guard,
      }),
    ).toEqual({
      kind: 'normal',
      loadKey: 'w1:p1:sess-new',
      sinceSeq: 0,
      clearGuard: true,
    });

    // If herdr clears nativeSessionId to empty before first prompt, also release guard cleanly
    expect(
      resolveHerdrTranscriptLoadPlan({
        paneId: 'w1:p1',
        nativeSessionId: '',
        loadedKey: 'w1:p1:sess-old',
        currentLastSeq: 48,
        forceFull: false,
        guard,
      }),
    ).toEqual({
      kind: 'normal',
      loadKey: 'w1:p1:',
      sinceSeq: 0,
      clearGuard: true,
    });
  });
});

describe('ActivityTraceBlock expanded header flex layout', () => {
  it('keeps expanded multi-step headline non-shrinking on one line while truncating long target previews', () => {
    const host = mount(
      createElement(TimelineView, {
        items: [
          {
            kind: 'turn',
            turnId: 't_flex',
            startSeq: 1,
            timestamp: '2026-12-08T00:00:00Z',
            engine: 'agy',
            mode: 'accept-edits',
            status: 'completed',
            steps: [
              { kind: 'thinking', id: 'th_1', text: 'Checking files and running commands.' },
              {
                kind: 'tool',
                id: 'tl_1',
                tool: {
                  toolId: 'tl_1',
                  toolName: 'read_file',
                  input: JSON.stringify({ Path: '/workspace/very/long/path/ChatTab.tsx' }),
                  output: 'ok',
                  status: 'done',
                },
              },
              {
                kind: 'tool',
                id: 'tl_2',
                tool: {
                  toolId: 'tl_2',
                  toolName: 'run_command',
                  input: JSON.stringify({
                    CommandLine:
                      'pnpm format && pnpm lint && pnpm -r typecheck && VITEST_MAX_THREADS=2 pnpm test',
                  }),
                  output: 'ok',
                  status: 'done',
                },
              },
              { kind: 'text', id: 'txt_1', text: 'Done.' },
            ],
          },
        ],
      }),
    );

    const collapsedHeader = host.querySelector<HTMLDivElement>('div[role="button"]');
    expect(collapsedHeader).not.toBeNull();
    act(() => {
      collapsedHeader!.click();
    });

    const expandedHeader = host.querySelector<HTMLDivElement>('div[role="button"]');
    expect(expandedHeader).not.toBeNull();
    expect(expandedHeader!.className).toContain('flex');
    expect(expandedHeader!.className).toContain('w-full');
    expect(expandedHeader!.className).toContain('min-w-0');
    const spans = expandedHeader!.querySelectorAll('span');
    expect(spans.length).toBeGreaterThanOrEqual(2);
    expect(spans[0]!.className).toContain('shrink-0');
    expect(spans[0]!.className).toContain('truncate');
    expect(spans[1]!.className).toContain('min-w-0');
    expect(spans[1]!.className).toContain('flex-1');
    expect(spans[1]!.className).toContain('truncate');
  });
});

describe('ChatToolsSheet & Permissions rule modal', () => {
  it('builds wrapped command suggestions for AGY and Claude without double-wrapping', () => {
    expect(buildWrappedCommandSuggestion('agy', 'pytest')).toBe('command(pytest)');
    expect(buildWrappedCommandSuggestion('agy', 'command(pytest)')).toBeNull();
    expect(buildWrappedCommandSuggestion('claude', 'pnpm test*')).toBe('Bash(pnpm test*)');
    expect(buildWrappedCommandSuggestion('claude', 'Read')).toBeNull();
  });

  it('supports 2-tap clear confirm and manages AGY allow/deny rules directly inside the sheet', async () => {
    let allowRules = ['command(git status)'];
    const mockApi = {
      getCliPermissions: vi.fn(async () => ({
        engine: 'agy' as const,
        scope: 'global' as const,
        supported: true,
        filePath: '~/.gemini/antigravity-cli/settings.json',
        exists: true,
        allow: [...allowRules],
        deny: ['command(rm -rf)'],
      })),
      addCliPermissionRule: vi.fn(async (req: { rule: string }) => {
        allowRules = [...allowRules, req.rule];
        return {
          engine: 'agy' as const,
          scope: 'global' as const,
          supported: true,
          filePath: '~/.gemini/antigravity-cli/settings.json',
          exists: true,
          allow: [...allowRules],
          deny: ['command(rm -rf)'],
          changed: true,
        };
      }),
      removeCliPermissionRule: vi.fn(async (req: { rule: string }) => {
        allowRules = allowRules.filter((r) => r !== req.rule);
        return {
          engine: 'agy' as const,
          scope: 'global' as const,
          supported: true,
          filePath: '~/.gemini/antigravity-cli/settings.json',
          exists: true,
          allow: [...allowRules],
          deny: ['command(rm -rf)'],
          changed: true,
        };
      }),
    } as unknown as PocketDeckApi;

    const onRunClear = vi.fn();
    const onRunCompact = vi.fn();
    const onClose = vi.fn();

    const host = mount(
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'main',
        mode: 'herdr',
        engine: 'agy',
        cwd: '/workspace/pocket-deck',
        api: mockApi,
        currentModelLabel: 'Gemini 4 Neon',
        onClose,
        onOpenModelPicker: vi.fn(),
        onRunCompact,
        onRunClear,
        onSelectSlashCommand: vi.fn(),
        onToast: vi.fn(),
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Clear requires 2-tap confirmation
    const clearBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('清空新对话'),
    );
    expect(clearBtn).toBeDefined();
    act(() => {
      clearBtn!.click();
    });
    expect(onRunClear).not.toHaveBeenCalled();
    expect(host.textContent).toContain('再点确认清空');

    // Open Permissions sub-view inside the same modal
    const permBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('权限规则'),
    );
    expect(permBtn).toBeDefined();
    act(() => {
      permBtn!.click();
    });
    expect(host.textContent).toContain('command(git status)');

    // Click quick preset chip to add a rule in 1 tap
    const pytestPreset = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'pytest',
    );
    expect(pytestPreset).toBeDefined();
    await act(async () => {
      pytestPreset!.click();
      await Promise.resolve();
    });
    expect(mockApi.addCliPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({ engine: 'agy', kind: 'allow', rule: 'command(pytest)' }),
    );
    expect(host.textContent).toContain('command(pytest)');

    // Remove the existing rule in 1 tap
    const removeBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="移除规则 command(git status)"]',
    );
    expect(removeBtn).not.toBeNull();
    await act(async () => {
      removeBtn!.click();
      await Promise.resolve();
    });
    expect(mockApi.removeCliPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({ engine: 'agy', kind: 'allow', rule: 'command(git status)' }),
    );
  });
});

describe('ConversationNoticePills transient dismiss behavior', () => {
  it('renders pending spinner for active compaction and invokes onDismiss when close is tapped', () => {
    const onDismiss = vi.fn();
    const host = mount(
      createElement(ConversationNoticePills, {
        notices: [
          {
            id: 'n_compact',
            kind: 'compact',
            text: '正在后台压缩上下文 (/compact)…',
            timeLabel: '06:13',
            pending: true,
          },
        ],
        onDismiss,
      }),
    );

    expect(host.querySelector('.animate-spin')).not.toBeNull();
    const closeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]');
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn!.click();
    });
    expect(onDismiss).toHaveBeenCalledWith('n_compact');
  });
});
