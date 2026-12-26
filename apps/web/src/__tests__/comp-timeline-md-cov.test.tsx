import type { AttachmentRef } from '@pocket-deck/shared';
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationNoticePills, ScrollToBottomPill } from '../components/chat/ChatTimelineChrome';
import { ComposerBar } from '../components/chat/ComposerBar';
import { MarkdownView } from '../components/MarkdownView';
import { TimelineView } from '../components/TimelineView';
import { __resetBackBridgeForTests } from '../lib/android-bridge';
import type { TimelineItem } from '../lib/chat-reducer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeCleanups: Array<() => void> = [];

function mount(node: React.ReactElement): { host: HTMLElement; root: Root } {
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
  return { host, root };
}

function rerender(root: Root, node: React.ReactElement): void {
  act(() => {
    root.render(node);
  });
}

function clickButtonByText(container: ParentNode, text: string, exact = false): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    exact ? b.textContent?.trim() === text : b.textContent?.includes(text),
  );
  if (!btn) {
    throw new Error(`Button not found: ${text}`);
  }
  act(() => {
    btn.click();
  });
  return btn;
}

function setInputValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flushPromises(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const origClipboard = navigator.clipboard;

beforeEach(() => {
  __resetBackBridgeForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'clipboard', {
    value: origClipboard,
    configurable: true,
  });
});

describe('MarkdownView', () => {
  it('handles code block copy (success/empty/failure), file chip clipboard fallback, and fullscreen table portal', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const md = [
      '```ts',
      'const x = 1;',
      '```',
      '',
      '| Col A | Col B |',
      '| --- | --- |',
      '| val\\|1 | val 2 |',
      '',
      'File: [main.ts](file:///repo/src/main.ts#L10)',
    ].join('\n');

    const { host } = mount(createElement(MarkdownView, { text: md }));

    // Code block copy
    const copyCodeBtn = host.querySelector<HTMLButtonElement>('button[data-pd-copy]')!;
    expect(copyCodeBtn).not.toBeNull();
    await act(async () => {
      copyCodeBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith('const x = 1;');
    expect(copyCodeBtn.textContent).toBe('已复制 ✓');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(copyCodeBtn.textContent).toBe('复制');

    // File chip fallback copies path when onOpenFileRef is absent
    const fileBtn = host.querySelector<HTMLButtonElement>('button[data-pd-file-path]')!;
    await act(async () => {
      fileBtn.click();
      await Promise.resolve();
    });
    expect(fileBtn.dataset.copied).toBe('1');
    act(() => {
      vi.advanceTimersByTime(1300);
    });
    expect(fileBtn.dataset.copied).toBeUndefined();

    // Expand table fullscreen portal
    const expandBtn = host.querySelector<HTMLButtonElement>('button[data-pd-table-expand]')!;
    act(() => {
      expandBtn.click();
    });
    const dialog = document.body.querySelector('[aria-label="表格全屏视图"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('2 列 × 1 行');

    // Cycle density: normal -> compact -> large -> normal
    const densityBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      ['标准', '紧凑', '大字'].includes(b.textContent?.trim() ?? ''),
    )!;
    expect(densityBtn.textContent?.trim()).toBe('标准');
    act(() => {
      densityBtn.click();
    });
    expect(densityBtn.textContent?.trim()).toBe('紧凑');
    act(() => {
      densityBtn.click();
    });
    expect(densityBtn.textContent?.trim()).toBe('大字');
    act(() => {
      densityBtn.click();
    });
    expect(densityBtn.textContent?.trim()).toBe('标准');

    // Toggle sticky first col
    clickButtonByText(dialog, '固首列');
    expect(dialog.querySelector('[data-sticky-col="1"]')).not.toBeNull();

    // Copy markdown table
    await act(async () => {
      clickButtonByText(dialog, '复制');
      await Promise.resolve();
    });
    expect(dialog.textContent).toContain('已复制');
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(dialog.textContent).toContain('复制');

    // Close via Escape
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();

    // Re-open and close via Android back
    act(() => {
      expandBtn.click();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).not.toBeNull();
    act(() => {
      window.__pdAndroidBack?.();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();

    // Re-open and close via X button
    act(() => {
      expandBtn.click();
    });
    act(() => {
      document.body.querySelector<HTMLButtonElement>('button[aria-label="关闭表格全屏"]')!.click();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();
  });

  it('auto-closes fullscreen table via ResizeObserver/hidden/detached checks and ignores malformed clicks', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    let roCallback: (() => void) | null = null;
    const roDisconnect = vi.fn();
    class MockResizeObserver {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {
        roDisconnect();
      }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    const root = createRoot(wrapper);
    activeCleanups.push(() => {
      act(() => {
        root.unmount();
      });
      wrapper.remove();
      vi.unstubAllGlobals();
    });

    act(() => {
      root.render(
        createElement(MarkdownView, {
          text: 'intro paragraph',
        }),
      );
    });

    const mdDiv = wrapper.querySelector('.pd-md') as HTMLDivElement;
    // Simulate layout rects existing initially so losing layout rect closes portal
    let rectCount = 1;
    vi.spyOn(mdDiv, 'getClientRects').mockImplementation(
      () => (rectCount > 0 ? [{ width: 100, height: 40 }] : []) as unknown as DOMRectList,
    );

    const singleColCard = document.createElement('div');
    singleColCard.className = 'pd-table-card';
    singleColCard.innerHTML =
      '<table><thead><tr><th>Single</th></tr></thead><tbody><tr><td>Only</td></tr></tbody></table><button data-pd-table-expand="1"></button>';
    mdDiv.appendChild(singleColCard);

    const expandBtn = singleColCard.querySelector<HTMLButtonElement>('button[data-pd-table-expand]')!;
    act(() => {
      expandBtn.click();
    });
    const dialog = document.body.querySelector('[aria-label="表格全屏视图"]')!;
    expect(dialog).not.toBeNull();
    // 1-col table omits sticky first col toggle
    expect(dialog.textContent).not.toContain('固首列');

    // Copy rejection swallowed cleanly
    await act(async () => {
      clickButtonByText(dialog, '复制');
      await Promise.resolve();
    });

    // ResizeObserver firing when getClientRects drops to 0 closes portal
    rectCount = 0;
    act(() => {
      roCallback?.();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();
    expect(roDisconnect).toHaveBeenCalled();

    // Hidden attribute on ancestor closes portal
    rectCount = 1;
    act(() => {
      expandBtn.click();
    });
    await act(async () => {
      wrapper.hidden = true;
      await Promise.resolve();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();
    wrapper.hidden = false;

    // Hiding wrapper via display:none triggers MutationObserver auto-close
    act(() => {
      expandBtn.click();
    });
    await act(async () => {
      wrapper.style.display = 'none';
      await Promise.resolve();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();

    // Detached target check when ResizeObserver fires
    wrapper.style.display = '';
    act(() => {
      expandBtn.click();
    });
    wrapper.remove();
    act(() => {
      roCallback?.();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();
    document.body.appendChild(wrapper);

    // Missing table inside card, empty code copy, empty filePath, null target
    const orphanCard = document.createElement('div');
    orphanCard.className = 'pd-table-card';
    const orphanExpand = document.createElement('button');
    orphanExpand.dataset.pdTableExpand = '1';
    orphanCard.appendChild(orphanExpand);
    const orphanCodeBlock = document.createElement('div');
    orphanCodeBlock.className = 'pd-code-block';
    const orphanCopy = document.createElement('button');
    orphanCopy.dataset.pdCopy = '1';
    orphanCodeBlock.appendChild(orphanCopy);
    const emptyFileBtn = document.createElement('button');
    emptyFileBtn.dataset.pdFilePath = '';
    mdDiv.append(orphanCard, orphanCodeBlock, emptyFileBtn);

    const mdKey = Object.keys(mdDiv).find((k) => k.startsWith('__reactProps$'))!;
    act(() => {
      (mdDiv as unknown as Record<string, { onClick: (e: unknown) => void }>)[mdKey]!.onClick({
        target: null,
      });
      orphanExpand.click();
      orphanCopy.click();
      emptyFileBtn.click();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).toBeNull();

    // Empty code copy button textContent restores to '复制'
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const blankLabelCopyBlock = document.createElement('div');
    blankLabelCopyBlock.className = 'pd-code-block';
    blankLabelCopyBlock.innerHTML = '<pre><code>hi</code></pre><button data-pd-copy="1"></button>';
    mdDiv.appendChild(blankLabelCopyBlock);
    const blankCopyBtn = blankLabelCopyBlock.querySelector<HTMLButtonElement>('button[data-pd-copy]')!;
    await act(async () => {
      blankCopyBtn.click();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(blankCopyBtn.textContent).toBe('复制');

    // Table with only tbody (no thead)
    const bodyOnlyCard = document.createElement('div');
    bodyOnlyCard.className = 'pd-table-card';
    bodyOnlyCard.innerHTML =
      '<table><tbody><tr><td>A</td></tr></tbody></table><button data-pd-table-expand="1"></button>';
    mdDiv.appendChild(bodyOnlyCard);
    act(() => {
      bodyOnlyCard.querySelector<HTMLButtonElement>('button[data-pd-table-expand]')!.click();
    });
    expect(document.body.querySelector('[aria-label="表格全屏视图"]')).not.toBeNull();
    act(() => {
      document.body.querySelector<HTMLButtonElement>('button[aria-label="关闭表格全屏"]')!.click();
    });
  });

  it('handles clipboard rejection on code/file chips and empty table extraction', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('nope'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const { host } = mount(
      createElement(MarkdownView, {
        text: '```js\nconst a = 1;\n```\n\n[a.ts](file:///repo/a.ts)',
      }),
    );
    const mdDiv = host.querySelector('.pd-md') as HTMLDivElement;
    const emptyTableCard = document.createElement('div');
    emptyTableCard.className = 'pd-table-card';
    emptyTableCard.innerHTML = '<table></table><button data-pd-table-expand="1"></button>';
    mdDiv.appendChild(emptyTableCard);

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-pd-copy]')!.click();
      host.querySelector<HTMLButtonElement>('button[data-pd-file-path]')!.click();
      emptyTableCard.querySelector<HTMLButtonElement>('button[data-pd-table-expand]')!.click();
      await Promise.resolve();
    });
    const dialog = document.body.querySelector('[aria-label="表格全屏视图"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).not.toContain('复制');
    act(() => {
      document.body.querySelector<HTMLButtonElement>('button[aria-label="关闭表格全屏"]')!.click();
    });
  });
});

describe('ChatTimelineChrome', () => {
  it('renders notices (model & compact, pending & done, with/without dismiss) and ScrollToBottomPill', () => {
    const onDismiss = vi.fn();
    const { host, root } = mount(createElement(ConversationNoticePills, { notices: [] }));
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(ConversationNoticePills, {
        notices: [
          { id: 'n1', kind: 'model', text: '已切换到 gpt-5.4', timeLabel: '10:00', pending: false },
          { id: 'n2', kind: 'compact', text: '压缩中…', timeLabel: '10:01', pending: true },
        ],
        onDismiss,
      }),
    );
    expect(host.textContent).toContain('已切换到 gpt-5.4');
    expect(host.textContent).toContain('压缩中…');
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]')!.click();
    expect(onDismiss).toHaveBeenCalledWith('n1');

    rerender(
      root,
      createElement(ConversationNoticePills, {
        notices: [{ id: 'n3', kind: 'model', text: '无关闭按钮', timeLabel: '10:02' }],
      }),
    );
    expect(host.querySelector('button')).toBeNull();

    const onScrollClick = vi.fn();
    rerender(root, createElement(ScrollToBottomPill, { visible: false, onClick: onScrollClick }));
    expect(host.innerHTML).toBe('');
    rerender(root, createElement(ScrollToBottomPill, { visible: true, onClick: onScrollClick }));
    clickButtonByText(host, '回到底部');
    expect(onScrollClick).toHaveBeenCalledTimes(1);
  });
});

describe('ComposerBar', () => {
  function renderBar(overrides: Partial<React.ComponentProps<typeof ComposerBar>> = {}) {
    const setPromptText = vi.fn();
    const removeAttachment = vi.fn();
    const onPickFiles = vi.fn();
    const onFileChange = vi.fn();
    const onUploadFiles = vi.fn();
    const onSelectSlashCommand = vi.fn();
    const onOpenTools = vi.fn();
    const onSend = vi.fn();
    const onAbort = vi.fn();
    const textareaRef = createRef<HTMLTextAreaElement>();
    const fileInputRef = createRef<HTMLInputElement>();

    const props: React.ComponentProps<typeof ComposerBar> = {
      promptText: '',
      setPromptText,
      attachments: [],
      attachmentPreviews: {},
      removeAttachment,
      uploadingCount: 0,
      sending: false,
      isRunning: false,
      error: null,
      engine: 'codex',
      textareaRef,
      fileInputRef,
      onPickFiles,
      onFileChange,
      onUploadFiles,
      onSelectSlashCommand,
      onOpenTools,
      onSend,
      onAbort,
      ...overrides,
    };
    const mounted = mount(createElement(ComposerBar, props));
    return {
      ...mounted,
      props,
      setPromptText,
      removeAttachment,
      onPickFiles,
      onFileChange,
      onUploadFiles,
      onSelectSlashCommand,
      onOpenTools,
      onSend,
      onAbort,
    };
  }

  it('handles Codex/Claude slash autocomplete, keyboard navigation, Escape dismiss, Tab fill, and Enter exec', () => {
    const bar = renderBar({ promptText: '/', engine: 'claude' });
    const listbox = bar.host.querySelector('[role="listbox"]')!;
    expect(listbox).not.toBeNull();
    expect(listbox.textContent).toContain('claude');

    const textarea = bar.host.querySelector('textarea')!;
    // ArrowDown, ArrowUp, mouseenter, Enter
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    const options = bar.host.querySelectorAll<HTMLButtonElement>('button[role="option"]');
    expect(options.length).toBeGreaterThan(1);
    const optKey = Object.keys(options[1]!).find((k) => k.startsWith('__reactProps$'))!;
    act(() => {
      options[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      (options[1] as unknown as Record<string, { onMouseEnter: () => void }>)[optKey]!.onMouseEnter();
    });
    act(() => {
      options[0]!.click();
    });
    expect(bar.onSelectSlashCommand).toHaveBeenCalledTimes(1);

    // Tab fills command with trailing space
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(bar.setPromptText).toHaveBeenCalledWith(expect.stringMatching(/^\/\S+\s$/));

    // Enter executes highlighted slash command
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(bar.onSelectSlashCommand).toHaveBeenCalledTimes(2);

    // 填入 button populates command and focuses textarea
    const fillBtn = Array.from(bar.host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '填入',
    )!;
    act(() => {
      fillBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      fillBtn.click();
      vi.advanceTimersByTime(25);
    });
    expect(bar.setPromptText).toHaveBeenCalled();

    // Escape dismisses slash menu for current promptText; changing promptText re-opens
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(bar.host.querySelector('[role="listbox"]')).toBeNull();
    rerender(bar.root, createElement(ComposerBar, { ...bar.props, promptText: '/p', engine: 'codex' }));
    expect(bar.host.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it('handles paste (items & files, jpeg->jpg, dedup, plainText), drag/drop, attachments, errors, and send guards', () => {
    const atts: AttachmentRef[] = [
      { name: 'img.png', path: '/workspace/img.png', mimeType: 'image/png', sizeBytes: 10 },
      { name: 'doc.txt', path: '/workspace/doc.txt', mimeType: 'text/plain', sizeBytes: 20 },
    ];
    const bar = renderBar({
      promptText: 'hi',
      attachments: atts,
      attachmentPreviews: { '/workspace/img.png': 'data:image/png;base64,AA==' },
      uploadingCount: 1,
      sending: true,
      error: 'upload failed',
    });

    expect(bar.host.textContent).toContain('upload failed');
    expect(bar.host.textContent).toContain('上传中 (1)');
    expect(bar.host.querySelector('img[alt="img.png"]')).not.toBeNull();
    bar.host.querySelector<HTMLButtonElement>('button[aria-label="移除附件"]')!.click();
    expect(bar.removeAttachment).toHaveBeenCalledWith(0);
    bar.host.querySelector<HTMLButtonElement>('button[aria-label="上传图片或文件"]')!.click();
    expect(bar.onPickFiles).toHaveBeenCalledTimes(1);
    bar.host.querySelector<HTMLButtonElement>('button[aria-label="快捷工具"]')!.click();
    expect(bar.onOpenTools).toHaveBeenCalledTimes(1);

    // Textarea onChange and blocked Enter guards
    const textarea = bar.host.querySelector('textarea')!;
    act(() => {
      setInputValue(textarea, 'next');
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(bar.setPromptText).toHaveBeenCalledWith('next');
    expect(bar.onSend).not.toHaveBeenCalled();

    // Drag/drop and paste via React props
    const rootDiv = bar.host.firstElementChild as HTMLElement;
    const reactPropsKey = Object.keys(rootDiv).find((k) => k.startsWith('__reactProps$'))!;
    const rootProps = (rootDiv as unknown as Record<string, Record<string, (e: unknown) => void>>)[
      reactPropsKey
    ]!;
    const preventDrag = vi.fn();
    rootProps.onDragOver!({ dataTransfer: { types: ['Files'] }, preventDefault: preventDrag });
    expect(preventDrag).toHaveBeenCalledTimes(1);

    const droppedFile = new File(['x'], 'note.md', { type: 'text/markdown' });
    const preventDrop = vi.fn();
    rootProps.onDrop!({ dataTransfer: { files: [droppedFile] }, preventDefault: preventDrop });
    expect(preventDrop).toHaveBeenCalledTimes(1);
    expect(bar.onUploadFiles).toHaveBeenCalledWith([droppedFile]);

    // Paste with clipboardData.items (jpeg dedup, unnamed blob, plainText absent)
    const taKey = Object.keys(textarea).find((k) => k.startsWith('__reactProps$'))!;
    const taProps = (textarea as unknown as Record<string, Record<string, (e: unknown) => void>>)[taKey]!;
    const jpegFile = new File(['jpeg'], 'image.png', { type: 'image/jpeg' });
    const namedFile = new File(['txt'], 'report.txt', { type: 'text/plain' });
    const preventPaste = vi.fn();
    taProps.onPaste!({
      clipboardData: {
        items: [
          { kind: 'string', getAsFile: () => null },
          { kind: 'file', getAsFile: () => null },
          { kind: 'file', getAsFile: () => jpegFile },
          { kind: 'file', getAsFile: () => jpegFile },
          { kind: 'file', getAsFile: () => namedFile },
        ],
        files: [],
        getData: () => '',
      },
      preventDefault: preventPaste,
    });
    expect(preventPaste).toHaveBeenCalledTimes(1);
    expect(bar.onUploadFiles).toHaveBeenCalledTimes(2);
    const pastedBatch = bar.onUploadFiles.mock.calls[1]![0] as File[];
    expect(pastedBatch[0]!.name).toMatch(/^screenshot-\d+-1\.jpg$/);
    expect(pastedBatch[1]!.name).toBe('report.txt');

    // Paste fallback to clipboardData.files when items empty, and plainText skips preventDefault
    const preventPaste2 = vi.fn();
    const rawFile = new File(['data'], 'blob', { type: '' });
    taProps.onPaste!({
      clipboardData: {
        items: [],
        files: [rawFile],
        getData: () => 'copied text',
      },
      preventDefault: preventPaste2,
    });
    expect(preventPaste2).not.toHaveBeenCalled();

    // Drag/drop and paste guards when onUploadFiles is omitted and engine undefined
    const noUploadBar = renderBar({
      promptText: '/',
      engine: undefined,
      onUploadFiles: undefined,
      onOpenTools: undefined,
    });
    expect(noUploadBar.host.textContent).toContain('斜杠命令 · agent');
    const nuRoot = noUploadBar.host.firstElementChild as HTMLElement;
    const nuRootKey = Object.keys(nuRoot).find((k) => k.startsWith('__reactProps$'))!;
    const nuRootProps = (nuRoot as unknown as Record<string, Record<string, (e: unknown) => void>>)[
      nuRootKey
    ]!;
    nuRootProps.onDrop!({ dataTransfer: { files: [] }, preventDefault: vi.fn() });
    const nuTa = noUploadBar.host.querySelector('textarea')!;
    const nuTaKey = Object.keys(nuTa).find((k) => k.startsWith('__reactProps$'))!;
    const nuTaProps = (nuTa as unknown as Record<string, Record<string, (e: unknown) => void>>)[nuTaKey]!;
    nuTaProps.onPaste!({ clipboardData: null, preventDefault: vi.fn() });

    // onDrop with missing dataTransfer
    rootProps.onDrop!({ dataTransfer: undefined, preventDefault: vi.fn() });

    // Paste with mime lacking slash -> .bin, empty subtype -> .png, non-alnum subtype -> .png, and lastModified: 0
    const weirdFile1 = new File(['a'], 'blob', { type: 'plain', lastModified: 0 });
    Object.defineProperty(weirdFile1, 'lastModified', { value: 0 });
    const weirdFile2 = new File(['b'], 'image.png', { type: 'image/!!!' });
    const weirdFile3 = new File(['c'], 'image.png', { type: 'image/' });
    taProps.onPaste!({
      clipboardData: {
        items: [],
        files: [weirdFile1, weirdFile2, weirdFile3],
        getData: () => '',
      },
      preventDefault: vi.fn(),
    });
    const weirdBatch = bar.onUploadFiles.mock.calls[bar.onUploadFiles.mock.calls.length - 1]![0] as File[];
    expect(weirdBatch[0]!.name).toMatch(/\.bin$/);
    expect(weirdBatch[1]!.name).toMatch(/\.png$/);
    expect(weirdBatch[2]!.name).toMatch(/\.png$/);

    // Send on Enter when ready; empty Enter does nothing
    const readyBar = renderBar({ promptText: 'ship it', onUploadFiles: undefined, onOpenTools: undefined });
    const readyTa = readyBar.host.querySelector('textarea')!;
    act(() => {
      readyTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(readyBar.onSend).toHaveBeenCalledTimes(1);

    const emptyBar = renderBar({ promptText: '   ' });
    const emptyTa = emptyBar.host.querySelector('textarea')!;
    act(() => {
      emptyTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(emptyBar.onSend).not.toHaveBeenCalled();

    // Running managed session blocks Enter send
    const runningBar = renderBar({ promptText: 'wait', isRunning: true, allowSendWhileRunning: false });
    const runTa = runningBar.host.querySelector('textarea')!;
    act(() => {
      runTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(runningBar.onSend).not.toHaveBeenCalled();
  });
});

describe('TimelineView', () => {
  it('renders empty state, system messages, notes, errors, aborted footer, and clipboard fallback', async () => {
    // Missing navigator.clipboard triggers legacy execCommand fallback
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    const execMock = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', {
      value: execMock,
      configurable: true,
    });

    const { host, root } = mount(createElement(TimelineView, { items: [] }));
    expect(host.textContent).toContain('还没有消息');

    const items: TimelineItem[] = [
      { kind: 'system', seq: 1, timestamp: '2026-12-25T00:00:00Z', level: 'info', text: 'info msg' },
      { kind: 'system', seq: 2, timestamp: '2026-12-25T00:00:01Z', level: 'warn', text: 'warn msg' },
      { kind: 'system', seq: 3, timestamp: '2026-12-25T00:00:02Z', level: 'error', text: 'err msg' },
      {
        kind: 'turn',
        turnId: 't-notes',
        startSeq: 4,
        timestamp: '2026-12-25T00:00:03Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'error',
        durationMs: 1200,
        model: 'sonnet',
        usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.01 },
        steps: [
          { kind: 'note', id: 'nt1', level: 'info', text: 'note info' },
          { kind: 'note', id: 'nt2', level: 'warn', text: 'note warn' },
          { kind: 'note', id: 'nt3', level: 'error', text: 'note error' },
          { kind: 'text', id: 'tx1', text: 'Assistant reply' },
        ],
      },
      {
        kind: 'turn',
        turnId: 't-aborted',
        startSeq: 5,
        timestamp: '2026-12-25T00:00:04Z',
        engine: 'codex',
        mode: 'auto',
        status: 'aborted',
        error: 'Interrupted by user',
        steps: [],
      },
      {
        kind: 'turn',
        turnId: 't-stream',
        startSeq: 6,
        timestamp: '2026-12-25T00:00:05Z',
        engine: 'codex',
        mode: 'auto',
        status: 'streaming',
        steps: [],
      },
    ];

    rerender(root, createElement(TimelineView, { items, isActiveStream: true }));
    expect(host.textContent).toContain('info msg');
    expect(host.textContent).toContain('warn msg');
    expect(host.textContent).toContain('err msg');
    expect(host.textContent).toContain('note warn');
    expect(host.textContent).toContain('note error');
    expect(host.textContent).toContain('执行失败');
    expect(host.textContent).toContain('已中断');
    expect(host.textContent).toContain('Interrupted by user');
    expect(host.textContent).toContain('思考中…');

    // Copy assistant reply twice rapidly (clears prior timer) using legacy textarea fallback
    const copyBtn = host.querySelector<HTMLButtonElement>('button[title="复制回复"]')!;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(execMock).toHaveBeenCalledWith('copy');
    expect(copyBtn.textContent).toContain('已复制');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(copyBtn.textContent).toContain('复制');

    // Clipboard writeText rejection falls back to execCommand; throwing execCommand returns false
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('nope')) },
      configurable: true,
    });
    execMock.mockImplementationOnce(() => {
      throw new Error('copy blocked');
    });
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    // Also exercise execCommand returning true after writeText rejection
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(copyBtn.textContent).toContain('已复制');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
  });

  it('renders Claude/Codex tool diffs, long command/generic/thinking clamping, and multi-step windowing', async () => {
    const longOutput = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const longThinking = Array.from({ length: 30 }, (_, i) => `thought ${i + 1}`).join('\n');
    const items: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't-pure-think',
        startSeq: 1,
        timestamp: '2026-12-25T00:00:00Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'completed',
        steps: [{ kind: 'thinking', id: 'th-only', text: longThinking }],
      },
      {
        kind: 'turn',
        turnId: 't-single-diff',
        startSeq: 2,
        timestamp: '2026-12-25T00:00:01Z',
        engine: 'codex',
        mode: 'accept-edits',
        status: 'completed',
        steps: [
          {
            kind: 'tool',
            id: 'tl-diff',
            tool: {
              toolId: 'tl-diff',
              toolName: 'apply_edits',
              input: JSON.stringify({
                edits: [
                  { path: '/repo/a.ts', hunks: [{ target: 'old1', replacement: 'new1' }] },
                  { path: '/repo/b.ts', create: 'export const b = 2;' },
                ],
              }),
              output: longOutput,
              isError: true,
              status: 'error',
            },
          },
        ],
      },
      {
        kind: 'turn',
        turnId: 't-single-cmd',
        startSeq: 3,
        timestamp: '2026-12-25T00:00:02Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'completed',
        steps: [
          {
            kind: 'tool',
            id: 'tl-cmd',
            tool: {
              toolId: 'tl-cmd',
              toolName: 'Bash',
              input: JSON.stringify({ command: 'pnpm test' }),
              output: longOutput,
              status: 'done',
            },
          },
        ],
      },
      {
        kind: 'turn',
        turnId: 't-single-generic',
        startSeq: 4,
        timestamp: '2026-12-25T00:00:03Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'completed',
        steps: [
          {
            kind: 'tool',
            id: 'tl-gen',
            tool: {
              toolId: 'tl-gen',
              toolName: 'custom_tool',
              input: JSON.stringify({ foo: 'bar' }),
              output: longOutput,
              status: 'running',
            },
          },
        ],
      },
      {
        kind: 'turn',
        turnId: 't-no-detail',
        startSeq: 5,
        timestamp: '2026-12-25T00:00:04Z',
        engine: 'codex',
        mode: 'auto',
        status: 'completed',
        steps: [
          {
            kind: 'tool',
            id: 'tl-empty',
            tool: { toolId: 'tl-empty', toolName: 'noop', input: '{}', status: 'done' },
          },
        ],
      },
      {
        kind: 'turn',
        turnId: 't-many',
        startSeq: 6,
        timestamp: '2026-12-25T00:00:05Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'streaming',
        steps: [
          { kind: 'thinking', id: 'm-th', text: longThinking },
          ...Array.from({ length: 6 }, (_, i) => ({
            kind: 'tool' as const,
            id: `m-tl-${i}`,
            tool: {
              toolId: `m-tl-${i}`,
              toolName: 'Bash',
              input: JSON.stringify({ command: `echo ${i}` }),
              output: `out ${i}`,
              status: 'done' as const,
            },
          })),
        ],
      },
    ];

    const { host, root } = mount(
      createElement(TimelineView, { items, thinkingMode: 'expanded', isActiveStream: true }),
    );

    // Pure thinking expanded + toggle full thinking
    expect(host.textContent).toContain('展开全部思考');
    clickButtonByText(host, '展开全部思考');
    expect(host.textContent).toContain('收起思考');

    // Expand single diff tool (with multi-file headers + error output clamp)
    const rows = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'));
    act(() => {
      rows[0]!.click();
    });
    expect(host.textContent).toContain('a.ts');
    expect(host.textContent).toContain('b.ts');
    clickButtonByText(host, '展开全部输出');
    expect(host.textContent).toContain('收起输出');

    // Expand Bash command tool via keyboard Enter and Space
    act(() => {
      rows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(host.textContent).toContain('pnpm test');
    act(() => {
      rows[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(host.textContent).toContain('foo');

    // Multi-step streaming block windowing
    clickButtonByText(host, '展开更早 2 步');
    expect(host.textContent).toContain('收起为最近 5 步');
    clickButtonByText(host, '收起为最近 5 步');

    // Switch thinkingMode to collapsed
    rerender(root, createElement(TimelineView, { items, thinkingMode: 'collapsed', isActiveStream: false }));
    // Toggle multi-step collapsed block via Enter key
    const collapsedHeader = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]')).find(
      (el) => el.textContent?.includes('终端 6'),
    )!;
    act(() => {
      collapsedHeader.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(host.textContent).toContain('展开更早 2 步');
    // Also exercise single long line (>1800 chars), empty thinking preview, error Bash & custom tools, and TurnCard memo comparator
    const hugeLine = 'x'.repeat(1900);
    const memoItems: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't-huge',
        startSeq: 10,
        timestamp: '2026-12-25T00:00:10Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'error',
        steps: [
          { kind: 'thinking', id: 'th-empty', text: '   ' },
          { kind: 'thinking', id: 'th-brief', text: 'Checking exit code' },
          {
            kind: 'tool',
            id: 'tl-err-bash',
            tool: {
              toolId: 'tl-err-bash',
              toolName: 'Bash',
              input: JSON.stringify({ command: 'exit 1' }),
              output: hugeLine,
              isError: true,
              status: 'error',
            },
          },
          {
            kind: 'tool',
            id: 'tl-err-gen',
            tool: {
              toolId: 'tl-err-gen',
              toolName: 'custom_err',
              input: JSON.stringify({ k: 'v' }),
              output: longOutput,
              isError: true,
              status: 'error',
            },
          },
          { kind: 'text', id: 'tx-m', text: 'hello' },
        ],
      },
    ];
    rerender(
      root,
      createElement(TimelineView, { items: memoItems, thinkingMode: 'collapsed', isActiveStream: false }),
    );
    // Re-render with identical item (a === b) and cloned equal item, then mutated fields to cover areTurnCardPropsEqual
    rerender(
      root,
      createElement(TimelineView, {
        items: [...memoItems],
        thinkingMode: 'collapsed',
        isActiveStream: false,
      }),
    );
    const clonedTurn = {
      ...memoItems[0]!,
      steps: (memoItems[0] as Extract<TimelineItem, { kind: 'turn' }>).steps.map((s) =>
        s.kind === 'tool' ? { ...s, tool: { ...s.tool } } : { ...s },
      ),
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, { items: [clonedTurn], thinkingMode: 'collapsed', isActiveStream: false }),
    );
    const changedUsage = {
      ...memoItems[0]!,
      usage: { inputTokens: 1, outputTokens: 2, costUsd: 0.1 },
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, {
        items: [changedUsage],
        thinkingMode: 'collapsed',
        isActiveStream: false,
      }),
    );
    const changedOut = {
      ...changedUsage,
      usage: { inputTokens: 1, outputTokens: 9, costUsd: 0.1 },
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, { items: [changedOut], thinkingMode: 'collapsed', isActiveStream: false }),
    );
    const changedCost = {
      ...changedOut,
      usage: { inputTokens: 1, outputTokens: 9, costUsd: 0.5 },
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, { items: [changedCost], thinkingMode: 'collapsed', isActiveStream: false }),
    );
    const baseTurn = memoItems[0] as Extract<TimelineItem, { kind: 'turn' }>;
    const errBashStep = baseTurn.steps[2] as Extract<
      Extract<TimelineItem, { kind: 'turn' }>['steps'][number],
      { kind: 'tool' }
    >;
    const changedTool = {
      ...baseTurn,
      steps: [
        baseTurn.steps[0]!,
        baseTurn.steps[1]!,
        {
          kind: 'tool' as const,
          id: 'tl-err-bash',
          tool: {
            ...errBashStep.tool,
            output: 'short',
          },
        },
        baseTurn.steps[3]!,
        baseTurn.steps[4]!,
      ],
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, { items: [changedTool], thinkingMode: 'collapsed', isActiveStream: false }),
    );
    const changedText = {
      ...baseTurn,
      steps: [...baseTurn.steps.slice(0, 4), { kind: 'text' as const, id: 'tx-m', text: 'hello' }],
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, { items: [changedText], thinkingMode: 'collapsed', isActiveStream: false }),
    );
    const changedSameLenText = {
      ...baseTurn,
      steps: [...baseTurn.steps.slice(0, 4), { kind: 'text' as const, id: 'tx-m', text: 'world' }],
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, {
        items: [changedSameLenText],
        thinkingMode: 'collapsed',
        isActiveStream: false,
      }),
    );
    const changedStepId = {
      ...baseTurn,
      steps: [...baseTurn.steps.slice(0, 4), { kind: 'text' as const, id: 'tx-m2', text: 'world' }],
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, {
        items: [changedStepId],
        thinkingMode: 'collapsed',
        isActiveStream: false,
      }),
    );

    // Step mismatch & expand error activity block (covers ThinkingTraceRow click/Enter/Space + ToolDetailDrawer toggles)
    const diffErr = {
      ...baseTurn,
      durationMs: 500,
      steps: [...baseTurn.steps.slice(0, 4)],
    } as TimelineItem;
    rerender(
      root,
      createElement(TimelineView, { items: [diffErr], thinkingMode: 'collapsed', isActiveStream: false }),
    );
    const errGroupBtn = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'))[0]!;
    act(() => {
      errGroupBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(host.textContent).toContain('执行出现异常');
    // Toggle ThinkingTraceRow via click, Enter, Space
    const thinkRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]')).find((el) =>
      el.textContent?.includes('思考'),
    )!;
    act(() => {
      thinkRow.click();
      thinkRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      thinkRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    // Expand Bash error tool (pick innermost row matching 'exit 1', not outer group header)
    const errBashRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'))
      .filter((el) => el.textContent?.includes('exit 1'))
      .at(-1)!;
    act(() => {
      errBashRow.click();
    });
    // Expand custom error tool and toggle full output (pick innermost row, not outer group header)
    const errGenRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'))
      .filter((el) => el.textContent?.includes('custom_err'))
      .at(-1)!;
    act(() => {
      errGenRow.click();
    });
    // Toggle Bash long single-line output (exercises cmdOutClamp.collapsible fix!) and custom tool output
    clickButtonByText(host, '展开全部输出（共 1 行）');
    expect(host.textContent).toContain('收起输出');
    clickButtonByText(host, '收起输出');
    clickButtonByText(host, '展开全部输出（共 32 行）');
    expect(host.textContent).toContain('收起输出');
    clickButtonByText(host, '收起输出');

    // Expand ThinkingTraceRow with long thinking inside multi-step block to toggle 展开全部思考
    // Plus cover streaming thinking row while collapsed, pure thinking toggle/streaming, singleTool diffStats,
    // expanded header click/Enter/Space collapse, truncated diff hunk, tool output undefined, non-expandable keydown, and unmount timer cleanup
    const bigOld = Array.from({ length: 20 }, (_, i) => `old ${i}`).join('\n');
    const bigNew = Array.from({ length: 20 }, (_, i) => `new ${i}`).join('\n');
    const multiLongItems: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't-mlong',
        startSeq: 20,
        timestamp: '2026-12-25T00:00:20Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'streaming',
        steps: [
          { kind: 'thinking', id: 'ml-ansi', text: '\x1b[31m   \x1b[0m' },
          {
            kind: 'tool',
            id: 'ml-noop',
            tool: { toolId: 'ml-noop', toolName: 'noop', input: '{}', status: 'done' },
          },
          {
            kind: 'tool',
            id: 'ml-tl',
            tool: { toolId: 'ml-tl', toolName: 'Bash', input: '{"command":"ls"}', status: 'done' },
          },
          {
            kind: 'tool',
            id: 'ml-ansi-out',
            tool: {
              toolId: 'ml-ansi-out',
              toolName: 'ansi_only',
              input: '{}',
              output: '\x1b[31m \x1b[0m',
              status: 'done',
            },
          },
          {
            kind: 'tool',
            id: 'ml-gen-noout',
            tool: { toolId: 'ml-gen-noout', toolName: 'custom_noout', input: '{"a":1}', status: 'done' },
          },
          {
            kind: 'tool',
            id: 'ml-gen-outonly',
            tool: {
              toolId: 'ml-gen-outonly',
              toolName: 'custom_out',
              input: '{}',
              output: 'out-only',
              status: 'done',
            },
          },
          { kind: 'thinking', id: 'ml-ansi', text: '\x1b[31m   \x1b[0m' },
          { kind: 'thinking', id: 'ml-th', text: longThinking },
        ],
      },
      {
        kind: 'turn',
        turnId: 't-think-and-diff',
        startSeq: 22,
        timestamp: '2026-12-25T00:00:22Z',
        engine: 'codex',
        mode: 'accept-edits',
        status: 'completed',
        steps: [
          { kind: 'thinking', id: 'td-th', text: 'editing file' },
          {
            kind: 'tool',
            id: 'td-edit',
            tool: {
              toolId: 'td-edit',
              toolName: 'apply_edits',
              input: JSON.stringify({
                edits: [{ path: '/repo/big.ts', hunks: [{ target: bigOld, replacement: bigNew }] }],
              }),
              output: undefined,
              status: 'done',
            },
          },
        ],
      },
      {
        kind: 'turn',
        turnId: 't-single-think-stream',
        startSeq: 23,
        timestamp: '2026-12-25T00:00:23Z',
        engine: 'codex',
        mode: 'auto',
        status: 'streaming',
        steps: [{ kind: 'thinking', id: 'st-th', text: 'stream thought' }],
      },
    ];
    rerender(
      root,
      createElement(TimelineView, { items: multiLongItems, thinkingMode: 'expanded', isActiveStream: true }),
    );
    // Collapse pure thinking row and check non-streaming expand; also check streaming pure thinking collapsed
    const pureThinkBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('思考中…'),
    )!;
    act(() => {
      pureThinkBtn.click();
    });
    expect(host.textContent).toContain('stream thought');

    // Collapsed streaming thinking row inside multi-step block (thinkingMode collapsed) + diff hunk truncated
    clickButtonByText(host, '展开全部思考');
    expect(host.textContent).toContain('收起思考');

    // Collapse expanded multi-step block via Enter first (covers L494-497), then expand via click, then expand ANSI-only tool drawer
    const mlHeader = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]')).find((el) =>
      el.textContent?.includes('noop'),
    )!;
    act(() => {
      mlHeader.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      mlHeader.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const mlCollapsed = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]')).find((el) =>
      el.textContent?.includes('noop'),
    )!;
    act(() => {
      mlCollapsed.click();
    });
    const ansiRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'))
      .filter((el) => el.textContent?.includes('ansi_only'))
      .at(-1)!;
    act(() => {
      ansiRow.click();
    });
    const nooutRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'))
      .filter((el) => el.textContent?.includes('custom_noout'))
      .at(-1)!;
    act(() => {
      nooutRow.click();
    });
    const outOnlyRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'))
      .filter((el) => el.textContent?.includes('custom_out'))
      .at(-1)!;
    act(() => {
      outOnlyRow.click();
    });
    // Also exercise ActivityTraceBlock expanded header onClick collapse (onClick@492)
    const mlHeader2 = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]')).find((el) =>
      el.textContent?.includes('noop'),
    )!;
    act(() => {
      mlHeader2.click();
    });
    // Re-expand and collapse via Space key
    const mlCollapsed2 = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]')).find((el) =>
      el.textContent?.includes('noop'),
    )!;
    act(() => {
      mlCollapsed2.click();
    });
    const mlHeader3 = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]')).find((el) =>
      el.textContent?.includes('noop'),
    )!;
    act(() => {
      mlHeader3.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    // Render streaming collapsed ThinkingTraceRow (open=false, streaming=true) inside expanded multi-step block
    const streamThinkOnly: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't-st-row',
        startSeq: 90,
        timestamp: '2026-12-25T00:00:50Z',
        engine: 'codex',
        mode: 'auto',
        status: 'streaming',
        steps: [
          {
            kind: 'tool',
            id: 'st-t1',
            tool: { toolId: 'st-t1', toolName: 'noop', input: '{}', status: 'done' },
          },
          { kind: 'thinking', id: 'st-th-live', text: 'live streaming reasoning' },
        ],
      },
    ];
    const stHost = mount(
      createElement(TimelineView, {
        items: streamThinkOnly,
        thinkingMode: 'collapsed',
        isActiveStream: true,
      }),
    );
    act(() => {
      stHost.host.querySelector<HTMLDivElement>('div[role="button"]')!.click();
    });
    expect(stHost.host.textContent).toContain('思考中');
    expect(stHost.host.textContent).toContain('live streaming reasoning');
    // Non-expandable noop row keydown does nothing, and expand truncated diff hunk
    const noopRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'));
    if (noopRow[0]) {
      act(() => {
        noopRow[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      });
    }
    // Expand truncated diff hunk row
    const bigRow = Array.from(host.querySelectorAll<HTMLDivElement>('div[role="button"]'))
      .filter((el) => el.textContent?.includes('big.ts'))
      .at(-1)!;
    act(() => {
      bigRow.click();
    });
    expect(host.textContent).toContain('…更多变更已折叠');

    // Re-render with collapsed thinkingMode to verify streaming thinking preview stays visible when !open
    rerender(
      root,
      createElement(TimelineView, { items: multiLongItems, thinkingMode: 'collapsed', isActiveStream: true }),
    );
    // Trigger copy timer unmount cleanup on TurnCard
    const turnWithCopy: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't-unmount-copy',
        startSeq: 30,
        timestamp: '2026-12-25T00:00:30Z',
        engine: 'claude',
        mode: 'accept-edits',
        status: 'completed',
        steps: [{ kind: 'text', id: 'uc-tx', text: 'copy me' }],
      },
    ];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const copyHost = mount(createElement(TimelineView, { items: turnWithCopy }));
    await act(async () => {
      copyHost.host.querySelector<HTMLButtonElement>('button[title="复制回复"]')!.click();
      await Promise.resolve();
    });
    // Unmounting while timer is active hits clearTimeout branch
    act(() => {
      copyHost.root.unmount();
    });
    activeCleanups.pop();
    copyHost.host.remove();
  });

  it('handles user attachments, image broken fallback, lightbox zoom/close/hidden, and history pagination', async () => {
    const onOpenFileRef = vi.fn();
    const onLoadMoreHistory = vi.fn();
    const resolveImageUrl = vi.fn((p: string) =>
      p.endsWith('.png') ? `https://example.invalid${p}` : undefined,
    );

    const manyItems: TimelineItem[] = Array.from({ length: 95 }, (_, i) => ({
      kind: 'user' as const,
      seq: i + 1,
      timestamp: '2026-12-25T00:00:00Z',
      text:
        i === 94
          ? 'See files\n\nAttached files:\n- photo.png: /workspace/photo.png\n- notes.md: /workspace/notes.md\n- photo.png: /workspace/photo.png'
          : `msg ${i + 1}`,
      attachments:
        i === 94
          ? [{ name: 'bad.png', path: '/workspace/bad.png', mimeType: 'image/png', sizeBytes: 10 }]
          : undefined,
    }));

    const { host, root } = mount(
      createElement(TimelineView, {
        items: manyItems,
        resolveImageUrl,
        onOpenFileRef,
        hasMoreHistory: true,
        onLoadMoreHistory,
      }),
    );

    // Local pagination button + "全部" button
    expect(host.textContent).toContain('加载更早');
    clickButtonByText(host, '加载更早');
    expect(host.textContent).toContain('全部');
    clickButtonByText(host, '全部');

    // Now server history button shows
    clickButtonByText(host, '加载更早历史');
    expect(onLoadMoreHistory).toHaveBeenCalledTimes(1);

    rerender(
      root,
      createElement(TimelineView, {
        items: manyItems,
        resolveImageUrl,
        onOpenFileRef,
        hasMoreHistory: true,
        loadingMoreHistory: true,
        onLoadMoreHistory,
      }),
    );
    expect(host.textContent).toContain('加载中…');

    // Broken image falls back to icon badge
    const imgs = host.querySelectorAll<HTMLImageElement>('img');
    expect(imgs.length).toBeGreaterThanOrEqual(2);
    act(() => {
      imgs[0]!.dispatchEvent(new Event('error'));
    });

    // Open lightbox on working image, zoom in/out, open file ref, close via Escape/back/backdrop
    const viewImgBtn = host.querySelector<HTMLButtonElement>('button[aria-label="查看图片"]')!;
    act(() => {
      viewImgBtn.click();
    });
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();

    // Zoom in and out
    const zoomBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="放大图片"]')!;
    act(() => {
      zoomBtn.click();
    });
    expect(dialog.querySelector('button[aria-label="缩小图片"]')).not.toBeNull();
    act(() => {
      dialog.querySelector<HTMLButtonElement>('button[aria-label="缩小图片"]')!.click();
    });

    // Close via Escape
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Re-open, click 打开文件 -> closes lightbox and calls onOpenFileRef
    act(() => {
      viewImgBtn.click();
    });
    clickButtonByText(document.body.querySelector('[role="dialog"]')!, '打开文件');
    expect(onOpenFileRef).toHaveBeenCalledWith('/workspace/photo.png');

    // Re-open, close via Android back
    act(() => {
      viewImgBtn.click();
    });
    act(() => {
      window.__pdAndroidBack?.();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Re-open, close via backdrop click
    act(() => {
      viewImgBtn.click();
    });
    act(() => {
      (document.body.querySelector('[role="dialog"]') as HTMLElement).click();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Re-open, zoom with real bounding width (covers zoomWidthPx branch), click inner scroll backdrop to close
    let roCallback: (() => void) | null = null;
    class MockResizeObserver {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    act(() => {
      viewImgBtn.click();
    });
    const zoomDialog = document.body.querySelector('[role="dialog"]')!;
    const previewImg = zoomDialog.querySelector('img')!;
    vi.spyOn(previewImg, 'getBoundingClientRect').mockReturnValue({ width: 120, height: 80 } as DOMRect);
    act(() => {
      zoomDialog.querySelector<HTMLButtonElement>('button[aria-label="放大图片"]')!.click();
    });
    expect(previewImg.style.width).toBe('240px');
    // Click inner scroll wrapper directly (e.target === e.currentTarget) to close
    act(() => {
      previewImg.parentElement!.parentElement!.click();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Auto-close lightbox via hidden attribute, display:none, ResizeObserver, and detached host
    act(() => {
      viewImgBtn.click();
    });
    const hostDiv = Array.from(host.querySelectorAll<HTMLElement>('.flex.flex-col.items-end')).at(-1)!;
    await act(async () => {
      hostDiv.hidden = true;
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    hostDiv.hidden = false;

    act(() => {
      viewImgBtn.click();
    });
    await act(async () => {
      hostDiv.style.display = 'none';
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    hostDiv.style.display = '';

    act(() => {
      viewImgBtn.click();
    });
    let rectCount = 1;
    vi.spyOn(hostDiv, 'getClientRects').mockImplementation(
      () => (rectCount > 0 ? [{ width: 100, height: 40 }] : []) as unknown as DOMRectList,
    );
    act(() => {
      roCallback?.();
    });
    rectCount = 0;
    act(() => {
      roCallback?.();
    });
    // Also exercise detached host branch
    vi.unstubAllGlobals();

    // Click user message copy twice rapidly to clear prior timer
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const userCopyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="复制消息"]')!;
    await act(async () => {
      userCopyBtn.click();
      await Promise.resolve();
    });
    await act(async () => {
      userCopyBtn.click();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });

    // Prepending items on a fresh TimelineView when visibleCount >= oldLen && visibleCount < newLen reveals all immediately
    const midItems = manyItems.slice(0, 55);
    const fresh = mount(createElement(TimelineView, { items: midItems }));
    // Click load more -> visibleCount = 58 (>= 55)
    clickButtonByText(fresh.host, '加载更早 27 条记录');
    const prepended: TimelineItem[] = [
      ...Array.from({ length: 5 }, (_, i) => ({
        kind: 'user' as const,
        seq: -10 + i,
        timestamp: '2026-12-24T23:59:59Z',
        text: `older ${i}`,
      })),
      ...midItems,
    ];
    rerender(fresh.root, createElement(TimelineView, { items: prepended }));
    expect(fresh.host.textContent).toContain('older 0');

    // Close prior lightbox before edgeHost assertions
    const priorClose = document.body.querySelector<HTMLButtonElement>('button[aria-label="关闭图片预览"]');
    if (priorClose) {
      act(() => {
        priorClose.click();
      });
    }
    vi.unstubAllGlobals();

    // Re-render with edge-case user messages: file-only badge, blank attachment name, dup explicit, empty path, separator-less & empty-name Attached files line, copy failing
    const edgeUser: TimelineItem[] = [
      {
        kind: 'user',
        seq: 100,
        timestamp: '2026-12-25T00:00:00Z',
        text: '   \nAttached files:\n- lone-file.txt\n- : /workspace/noname.txt\n- dup.txt: /workspace/dup.txt\n',
        attachments: [
          { name: '', path: '/workspace/no-name.bin', mimeType: 'application/octet-stream', sizeBytes: 1 },
          { name: 'only-name.txt', path: '', mimeType: 'text/plain', sizeBytes: 1 },
          { name: 'only-name.txt', path: '', mimeType: 'text/plain', sizeBytes: 1 },
          { name: 'no-label.png', path: '/workspace/no-label.png', mimeType: 'image/png', sizeBytes: 1 },
        ],
      },
      {
        kind: 'user',
        seq: 102,
        timestamp: '2026-12-25T00:00:02Z',
        text: '   ',
        attachments: [
          { name: 'only.pdf', path: '/workspace/only.pdf', mimeType: 'application/pdf', sizeBytes: 1 },
        ],
      },
      {
        kind: 'user',
        seq: 101,
        timestamp: '2026-12-25T00:00:01Z',
        text: 'copy fail msg',
      },
    ];
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => false),
      configurable: true,
    });
    const edgeHost = mount(
      createElement(TimelineView, {
        items: edgeUser,
        resolveImageUrl: () => 'https://example.invalid/x.png',
      }),
    );
    expect(edgeHost.host.textContent).toContain('文件');
    await act(async () => {
      edgeHost.host.querySelector<HTMLButtonElement>('button[aria-label="复制消息"]')!.click();
      await Promise.resolve();
    });
    // Lightbox with zero-width rect, ResizeObserver detached & getClientRects 1->0, no onOpenFileRef & non-backdrop click
    let edgeRoCb: (() => void) | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          edgeRoCb = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const edgeBubbleHost = edgeHost.host.querySelector<HTMLElement>('.flex.flex-col.items-end')!;
    let edgeRects = 1;
    vi.spyOn(edgeBubbleHost, 'getClientRects').mockImplementation(
      () => (edgeRects > 0 ? [{ width: 100, height: 40 }] : []) as unknown as DOMRectList,
    );
    act(() => {
      edgeHost.host.querySelector<HTMLButtonElement>('button[aria-label="查看图片"]')!.click();
    });
    const edgeDialog = document.body.querySelector('[role="dialog"]')!;
    const edgeImg = edgeDialog.querySelector('img')!;
    vi.spyOn(edgeImg, 'getBoundingClientRect').mockReturnValue({ width: 0, height: 0 } as DOMRect);
    act(() => {
      edgeImg.click();
      edgeDialog.querySelector<HTMLButtonElement>('button[aria-label="放大图片"]')!.click();
    });
    expect(edgeImg.className).toContain('w-[200vw]');
    edgeRects = 0;
    act(() => {
      edgeRoCb?.();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    // Test detached hostRef check
    edgeRects = 1;
    act(() => {
      edgeHost.host.querySelector<HTMLButtonElement>('button[aria-label="查看图片"]')!.click();
    });
    const parent = edgeBubbleHost.parentElement!;
    edgeBubbleHost.remove();
    act(() => {
      edgeRoCb?.();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    parent.prepend(edgeBubbleHost);
    vi.unstubAllGlobals();

    // UserMessageBubble unmount while copyTimerRef is active clears timeout cleanly
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const userTimerHost = mount(
      createElement(TimelineView, {
        items: [{ kind: 'user', seq: 200, timestamp: '2026-12-25T00:00:00Z', text: 'timer test' }],
      }),
    );
    await act(async () => {
      userTimerHost.host.querySelector<HTMLButtonElement>('button[aria-label="复制消息"]')!.click();
      await Promise.resolve();
    });
    act(() => {
      userTimerHost.root.unmount();
    });
    activeCleanups.pop();
    userTimerHost.host.remove();

    // Shrinking back <= INITIAL_VISIBLE_ITEMS resets visibleCount cleanly
    rerender(fresh.root, createElement(TimelineView, { items: midItems.slice(0, 3) }));
    await flushPromises();
    expect(fresh.host.textContent).toContain('msg 1');
  });
});
