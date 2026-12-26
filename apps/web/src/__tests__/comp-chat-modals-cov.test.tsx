import type {
  AgentEngineInfo,
  ChatSession,
  CliPermissionsResponse,
  NativeSessionEntry,
} from '@pocket-deck/shared';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentChoiceModal } from '../components/AgentChoiceModal';
import {
  ImportNativeSessionsModal,
  NewSessionModal,
  SessionSettingsModal,
  SpawnHerdrModal,
} from '../components/chat/ChatModals';
import { ChatToolsSheet } from '../components/chat/ChatToolsSheet';
import { ModelPickerModal } from '../components/chat/ModelPickerModal';
import { QuickChatModal } from '../components/chat/QuickChatModal';
import type { AgentChoicePrompt } from '../lib/agent-choice';
import { __resetBackBridgeForTests } from '../lib/android-bridge';
import type { PocketDeckApi } from '../lib/api';
import { loadQuickChatState, saveQuickChatState } from '../lib/quick-chat-store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let activeCleanups: Array<() => void> = [];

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

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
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

async function flushPromises(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  localStorage.clear();
  __resetBackBridgeForTests();
  vi.unstubAllEnvs();
});

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('AgentChoiceModal', () => {
  const basePrompt: AgentChoicePrompt = {
    signature: 'sig-claude-1',
    source: 'screen',
    kind: 'approval',
    title: 'Allow bash command?',
    contextLines: ['pnpm test'],
    options: [
      {
        id: 'yes',
        index: 0,
        label: 'Allow once',
        description: 'Run command once',
        recommended: true,
        tone: 'confirm',
        keys: ['1', 'enter'],
      },
      {
        id: 'yes-plain',
        index: 1,
        label: 'Allow always',
        tone: 'confirm',
        keys: ['2', 'enter'],
      },
      {
        id: 'no',
        index: 2,
        label: 'Deny',
        tone: 'danger',
        keys: ['3', 'enter'],
      },
      {
        id: 'alt',
        index: 3,
        number: 4,
        label: 'Ask later',
        tone: 'neutral',
        keys: ['4', 'enter'],
      },
      {
        id: 'other',
        index: 4,
        label: 'Other response',
        isOther: true,
        tone: 'neutral',
        keys: ['5', 'enter'],
      },
    ],
    multiSelect: false,
    cursorIndex: 0,
    rawScreen: 'Allow bash command?\n> 1. Allow once',
  };

  it('returns null when closed or prompt is null and resets on signature change', () => {
    const props = {
      open: false,
      prompt: null as AgentChoicePrompt | null,
      agentLabel: 'claude-1',
      submitting: false,
      onSelectKeys: vi.fn(async () => {}),
      onSubmitCustomText: vi.fn(async () => {}),
      onCancel: vi.fn(async () => {}),
      onDismiss: vi.fn(),
    };
    const { host, root } = mount(createElement(AgentChoiceModal, props));
    expect(host.innerHTML).toBe('');

    rerender(root, createElement(AgentChoiceModal, { ...props, open: true, prompt: null }));
    expect(host.innerHTML).toBe('');

    rerender(root, createElement(AgentChoiceModal, { ...props, open: true, prompt: basePrompt }));
    expect(host.textContent).toContain('等待确认');
    expect(host.textContent).toContain('Allow bash command?');
    expect(host.textContent).toContain('pnpm test');
  });

  it('handles Claude approval options, Other custom text, raw screen toggle, cancel, dismiss, and terminal', async () => {
    const onSelectKeys = vi.fn(async () => {});
    const onSubmitCustomText = vi.fn(async () => {});
    const onCancel = vi.fn(async () => {});
    const onDismiss = vi.fn();
    const onOpenTerminal = vi.fn();
    const onStepKey = vi.fn(async () => {});
    const onRefreshScreen = vi.fn(async () => {});

    const { host } = mount(
      createElement(AgentChoiceModal, {
        open: true,
        prompt: basePrompt,
        agentLabel: 'claude-main',
        submitting: false,
        interactiveControls: true,
        onSelectKeys,
        onStepKey,
        onRefreshScreen,
        onSubmitCustomText,
        onCancel,
        onDismiss,
        onOpenTerminal,
      }),
    );

    // Clicking inside dialog card should not dismiss
    const card = host.querySelector('.pd-surface') as HTMLElement;
    act(() => {
      card.click();
    });
    expect(onDismiss).not.toHaveBeenCalled();

    // Single select option
    clickButtonByText(host, 'Allow once');
    expect(onSelectKeys).toHaveBeenCalledWith(['1', 'enter'], 'Allow once');

    // Interactive step controls
    clickButtonByText(host, '↑', true);
    expect(onStepKey).toHaveBeenCalledWith(['up']);

    // Refresh button
    clickButtonByText(host, '刷新');
    expect(onRefreshScreen).toHaveBeenCalledTimes(1);

    // Toggle Other option open, closed, and open again
    clickButtonByText(host, 'Other response');
    expect(host.querySelector('input[placeholder="输入自定义回复…"]')).not.toBeNull();
    clickButtonByText(host, 'Other response');
    expect(host.querySelector('input[placeholder="输入自定义回复…"]')).toBeNull();
    clickButtonByText(host, 'Other response');

    const input = host.querySelector<HTMLInputElement>('input[placeholder="输入自定义回复…"]')!;
    const form = input.closest('form')!;
    // Empty submit is ignored
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmitCustomText).not.toHaveBeenCalled();

    // Valid custom text submit
    act(() => {
      setInputValue(input, 'Use bun instead');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onSubmitCustomText).toHaveBeenCalledWith(['down', 'down', 'down', 'down'], 'Use bun instead');

    // Toggle raw terminal excerpt
    clickButtonByText(host, '查看终端原文');
    expect(host.querySelector('pre')?.textContent).toContain('Allow bash command?');
    clickButtonByText(host, '查看终端原文');
    expect(host.querySelector('pre')).toBeNull();

    // Footer actions
    clickButtonByText(host, '取消 (Esc)');
    expect(onCancel).toHaveBeenCalledTimes(1);
    clickButtonByText(host, '终端', true);
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    clickButtonByText(host, '先看对话');
    expect(onDismiss).toHaveBeenCalledTimes(1);
    const dialog = host.querySelector('[role="dialog"]') as HTMLElement;
    act(() => {
      dialog.click();
    });
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it('handles Codex multi-select prompts and submitting guards', async () => {
    const onSelectKeys = vi.fn(async () => {});
    const onSubmitCustomText = vi.fn(async () => {});
    const multiPrompt: AgentChoicePrompt = {
      signature: 'sig-codex-multi',
      source: 'transcript',
      kind: 'question',
      title: 'Select checks to run',
      contextLines: [],
      multiSelect: true,
      cursorIndex: 0,
      options: [
        { id: 'm1', index: 0, number: 1, label: 'Typecheck', checked: true, keys: ['space'] },
        { id: 'm2', index: 1, label: 'Unit tests', checked: false, keys: ['space'] },
        { id: 'm3', index: 2, label: 'Other', isOther: true, keys: ['space'] },
      ],
    };

    const { host, root } = mount(
      createElement(AgentChoiceModal, {
        open: true,
        prompt: multiPrompt,
        agentLabel: 'codex-1',
        submitting: false,
        onSelectKeys,
        onSubmitCustomText,
        onCancel: vi.fn(async () => {}),
        onDismiss: vi.fn(),
      }),
    );

    expect(host.textContent).toContain('请选择');
    // Toggle option 2 on
    clickButtonByText(host, 'Unit tests');
    expect(host.textContent).toContain('确认选择（2 项）');
    // Toggle option 1 off and option 2 off -> 0 selected
    clickButtonByText(host, 'Typecheck');
    clickButtonByText(host, 'Unit tests');
    expect(host.textContent).toContain('确认提交');
    await act(async () => {
      clickButtonByText(host, '确认提交');
      await Promise.resolve();
    });
    expect(onSelectKeys).toHaveBeenCalledWith(['space', 'enter'], '已确认选择');

    // Toggle option 2 on and open custom input, then re-render with submitting=true
    clickButtonByText(host, 'Unit tests');
    clickButtonByText(host, 'Other');
    rerender(
      root,
      createElement(AgentChoiceModal, {
        open: true,
        prompt: multiPrompt,
        agentLabel: 'codex-1',
        submitting: true,
        onSelectKeys,
        onSubmitCustomText,
        onCancel: vi.fn(async () => {}),
        onDismiss: vi.fn(),
      }),
    );
    expect(host.querySelectorAll('.animate-spin').length).toBeGreaterThanOrEqual(2);
    // Disabled buttons still tested via direct event dispatch check when submitting
    const confirmBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认选择'),
    )!;
    expect(confirmBtn.disabled).toBe(true);
    // Submitting with custom form does nothing
    const customInput = host.querySelector<HTMLInputElement>('input[placeholder="输入自定义回复…"]')!;
    act(() => {
      setInputValue(customInput, 'custom');
    });
    act(() => {
      customInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmitCustomText).not.toHaveBeenCalled();

    // Verify interactive fallback view with header and step keys
    const interactivePrompt: AgentChoicePrompt = {
      signature: 'sig-interactive',
      source: 'screen',
      kind: 'interactive',
      title: 'Codex Approvals Menu',
      contextLines: [],
      options: [],
      multiSelect: false,
      cursorIndex: null,
      rawScreen: 'Select approval mode',
    };
    const onStepKey = vi.fn(async () => {});
    rerender(
      root,
      createElement(AgentChoiceModal, {
        open: true,
        prompt: interactivePrompt,
        agentLabel: 'codex-tui',
        submitting: false,
        onSelectKeys,
        onStepKey,
        onSubmitCustomText,
        onCancel: vi.fn(async () => {}),
        onDismiss: vi.fn(),
      }),
    );
    expect(host.textContent).toContain('交互设置');
    expect(host.querySelector('pre')?.textContent).toContain('Select approval mode');
    clickButtonByText(host, 'Tab', true);
    expect(onStepKey).toHaveBeenCalledWith(['tab']);
    clickButtonByText(host, '确认选择 (Enter)');
    expect(onSelectKeys).toHaveBeenCalledWith(['enter'], '确认');

    // Interactive fallback with custom header and refresh button when interactiveControls=false
    rerender(
      root,
      createElement(AgentChoiceModal, {
        open: true,
        prompt: { ...interactivePrompt, signature: 'sig-hdr', header: '审批设置' },
        agentLabel: 'codex-tui',
        submitting: false,
        interactiveControls: false,
        onRefreshScreen: vi.fn(async () => {}),
        onSelectKeys,
        onSubmitCustomText,
        onCancel: vi.fn(async () => {}),
        onDismiss: vi.fn(),
      }),
    );
    expect(host.textContent).toContain('审批设置');
    expect(host.textContent).toContain('刷新');

    // Non-interactive confirm kind with plain neutral option lacking number
    rerender(
      root,
      createElement(AgentChoiceModal, {
        open: true,
        prompt: {
          signature: 'sig-confirm-plain',
          source: 'screen',
          kind: 'confirm',
          title: 'Proceed?',
          contextLines: [],
          multiSelect: false,
          cursorIndex: null,
          options: [{ id: 'p1', index: 0, label: 'Continue', tone: 'neutral', keys: ['enter'] }],
        },
        agentLabel: 'claude-1',
        submitting: false,
        onSelectKeys,
        onSubmitCustomText,
        onCancel: vi.fn(async () => {}),
        onDismiss: vi.fn(),
      }),
    );
    expect(host.textContent).toContain('等待确认');
    expect(host.textContent).toContain('Continue');
  });

  it('guards handlers when submitting is true even via direct React props', async () => {
    const onSelectKeys = vi.fn(async () => {});
    const { host } = mount(
      createElement(AgentChoiceModal, {
        open: true,
        prompt: { ...basePrompt, multiSelect: true, signature: 'sig-guard' },
        agentLabel: 'claude-1',
        submitting: true,
        onSelectKeys,
        onSubmitCustomText: vi.fn(async () => {}),
        onCancel: vi.fn(async () => {}),
        onDismiss: vi.fn(),
      }),
    );
    const buttons = Array.from(host.querySelectorAll('button'));
    const optBtn = buttons.find((b) => b.textContent?.includes('Allow once'))!;
    const confirmBtn = buttons.find((b) => b.textContent?.includes('确认'))!;
    const reactPropsKey = Object.keys(optBtn).find((k) => k.startsWith('__reactProps$'))!;
    await act(async () => {
      await (optBtn as unknown as Record<string, { onClick: () => unknown }>)[reactPropsKey]!.onClick();
      await (confirmBtn as unknown as Record<string, { onClick: () => unknown }>)[reactPropsKey]!.onClick();
    });
    expect(onSelectKeys).not.toHaveBeenCalled();
  });
});

describe('ChatModals', () => {
  const suggestions = [
    {
      path: '/workspace/app',
      name: 'app',
      parentPath: '/workspace',
      shortPath: '/workspace/app',
      activeAgents: 1,
      isCurrent: true,
      isRecent: true,
    },
    {
      path: '/workspace/api',
      name: 'api',
      parentPath: '/workspace',
      shortPath: '/workspace/api',
      activeAgents: 0,
      isCurrent: false,
      isRecent: true,
    },
  ];

  const claudeSession: ChatSession = {
    id: 's-claude',
    title: 'Claude Refactor',
    engine: 'claude',
    cwd: '/workspace/app',
    mode: 'accept-edits',
    model: 'sonnet',
    status: 'idle',
    lastSeq: 0,
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
  };

  it('SessionSettingsModal handles closed, claude/codex model toggles, shell hiding, saving, and submit', () => {
    const onChangeMode = vi.fn();
    const onChangeModel = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const onClose = vi.fn();

    const { host, root } = mount(
      createElement(SessionSettingsModal, {
        open: false,
        session: claudeSession,
        mode: 'accept-edits',
        model: 'sonnet',
        saving: false,
        onChangeMode,
        onChangeModel,
        onSubmit,
        onClose,
      }),
    );
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(SessionSettingsModal, {
        open: true,
        session: null,
        mode: 'accept-edits',
        model: 'sonnet',
        saving: false,
        onChangeMode,
        onChangeModel,
        onSubmit,
        onClose,
      }),
    );
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(SessionSettingsModal, {
        open: true,
        session: claudeSession,
        mode: 'accept-edits',
        model: 'sonnet',
        saving: false,
        onChangeMode,
        onChangeModel,
        onSubmit,
        onClose,
      }),
    );
    const form = host.querySelector('form')!;
    act(() => {
      form.click();
    });
    expect(onClose).not.toHaveBeenCalled();

    clickButtonByText(host, 'Plan', true);
    expect(onChangeMode).toHaveBeenCalledWith('plan');

    // Toggle selected model slug off, and unselected on
    clickButtonByText(host, 'sonnet', true);
    expect(onChangeModel).toHaveBeenCalledWith('');
    clickButtonByText(host, 'opus', true);
    expect(onChangeModel).toHaveBeenCalledWith('opus');

    const modelInput = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => {
      setInputValue(modelInput, 'haiku');
    });
    expect(onChangeModel).toHaveBeenCalledWith('haiku');

    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Codex session + saving state
    rerender(
      root,
      createElement(SessionSettingsModal, {
        open: true,
        session: { ...claudeSession, engine: 'codex', model: 'o3' },
        mode: 'auto',
        model: 'o3',
        saving: true,
        onChangeMode,
        onChangeModel,
        onSubmit,
        onClose,
      }),
    );
    expect(host.querySelector('.animate-spin')).not.toBeNull();
    clickButtonByText(host, 'gpt-5.4', true);
    expect(onChangeModel).toHaveBeenCalledWith('gpt-5.4');

    // Shell hides model controls
    rerender(
      root,
      createElement(SessionSettingsModal, {
        open: true,
        session: { ...claudeSession, engine: 'shell' },
        mode: 'default',
        model: '',
        saving: false,
        onChangeMode,
        onChangeModel,
        onSubmit,
        onClose,
      }),
    );
    expect(host.querySelector('input[type="text"]')).toBeNull();

    // Backdrop and X close
    (host.firstElementChild as HTMLElement).click();
    expect(onClose).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('NewSessionModal handles fallback engines, serverInfo engines, shell, and creation flow', () => {
    const onChangeEngine = vi.fn();
    const onChangeCwd = vi.fn();
    const onChangeMode = vi.fn();
    const onChangeTitle = vi.fn();
    const onChangeModel = vi.fn();
    const onOpenDirBrowser = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const onClose = vi.fn();

    const { host, root } = mount(
      createElement(NewSessionModal, {
        open: false,
        serverInfo: null,
        engine: 'codex',
        cwd: '/workspace/app',
        mode: 'accept-edits',
        title: '',
        model: 'o3',
        creating: false,
        workspaceSuggestions: suggestions,
        onChangeEngine,
        onChangeCwd,
        onChangeMode,
        onChangeTitle,
        onChangeModel,
        onOpenDirBrowser,
        onSubmit,
        onClose,
      }),
    );
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(NewSessionModal, {
        open: true,
        serverInfo: null,
        engine: 'codex',
        cwd: '/workspace/app',
        mode: 'accept-edits',
        title: '',
        model: 'o3',
        creating: false,
        workspaceSuggestions: suggestions,
        onChangeEngine,
        onChangeCwd,
        onChangeMode,
        onChangeTitle,
        onChangeModel,
        onOpenDirBrowser,
        onSubmit,
        onClose,
      }),
    );

    const form = host.querySelector('form')!;
    act(() => {
      form.click();
    });
    expect(onClose).not.toHaveBeenCalled();

    clickButtonByText(host, 'Claude Code');
    expect(onChangeEngine).toHaveBeenCalledWith('claude');
    clickButtonByText(host, 'Auto', true);
    expect(onChangeMode).toHaveBeenCalledWith('auto');
    clickButtonByText(host, 'o3', true);
    expect(onChangeModel).toHaveBeenCalledWith('');
    clickButtonByText(host, 'gpt-5.4', true);
    expect(onChangeModel).toHaveBeenCalledWith('gpt-5.4');

    const titleInput = host.querySelector<HTMLInputElement>('input[placeholder="标题 (可选)"]')!;
    const modelInput = host.querySelector<HTMLInputElement>('input[placeholder="模型 (可选)"]')!;
    act(() => {
      setInputValue(titleInput, 'Codex task');
      setInputValue(modelInput, 'gpt-5.3-codex');
    });
    expect(onChangeTitle).toHaveBeenCalledWith('Codex task');
    expect(onChangeModel).toHaveBeenCalledWith('gpt-5.3-codex');

    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Custom serverInfo with unavailable engine + shell + creating=true
    const customEngines: AgentEngineInfo[] = [
      {
        id: 'claude',
        label: 'Claude Code',
        available: true,
        supportsResume: true,
        supportsImages: true,
        modes: ['default', 'plan', 'accept-edits', 'auto'],
        version: '2.0',
      },
      {
        id: 'codex',
        label: 'Codex',
        available: false,
        supportsResume: true,
        supportsImages: true,
        modes: ['default', 'plan', 'accept-edits', 'auto'],
      },
      {
        id: 'shell',
        label: 'Shell',
        available: true,
        supportsResume: false,
        supportsImages: false,
        modes: ['default'],
      },
    ];
    rerender(
      root,
      createElement(NewSessionModal, {
        open: true,
        serverInfo: {
          version: '1.0',
          hostname: 'host',
          platform: 'linux',
          arch: 'x64',
          allowedRoot: '/workspace',
          defaultCwd: '/workspace/app',
          workspaces: ['/workspace/app'],
          engines: customEngines,
          sshHosts: [],
          herdr: { available: true, running: true, sessions: [], workspaces: [], panes: [], agents: [] },
          tailscale: { available: false, online: false, peers: [] },
          system: {
            cpuCount: 2,
            loadAvg: [0, 0, 0],
            memTotalBytes: 1,
            memUsedBytes: 1,
            uptimeSec: 1,
            gpus: [],
            tmuxSessions: [],
          },
        },
        engine: 'shell',
        cwd: '/workspace/app',
        mode: 'default',
        title: 'sh',
        model: '',
        creating: true,
        workspaceSuggestions: suggestions,
        onChangeEngine,
        onChangeCwd,
        onChangeMode,
        onChangeTitle,
        onChangeModel,
        onOpenDirBrowser,
        onSubmit,
        onClose,
      }),
    );
    expect(host.querySelector('.animate-spin')).not.toBeNull();
    expect(host.textContent).not.toContain('gpt-5.4');

    (host.firstElementChild as HTMLElement).click();
    expect(onClose).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('SpawnHerdrModal handles claude/codex spawning, availability dots, error, and empty cwd', () => {
    const onChangeKind = vi.fn();
    const onChangeLabel = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const onClose = vi.fn();

    const { host, root } = mount(
      createElement(SpawnHerdrModal, {
        open: false,
        kind: 'codex',
        cwd: '',
        label: '',
        spawning: false,
        error: null,
        workspaceSuggestions: suggestions,
        onChangeKind,
        onChangeCwd: vi.fn(),
        onChangeLabel,
        onOpenDirBrowser: vi.fn(),
        onSubmit,
        onClose,
      }),
    );
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(SpawnHerdrModal, {
        open: true,
        kind: 'codex',
        engines: undefined,
        cwd: '',
        label: '',
        spawning: false,
        error: null,
        workspaceSuggestions: suggestions,
        onChangeKind,
        onChangeCwd: vi.fn(),
        onChangeLabel,
        onOpenDirBrowser: vi.fn(),
        onSubmit,
        onClose,
      }),
    );
    const form = host.querySelector('form')!;
    act(() => {
      form.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('input[placeholder="默认：目录名"]')).not.toBeNull();

    clickButtonByText(host, 'claude', true);
    expect(onChangeKind).toHaveBeenCalledWith('claude');
    act(() => {
      setInputValue(host.querySelector<HTMLInputElement>('input[placeholder="默认：目录名"]')!, 'worker');
    });
    expect(onChangeLabel).toHaveBeenCalledWith('worker');

    rerender(
      root,
      createElement(SpawnHerdrModal, {
        open: true,
        kind: 'claude',
        engines: [
          {
            id: 'claude',
            label: 'Claude Code',
            available: true,
            supportsResume: true,
            supportsImages: true,
            modes: ['default', 'plan', 'accept-edits', 'auto'],
          },
          {
            id: 'codex',
            label: 'Codex',
            available: false,
            supportsResume: true,
            supportsImages: true,
            modes: ['default', 'plan', 'accept-edits', 'auto'],
          },
        ],
        cwd: '/workspace/app',
        label: 'worker',
        spawning: true,
        error: 'spawn failed',
        workspaceSuggestions: suggestions,
        onChangeKind,
        onChangeCwd: vi.fn(),
        onChangeLabel,
        onOpenDirBrowser: vi.fn(),
        onSubmit,
        onClose,
      }),
    );
    expect(host.textContent).toContain('spawn failed');
    expect(host.textContent).toContain('启动中…');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="默认：app"]')).not.toBeNull();

    (host.firstElementChild as HTMLElement).click();
    expect(onClose).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('ImportNativeSessionsModal handles loading, empty, claude/codex filtering, search, and import', () => {
    const onChangeQuery = vi.fn();
    const onChangeFilter = vi.fn();
    const onImport = vi.fn();
    const onClose = vi.fn();

    const entries: NativeSessionEntry[] = [
      {
        engine: 'claude',
        nativeSessionId: 'cl-1',
        title: 'Claude Debug',
        cwd: '/workspace/app',
        updatedAt: new Date().toISOString(),
        transcriptPath: '/workspace/cl-1.jsonl',
      },
      {
        engine: 'codex',
        nativeSessionId: 'cx-2',
        title: 'Codex Patch',
        cwd: '',
        updatedAt: new Date(Date.now() - 3600_000).toISOString(),
        transcriptPath: '/workspace/cx-2.jsonl',
      },
    ];

    const { host, root } = mount(
      createElement(ImportNativeSessionsModal, {
        open: false,
        loading: false,
        query: '',
        filter: 'all',
        entries,
        importingId: null,
        onChangeQuery,
        onChangeFilter,
        onImport,
        onClose,
      }),
    );
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(ImportNativeSessionsModal, {
        open: true,
        loading: true,
        query: '',
        filter: 'all',
        entries: [],
        importingId: null,
        onChangeQuery,
        onChangeFilter,
        onImport,
        onClose,
      }),
    );
    expect(host.textContent).toContain('扫描中…');

    rerender(
      root,
      createElement(ImportNativeSessionsModal, {
        open: true,
        loading: false,
        query: 'nope',
        filter: 'codex',
        entries: [],
        importingId: null,
        onChangeQuery,
        onChangeFilter,
        onImport,
        onClose,
      }),
    );
    expect(host.textContent).toContain('未找到匹配的会话');

    rerender(
      root,
      createElement(ImportNativeSessionsModal, {
        open: true,
        loading: false,
        query: '',
        filter: 'all',
        entries,
        importingId: 'cl-1',
        onChangeQuery,
        onChangeFilter,
        onImport,
        onClose,
      }),
    );
    expect(host.textContent).toContain('导入中…');
    expect(host.textContent).toContain('cx-2');

    act(() => {
      setInputValue(host.querySelector<HTMLInputElement>('input[placeholder="搜索标题或路径…"]')!, 'codex');
    });
    expect(onChangeQuery).toHaveBeenCalledWith('codex');
    clickButtonByText(host, 'codex', true);
    expect(onChangeFilter).toHaveBeenCalledWith('codex');
    clickButtonByText(host, '导入', true);
    expect(onImport).toHaveBeenCalledWith(entries[1]);
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ModelPickerModal', () => {
  it('supports closed state, claude/codex/agy presets, switching spinner, and custom model input', () => {
    const onChangeCustomModelInput = vi.fn();
    const onSelectModel = vi.fn();
    const onClose = vi.fn();

    const { host, root } = mount(
      createElement(ModelPickerModal, {
        open: false,
        engine: 'codex',
        switchingModelId: null,
        customModelInput: '',
        onChangeCustomModelInput,
        onSelectModel,
        onClose,
      }),
    );
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(ModelPickerModal, {
        open: true,
        engine: 'codex',
        currentModel: { id: 'gpt-5.4', label: 'GPT-5.4' },
        switchingModelId: 'o3',
        customModelInput: '   ',
        onChangeCustomModelInput,
        onSelectModel,
        onClose,
      }),
    );
    expect(host.textContent).toContain('当前');
    expect(host.querySelector('.animate-spin')).not.toBeNull();

    // Stop propagation on inner card
    act(() => {
      (host.querySelector('.pd-surface') as HTMLElement).click();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Blank custom input ignored on submit
    const form = host.querySelector('form')!;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSelectModel).not.toHaveBeenCalled();

    // Non-busy claude selection + custom model submit
    rerender(
      root,
      createElement(ModelPickerModal, {
        open: true,
        engine: 'claude',
        currentModel: { id: 'opus', label: 'Claude Opus' },
        switchingModelId: null,
        customModelInput: 'claude-custom-1',
        onChangeCustomModelInput,
        onSelectModel,
        onClose,
      }),
    );
    clickButtonByText(host, 'Claude Sonnet');
    expect(onSelectModel).toHaveBeenCalledWith('sonnet', 'Claude Sonnet');

    const input = host.querySelector<HTMLInputElement>('input[placeholder="或输入自定义模型 ID…"]')!;
    act(() => {
      setInputValue(input, 'claude-next');
    });
    expect(onChangeCustomModelInput).toHaveBeenCalledWith('claude-next');
    act(() => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSelectModel).toHaveBeenCalledWith('claude-custom-1');

    // AGY preset with tier suffix
    rerender(
      root,
      createElement(ModelPickerModal, {
        open: true,
        engine: 'agy',
        switchingModelId: null,
        customModelInput: '',
        onChangeCustomModelInput,
        onSelectModel,
        onClose,
      }),
    );
    clickButtonByText(host, 'Gemini Helium');
    expect(onSelectModel).toHaveBeenCalledWith('gemini-helium-xhigh', 'Gemini Helium (XHigh)');

    (host.querySelector('[role="dialog"]') as HTMLElement).click();
    expect(onClose).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('ChatToolsSheet', () => {
  function makePermRes(
    overrides: Partial<CliPermissionsResponse & { changed?: boolean }> = {},
  ): CliPermissionsResponse & { changed?: boolean } {
    return {
      engine: 'codex',
      scope: 'global',
      supported: true,
      filePath: '~/.codex/rules/default.rules',
      exists: true,
      allow: ['git status'],
      deny: ['rm -rf'],
      changed: true,
      ...overrides,
    };
  }

  it('manages Codex global and project default.rules, escape navigation, and error handling', async () => {
    let codexGlobalAllow = ['git status'];
    let codexProjectAllow = ['pnpm test'];
    let codexDeny = ['rm -rf'];
    let failGet: unknown = null;
    let failAdd: unknown = null;
    let failRemove: unknown = null;
    let addChanged = true;

    const api = {
      getCliPermissions: vi.fn(async (_engine: string, scope: string, cwd?: string) => {
        if (failGet !== null) throw failGet;
        return makePermRes({
          engine: 'codex',
          scope: scope as 'global' | 'project',
          filePath:
            scope === 'project' ? `${cwd}/.codex/rules/default.rules` : '~/.codex/rules/default.rules',
          allow: scope === 'project' ? [...codexProjectAllow] : [...codexGlobalAllow],
          deny: [...codexDeny],
          toolPermission: 'on-request',
        });
      }),
      addCliPermissionRule: vi.fn(async (req: { scope: string; kind: string; rule: string }) => {
        if (failAdd !== null) throw failAdd;
        if (addChanged) {
          if (req.kind === 'allow') {
            if (req.scope === 'project') codexProjectAllow = [...codexProjectAllow, req.rule];
            else codexGlobalAllow = [...codexGlobalAllow, req.rule];
          } else {
            codexDeny = [...codexDeny, req.rule];
          }
        }
        return makePermRes({
          engine: 'codex',
          scope: req.scope as 'global' | 'project',
          allow: req.scope === 'project' ? [...codexProjectAllow] : [...codexGlobalAllow],
          deny: [...codexDeny],
          changed: addChanged,
        });
      }),
      removeCliPermissionRule: vi.fn(async (req: { scope: string; kind: string; rule: string }) => {
        if (failRemove !== null) throw failRemove;
        if (req.kind === 'allow') {
          if (req.scope === 'project') codexProjectAllow = codexProjectAllow.filter((r) => r !== req.rule);
          else codexGlobalAllow = codexGlobalAllow.filter((r) => r !== req.rule);
        } else {
          codexDeny = codexDeny.filter((r) => r !== req.rule);
        }
        return makePermRes({
          engine: 'codex',
          scope: req.scope as 'global' | 'project',
          allow: req.scope === 'project' ? [...codexProjectAllow] : [...codexGlobalAllow],
          deny: [...codexDeny],
          changed: true,
        });
      }),
    } as unknown as PocketDeckApi;

    const onClose = vi.fn();
    const onOpenModelPicker = vi.fn();
    const onRunCompact = vi.fn();
    const onRunClear = vi.fn();
    const onSelectSlashCommand = vi.fn();
    const onToast = vi.fn();

    const { host, root } = mount(
      createElement(ChatToolsSheet, {
        open: false,
        initialView: 'main',
        mode: 'herdr',
        engine: 'codex',
        cwd: '/workspace/app',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact,
        onRunClear,
        onSelectSlashCommand,
        onToast,
      }),
    );
    expect(host.innerHTML).toBe('');

    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'main',
        mode: 'herdr',
        engine: 'codex',
        cwd: '/workspace/app',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact,
        onRunClear,
        onSelectSlashCommand,
        onToast,
      }),
    );

    // Before permData resolves, summary falls back
    expect(host.textContent).toContain('免终端增删规则');
    await flushPromises();

    // Inner card click does not close
    act(() => {
      (host.querySelector('.pd-surface') as HTMLElement).click();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Core action cards
    clickButtonByText(host, '切换模型');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenModelPicker).toHaveBeenCalledTimes(1);
    clickButtonByText(host, '压缩上下文');
    expect(onRunCompact).toHaveBeenCalledTimes(1);
    clickButtonByText(host, '清空新对话');
    expect(onRunClear).not.toHaveBeenCalled();
    clickButtonByText(host, '再点确认清空');
    expect(onRunClear).toHaveBeenCalledTimes(1);

    // Quick slash command button
    clickButtonByText(host, '/diff');
    expect(onSelectSlashCommand).toHaveBeenCalledWith(expect.objectContaining({ command: '/diff' }));

    // Enter permissions sub-view
    clickButtonByText(host, '权限规则');
    expect(host.textContent).toContain('全局 (~/.codex)');
    expect(host.textContent).toContain('本项目 (.codex)');
    expect(host.textContent).toContain('on-request');

    // Escape returns from permissions to main when initialView === 'main'
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(host.textContent).toContain('切换模型');

    // Enter again and use back arrow
    clickButtonByText(host, '权限规则');
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="返回快捷工具"]')!.click();
    });
    expect(host.textContent).toContain('切换模型');

    // Escape on main closes sheet
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalled();

    // Re-enter permissions and switch to project scope; test add/remove in project scope
    clickButtonByText(host, '权限规则');
    clickButtonByText(host, '本项目 (.codex)');
    // Clicking deny while project rules are still loading hits permData?.deny ?? []
    clickButtonByText(host, '拒绝 Deny');
    clickButtonByText(host, '允许 Allow');
    await flushPromises();
    expect(api.getCliPermissions).toHaveBeenCalledWith('codex', 'project', '/workspace/app');
    expect(host.textContent).toContain('pnpm test');
    const projInput = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => {
      setInputValue(projInput, 'git diff');
    });
    await act(async () => {
      projInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="移除规则 git diff"]')!.click();
      await Promise.resolve();
    });
    expect(api.addCliPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({ engine: 'codex', scope: 'project', cwd: '/workspace/app', rule: 'git diff' }),
    );
    expect(api.removeCliPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({ engine: 'codex', scope: 'project', cwd: '/workspace/app', rule: 'git diff' }),
    );

    // Switch back to global scope
    clickButtonByText(host, '全局 (~/.codex)');
    await flushPromises();
    expect(api.getCliPermissions).toHaveBeenCalledWith('codex', 'global', undefined);

    // Add duplicate rule (changed: false) via form submit, and ignore blank submit
    const ruleInput = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => {
      ruleInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    addChanged = false;
    act(() => {
      setInputValue(ruleInput, 'git status');
    });
    await act(async () => {
      ruleInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('该规则已存在', 'ok');

    // Switch to deny tab and add a deny rule
    clickButtonByText(host, '拒绝 Deny');
    addChanged = true;
    act(() => {
      setInputValue(ruleInput, 'sudo rm');
    });
    await act(async () => {
      ruleInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('已添加拒绝规则：sudo rm', 'ok');

    // Error handling: add/remove with Error and non-Error
    failAdd = new Error('write denied');
    act(() => {
      setInputValue(ruleInput, 'curl bad');
    });
    await act(async () => {
      ruleInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('write denied');

    failAdd = 'raw-add-err';
    await act(async () => {
      ruleInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('添加规则失败');
    failAdd = null;

    failRemove = new Error('rm failed');
    const rmBtn = host.querySelector<HTMLButtonElement>('button[aria-label="移除规则 rm -rf"]')!;
    await act(async () => {
      rmBtn.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('rm failed');

    failRemove = 'raw-rm-err';
    await act(async () => {
      rmBtn.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('移除规则失败');
    failRemove = null;

    // Successfully remove all deny rules to trigger empty state
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="移除规则 rm -rf"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="移除规则 sudo rm"]')!.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('暂无拒绝规则');

    // Back to allow tab and empty it
    clickButtonByText(host, '允许 Allow');
    for (const btn of Array.from(
      host.querySelectorAll<HTMLButtonElement>('button[aria-label^="移除规则 "]'),
    )) {
      await act(async () => {
        btn.click();
        await Promise.resolve();
      });
    }
    expect(host.textContent).toContain('暂无允许规则');

    // Loading failure with Error and non-Error
    failGet = new Error('load fail');
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'permissions',
        mode: 'herdr',
        engine: 'codex',
        cwd: undefined,
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact,
        onRunClear,
        onSelectSlashCommand,
      }),
    );
    await flushPromises();
    expect(host.textContent).toContain('load fail');

    failGet = 'raw-load-err';
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'permissions',
        mode: 'herdr',
        engine: 'claude',
        cwd: undefined,
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact,
        onRunClear,
        onSelectSlashCommand,
      }),
    );
    await flushPromises();
    expect(host.textContent).toContain('读取权限规则失败');

    // Escape when initialView === 'permissions' closes directly
    const closeBefore = onClose.mock.calls.length;
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(closeBefore + 1);
  });

  it('supports Claude wrapped rule suggestion, managed mode, pending spinners, and non-rule engine fallback', async () => {
    let resolveAdd!: (val: CliPermissionsResponse & { changed: boolean }) => void;
    let resolveRemove!: (val: CliPermissionsResponse & { changed: boolean }) => void;
    let resolveGet!: (val: CliPermissionsResponse) => void;

    const api = {
      getCliPermissions: vi.fn(
        () =>
          new Promise<CliPermissionsResponse>((res) => {
            resolveGet = res;
          }),
      ),
      addCliPermissionRule: vi.fn(
        () =>
          new Promise<CliPermissionsResponse & { changed: boolean }>((res) => {
            resolveAdd = res;
          }),
      ),
      removeCliPermissionRule: vi.fn(
        () =>
          new Promise<CliPermissionsResponse & { changed: boolean }>((res) => {
            resolveRemove = res;
          }),
      ),
    } as unknown as PocketDeckApi;

    const onClose = vi.fn();
    const onOpenModelPicker = vi.fn();
    const onSelectSlashCommand = vi.fn();
    const onSwitchManagedMode = vi.fn();

    const { host, root } = mount(
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'permissions',
        mode: 'herdr',
        engine: 'claude',
        cwd: '/workspace/app',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact: vi.fn(),
        onRunClear: vi.fn(),
        onSelectSlashCommand,
      }),
    );

    // Pending initial load shows spinner and Claude fallback path
    expect(host.textContent).toContain('读取规则中…');
    expect(host.textContent).toContain('~/.claude/settings.json');
    expect(host.textContent).toContain('全局 (~/.claude)');
    expect(host.textContent).toContain('本项目 (.claude)');

    // Pending Codex project scope fallback path check
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'permissions',
        mode: 'herdr',
        engine: 'codex',
        cwd: '/workspace/app',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact: vi.fn(),
        onRunClear: vi.fn(),
        onSelectSlashCommand,
      }),
    );
    clickButtonByText(host, '本项目 (.codex)');
    expect(host.textContent).toContain('.codex/rules/default.rules');

    // Back to Claude with loaded data
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'permissions',
        mode: 'herdr',
        engine: 'claude',
        cwd: '/workspace/app',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact: vi.fn(),
        onRunClear: vi.fn(),
        onSelectSlashCommand,
      }),
    );
    await act(async () => {
      resolveGet({
        engine: 'claude',
        scope: 'global',
        supported: true,
        filePath: '',
        exists: true,
        allow: ['Read'],
        deny: [],
      });
      await Promise.resolve();
    });

    // Wrapped suggestion appears for bare command; submitting exact input shows saving spinner + concurrent guard
    const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => {
      setInputValue(input, 'pytest');
    });
    const wrappedBtn = clickButtonByText(host, 'Bash(pytest)');
    // Match input to permSavingRule so submit button renders spinner while saving
    act(() => {
      setInputValue(input, 'Bash(pytest)');
    });
    expect(host.querySelector('.animate-spin')).not.toBeNull();
    // Concurrent add/remove ignored while permSavingRule is active
    const presetBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'pytest',
    )!;
    const presetPropsKey = Object.keys(presetBtn).find((k) => k.startsWith('__reactProps$'))!;
    const rmBtn = host.querySelector<HTMLButtonElement>('button[aria-label="移除规则 Read"]')!;
    const rmPropsKey = Object.keys(rmBtn).find((k) => k.startsWith('__reactProps$'))!;
    await act(async () => {
      await (presetBtn as unknown as Record<string, { onClick: () => unknown }>)[presetPropsKey]!.onClick();
      await (rmBtn as unknown as Record<string, { onClick: () => unknown }>)[rmPropsKey]!.onClick();
    });
    expect(wrappedBtn).toBeTruthy();
    expect(api.addCliPermissionRule).toHaveBeenCalledTimes(1);
    expect(api.removeCliPermissionRule).toHaveBeenCalledTimes(0);

    await act(async () => {
      resolveAdd({
        engine: 'claude',
        scope: 'global',
        supported: true,
        filePath: '~/.claude/settings.json',
        exists: true,
        allow: ['Read', 'Bash(pytest)'],
        deny: [],
        changed: true,
      });
      await Promise.resolve();
    });

    // Pending remove spinner
    act(() => {
      rmBtn.click();
    });
    expect(rmBtn.querySelector('.animate-spin')).not.toBeNull();
    await act(async () => {
      resolveRemove({
        engine: 'claude',
        scope: 'global',
        supported: true,
        filePath: '~/.claude/settings.json',
        exists: true,
        allow: ['Bash(pytest)'],
        deny: [],
        changed: true,
      });
      await Promise.resolve();
    });

    // AGY without filePath triggers AGY fallback path in footer
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'permissions',
        mode: 'herdr',
        engine: 'agy',
        cwd: '/workspace/app',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact: vi.fn(),
        onRunClear: vi.fn(),
        onSelectSlashCommand,
      }),
    );
    expect(host.textContent).toContain('~/.gemini/antigravity-cli/settings.json');
    await act(async () => {
      resolveGet({
        engine: 'agy',
        scope: 'global',
        supported: true,
        filePath: '~/.gemini/antigravity-cli/settings.json',
        exists: true,
        allow: ['command(git status)'],
        deny: [],
      });
      await Promise.resolve();
    });

    // Managed mode with engine undefined / shell / claude
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'main',
        mode: 'managed',
        engine: 'claude',
        currentManagedMode: 'plan',
        isWorking: true,
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact: vi.fn(),
        onRunClear: vi.fn(),
        onSelectSlashCommand,
        onSwitchManagedMode,
      }),
    );
    clickButtonByText(host, '会话设置');
    expect(onOpenModelPicker).toHaveBeenCalledTimes(1);
    clickButtonByText(host, '全自动');
    expect(onSwitchManagedMode).toHaveBeenCalledWith('auto');

    // Non-rule engine fallback (e.g. opencode) even when initialView === 'permissions'
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'permissions',
        mode: 'managed',
        engine: 'opencode',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact: vi.fn(),
        onRunClear: vi.fn(),
        onSelectSlashCommand,
      }),
    );
    expect(host.textContent).toContain('打开 /approvals');
    expect(host.textContent).toContain('accept-edits');
    clickButtonByText(host, '权限规则');
    expect(onSelectSlashCommand).toHaveBeenCalledWith(expect.objectContaining({ command: '/approvals' }));

    // Undefined engine default label
    rerender(
      root,
      createElement(ChatToolsSheet, {
        open: true,
        initialView: 'main',
        mode: 'herdr',
        api,
        onClose,
        onOpenModelPicker,
        onRunCompact: vi.fn(),
        onRunClear: vi.fn(),
        onSelectSlashCommand,
      }),
    );
    expect(host.textContent).toContain('默认模型');
  });
});

describe('QuickChatModal', () => {
  it('supports closed state, demo mode hydration, starter chips, engine switching, streaming, and error paths', async () => {
    const streamQuickChat = vi.fn(
      async (
        req: { engine: string; model?: string; messages: Array<{ role: string; text: string }> },
        cbs: { onDelta: (d: string) => void; onDone: () => void; onError: (m: string) => void },
        signal?: AbortSignal,
      ) => {
        if (req.messages[req.messages.length - 1]?.text === 'err-msg') {
          cbs.onError('upstream boom');
          return;
        }
        if (req.messages[req.messages.length - 1]?.text === 'err-empty') {
          cbs.onError('');
          return;
        }
        if (req.messages[req.messages.length - 1]?.text === 'throw-err') {
          throw new Error('network lost');
        }
        if (req.messages[req.messages.length - 1]?.text === 'throw-raw') {
          throw 'raw-fail';
        }
        if (req.messages[req.messages.length - 1]?.text === 'hang') {
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
          return;
        }
        if (req.messages[req.messages.length - 1]?.text === 'hang-partial') {
          cbs.onDelta('partial ');
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
          return;
        }
        if (req.messages[req.messages.length - 1]?.text === 'auto-done') {
          cbs.onDelta('');
          cbs.onDelta('Auto ');
          cbs.onDelta('reply');
          return;
        }
        cbs.onDelta(`Reply via ${req.engine}:${req.model ?? 'default'}`);
        cbs.onDone();
      },
    );
    const api = { streamQuickChat } as unknown as PocketDeckApi;
    const onClose = vi.fn();

    const { host, root } = mount(createElement(QuickChatModal, { open: false, visible: true, api, onClose }));
    expect(host.innerHTML).toBe('');

    rerender(root, createElement(QuickChatModal, { open: true, visible: true, api, onClose }));
    expect(host.textContent).toContain('只想随便聊聊？');

    // Empty history drawer
    clickButtonByText(host, '历史');
    expect(host.textContent).toContain('暂无历史对话');
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭历史对话"]')!.click();

    // Switch to claude & codex engines (and click active engine as no-op)
    clickButtonByText(host, 'claude', true);
    clickButtonByText(host, 'claude', true);
    expect(host.textContent).toContain('Claude Sonnet');
    clickButtonByText(host, 'codex', true);
    expect(host.textContent).toContain('GPT-5.4');

    // Open model picker, close with Escape, open again and select custom model
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')!.click();
    });
    expect(host.querySelector('input[placeholder="或输入自定义模型 ID…"]')).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(host.querySelector('input[placeholder="或输入自定义模型 ID…"]')).toBeNull();

    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')!.click();
    });
    clickButtonByText(host, '深度推理模型');
    expect(host.textContent).toContain('o3');

    // Click starter chip sends message with codex/o3
    await act(async () => {
      clickButtonByText(host, '帮我理一下思路');
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Reply via codex:o3');

    // Switching engine/model with active thread persists snapshot
    clickButtonByText(host, 'claude', true);
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')!.click();
    });
    const customInput = host.querySelector<HTMLInputElement>('input[placeholder="或输入自定义模型 ID…"]')!;
    act(() => {
      setInputValue(customInput, 'claude-custom');
    });
    clickButtonByText(host, '切换', true);
    expect(host.textContent).toContain('claude-custom');

    // Composer key handling: Shift+Enter, IME, empty Enter, valid Enter
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    for (const prompt of ['auto-done', 'err-msg', 'err-empty', 'throw-err', 'throw-raw']) {
      act(() => {
        setInputValue(textarea, prompt);
      });
      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await Promise.resolve();
      });
    }
    expect(host.textContent).toContain('Auto reply');
    expect(host.textContent).toContain('upstream boom');
    expect(host.textContent).toContain('生成失败，请稍后重试');
    expect(host.textContent).toContain('network lost');
    expect(host.textContent).toContain('请求失败，请稍后重试');

    // Streaming stop button drops empty streaming assistant bubble
    act(() => {
      setInputValue(textarea, 'hang');
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="停止生成"]')!.click();
    });

    // Open model picker, close with X button (exercises ModelPickerModal onClose)
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')!.click();
    });
    const pickerDialog = host.querySelector('[role="dialog"][aria-label="切换模型"]')!;
    act(() => {
      pickerDialog.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
    });
    expect(host.querySelector('input[placeholder="或输入自定义模型 ID…"]')).toBeNull();

    // Re-open, fill custom model, open history, and let parent close modal to clear all overlays
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')!.click();
    });
    act(() => {
      setInputValue(
        host.querySelector<HTMLInputElement>('input[placeholder="或输入自定义模型 ID…"]')!,
        'draft-model',
      );
    });
    clickButtonByText(host, '历史');
    rerender(root, createElement(QuickChatModal, { open: false, visible: true, api, onClose }));
    rerender(root, createElement(QuickChatModal, { open: true, visible: true, api, onClose }));
    expect(host.querySelector('[aria-label="历史对话"]')).toBeNull();

    // Re-open, send partial + error (exercises msg.text && msg.error margin branch) and Enter while streaming
    const partialErrApi = {
      streamQuickChat: vi.fn(
        async (_req: unknown, cbs: { onDelta: (d: string) => void; onError: (m: string) => void }) => {
          cbs.onDelta('halfway ');
          cbs.onError('stream broke');
        },
      ),
    } as unknown as PocketDeckApi;
    rerender(root, createElement(QuickChatModal, { open: true, visible: true, api: partialErrApi, onClose }));
    const ta = host.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setInputValue(ta, 'partial-fail');
    });
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('halfway');
    expect(host.textContent).toContain('stream broke');

    // Pressing Enter while already streaming is ignored
    act(() => {
      setInputValue(ta, 'blocked-while-streaming');
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
    rerender(root, createElement(QuickChatModal, { open: true, visible: true, api, onClose }));
    act(() => {
      setInputValue(ta, 'start-hang');
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
    act(() => {
      setInputValue(ta, 'ignored-during-stream');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    // Also exercise handleDeleteThread when activeId === null after clicking 新聊
    clickButtonByText(host, '新聊');
    clickButtonByText(host, '历史');
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label^="删除对话："]')!.click();
    });
    // Open history, click active thread with empty model -> sends with model: undefined
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
  });

  it('hydrates history threads, handles back/Escape layering, scroll stick, delete, and unmount persistence', async () => {
    const now = Date.now();
    saveQuickChatState({
      activeId: 't-1',
      threads: [
        {
          id: 't-1',
          title: 'Thread One',
          engine: 'agy',
          model: 'gemini-helium-xhigh',
          messages: [
            { id: 'm1', role: 'user', text: 'hi' },
            { id: 'm2', role: 'assistant', text: 'hello', streaming: true },
          ],
          createdAt: now - 30_000,
          updatedAt: now - 30_000,
        },
        {
          id: 't-2',
          title: 'Thread Two',
          engine: 'claude',
          model: '',
          messages: [
            { id: 'm3', role: 'user', text: 'yo' },
            { id: 'm3a', role: 'assistant', text: 'stale-stream', streaming: true },
          ],
          createdAt: now - 120_000,
          updatedAt: now - 120_000,
        },
        {
          id: 't-3',
          title: 'Thread Three',
          engine: 'codex',
          model: 'gpt-5.4',
          messages: [{ id: 'm4', role: 'user', text: 'old' }],
          createdAt: now - 7200_000,
          updatedAt: now - 7200_000,
        },
        {
          id: 't-4',
          title: 'Thread Yesterday',
          engine: 'codex',
          model: 'o3',
          messages: [{ id: 'm5', role: 'user', text: 'y' }],
          createdAt: now - 90_000_000,
          updatedAt: now - 90_000_000,
        },
        {
          id: 't-5',
          title: 'Thread Older',
          engine: 'claude',
          model: 'opus',
          messages: [{ id: 'm6', role: 'user', text: 'o' }],
          createdAt: now - 400_000_000,
          updatedAt: now - 400_000_000,
        },
        {
          id: 't-6',
          title: 'Thread BadTs',
          engine: 'agy',
          model: 'gemini-helium-medium',
          messages: [{ id: 'm7', role: 'user', text: 'bad' }],
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    });

    const api = {
      streamQuickChat: vi.fn(
        async (_req: unknown, cbs: { onDelta: (d: string) => void }, signal?: AbortSignal) => {
          cbs.onDelta('in-flight');
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        },
      ),
    } as unknown as PocketDeckApi;
    const onClose = vi.fn();

    const { host, root } = mount(createElement(QuickChatModal, { open: true, visible: true, api, onClose }));
    expect(host.textContent).toContain('hello');

    // Scroll + touch handlers & ScrollToBottomPill (including touchend snapping back to bottom)
    const scroller = host.querySelector('.pd-chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { value: 600, writable: true, configurable: true });
    act(() => {
      // Seed prevScrollTopRef at bottom (600) before scrolling up to 100
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      scroller.dispatchEvent(new Event('touchstart', { bubbles: true }));
      scroller.scrollTop = 100;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      scroller.dispatchEvent(new Event('touchend', { bubbles: true }));
    });
    expect(host.textContent).toContain('回到底部');
    act(() => {
      // Drag back near bottom -> touchend flips stickToBottom back to true
      scroller.scrollTop = 595;
      scroller.dispatchEvent(new Event('touchend', { bubbles: true }));
    });
    expect(host.textContent).not.toContain('回到底部');
    act(() => {
      scroller.scrollTop = 600;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      scroller.dispatchEvent(new Event('touchstart', { bubbles: true }));
      scroller.scrollTop = 100;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      scroller.dispatchEvent(new Event('touchend', { bubbles: true }));
    });
    expect(host.textContent).toContain('回到底部');
    clickButtonByText(host, '回到底部');

    // Layered Escape and Android Back: model picker -> history -> close
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="切换模型"]')!.click();
    });
    act(() => {
      window.__pdAndroidBack?.();
    });
    expect(host.querySelector('input[placeholder="或输入自定义模型 ID…"]')).toBeNull();

    clickButtonByText(host, '历史');
    expect(host.textContent).toContain('Thread One');
    expect(host.textContent).toContain('刚刚');
    expect(host.textContent).toContain('2分钟前');
    expect(host.textContent).toContain('2小时前');
    expect(host.textContent).toContain('昨天');
    expect(host.textContent).toContain('默认模型');

    // Escape closes history drawer
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(host.querySelector('[aria-label="历史对话"]')).toBeNull();

    // Open history, click current thread just closes drawer
    clickButtonByText(host, '历史');
    clickButtonByText(host, 'Thread One');
    expect(host.querySelector('[aria-label="历史对话"]')).toBeNull();

    // Open history, switch to Thread Two (with empty model)
    clickButtonByText(host, '历史');
    clickButtonByText(host, 'Thread Two');
    expect(host.textContent).toContain('yo');

    // Delete non-active thread while Thread Two is active
    clickButtonByText(host, '历史');
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="删除对话：Thread Older"]')!.click();
    });
    // Delete active thread (Thread Two) -> switches to remaining thread
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="删除对话：Thread Two"]')!.click();
    });

    // Android Back closes history first, then QuickChat
    act(() => {
      window.__pdAndroidBack?.();
    });
    expect(host.querySelector('[aria-label="历史对话"]')).toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Visible=false ignores Escape
    rerender(root, createElement(QuickChatModal, { open: true, visible: false, api, onClose }));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // New chat + delete remaining threads down to empty (including deleting the last active thread)
    rerender(root, createElement(QuickChatModal, { open: true, visible: true, api, onClose }));
    clickButtonByText(host, '新聊');
    clickButtonByText(host, '历史');
    // Select first thread so deleting the final thread hits activeId === null
    const firstDeleteBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="删除对话："]')!;
    const firstThreadRowBtn = firstDeleteBtn.parentElement!.querySelector('button')!;
    act(() => {
      firstThreadRowBtn.click();
    });
    clickButtonByText(host, '历史');
    while (true) {
      const delBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="删除对话："]');
      if (!delBtn) break;
      const rowBtn = delBtn.parentElement!.querySelector('button')!;
      if (!delBtn.parentElement!.textContent?.includes('当前')) {
        act(() => {
          delBtn.click();
        });
      } else {
        // Delete active thread (last or switching to next)
        act(() => {
          delBtn.click();
        });
      }
      void rowBtn;
    }
    expect(host.textContent).toContain('暂无历史对话');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });

    // Send with empty model via Thread Two style (switch to new empty model via picker or direct state)
    // Start streaming and unmount -> persists partial text cleanly
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setInputValue(textarea, 'persist-me');
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
    act(() => {
      root.unmount();
    });
    activeCleanups = [];
    const saved = loadQuickChatState();
    expect(saved.threads[0]?.messages.some((m) => m.text === 'in-flight')).toBe(true);
  });

  it('handles missing activeId on hydration and streaming nextThread on delete', () => {
    const now = Date.now();
    saveQuickChatState({
      activeId: 'does-not-exist',
      threads: [
        {
          id: 't-a',
          title: 'A',
          engine: 'codex',
          model: 'gpt-5.4',
          messages: [{ id: 'ma', role: 'user', text: 'a' }],
          createdAt: now - 1000,
          updatedAt: now - 1000,
        },
        {
          id: 't-b',
          title: 'B',
          engine: 'claude',
          model: 'sonnet',
          messages: [
            { id: 'mb', role: 'user', text: 'b' },
            { id: 'mba', role: 'assistant', text: 'half', streaming: true },
          ],
          createdAt: now - 2000,
          updatedAt: now - 2000,
        },
      ],
    });
    const api = { streamQuickChat: vi.fn() } as unknown as PocketDeckApi;
    const { host } = mount(
      createElement(QuickChatModal, { open: true, visible: true, api, onClose: vi.fn() }),
    );
    expect(host.textContent).toContain('GPT-5.4');
    clickButtonByText(host, '历史');
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="删除对话：A"]')!.click();
    });
    expect(host.textContent).toContain('half');
  });

  it('sends with undefined model when thread model is blank and deletes active streaming thread cleanly', async () => {
    saveQuickChatState({
      activeId: 't-empty-model',
      threads: [
        {
          id: 't-empty-model',
          title: 'Blank Model',
          engine: 'codex',
          model: '',
          messages: [{ id: 'm1', role: 'user', text: 'seed' }],
          createdAt: Date.now() - 1000,
          updatedAt: Date.now() - 1000,
        },
      ],
    });
    const streamQuickChat = vi.fn(
      async (_req: unknown, cbs: { onDelta: (d: string) => void }, signal?: AbortSignal) => {
        cbs.onDelta('partial');
        await new Promise<void>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      },
    );
    const api = { streamQuickChat } as unknown as PocketDeckApi;
    const { host } = mount(
      createElement(QuickChatModal, { open: true, visible: true, api, onClose: vi.fn() }),
    );
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setInputValue(textarea, 'go');
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
    expect(streamQuickChat).toHaveBeenCalledWith(
      expect.objectContaining({ engine: 'codex', model: undefined }),
      expect.anything(),
      expect.any(AbortSignal),
    );
    // Open history and delete the sole active thread while streaming
    clickButtonByText(host, '历史');
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label^="删除对话："]')!.click();
    });
    expect(host.textContent).toContain('暂无历史对话');
  });

  it('handles demo mode unmount without persisting and closing modal from parent while streaming', async () => {
    vi.stubEnv('VITE_DEMO_MODE', '1');
    const api = {
      streamQuickChat: vi.fn(
        async (_req: unknown, cbs: { onDelta: (d: string) => void }, signal?: AbortSignal) => {
          cbs.onDelta('demo-chunk');
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        },
      ),
    } as unknown as PocketDeckApi;

    const { host, root } = mount(
      createElement(QuickChatModal, { open: true, visible: true, api, onClose: vi.fn() }),
    );
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setInputValue(textarea, 'demo-q');
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
    // Closing via parent prop triggers abort effect
    rerender(root, createElement(QuickChatModal, { open: false, visible: true, api, onClose: vi.fn() }));
    expect(localStorage.length).toBe(0);

    // Re-open, stream again, and unmount in demo mode
    rerender(root, createElement(QuickChatModal, { open: true, visible: true, api, onClose: vi.fn() }));
    const textarea2 = host.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setInputValue(textarea2, 'demo-q2');
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click();
      await Promise.resolve();
    });
    act(() => {
      root.unmount();
    });
    activeCleanups = [];
    expect(localStorage.length).toBe(0);
  });
});
