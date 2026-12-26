/// <reference types="vite/client" />
import type {
  AgentEngine,
  AgentMode,
  AttachmentRef,
  ChatEvent,
  ChatSession,
  ChatWsServerMsg,
  CliPermissionEngine,
  CliPermissionMutationRequest,
  CliPermissionScope,
  CreateSessionRequest,
  ExternalNotifyEvent,
  HerdrAgentInfo,
  HerdrStatus,
  NotifyConfig,
  NotifyEventLevel,
  NotifyEventSubmitRequest,
  SendPromptRequest,
  Snippet,
  SnippetRunResult,
  SpawnHerdrAgentRequest,
  SpawnHerdrShellRequest,
  TerminalClientMsg,
  TerminalServerMsg,
  UpdateSessionRequest,
  UsageConfig,
} from '@pocket-deck/shared';
import { DEMO_BASE_URL, DEMO_SERVER_PROFILE, DEMO_TOKEN, isDemoMode } from './demo-env';
import {
  buildDemoGitDiff,
  buildDemoGitStatus,
  buildDemoPairingInfo,
  buildDemoRemoteGpu,
  buildDemoServerInfo,
  buildDemoUsageDashboard,
  createInitialDemoState,
  type DemoHerdrAgentState,
  type DemoState,
  getDemoFileContent,
  listDemoFiles,
  renderChoiceScreenText,
} from './demo-fixtures';

export { DEMO_BASE_URL, DEMO_SERVER_PROFILE, DEMO_TOKEN, isDemoMode };

const DEMO_HTTP_ORIGIN = new URL(DEMO_BASE_URL).origin.toLowerCase();
const DEMO_WS_HOST = new URL(DEMO_BASE_URL).host.toLowerCase();

let installed = false;
let state: DemoState | null = null;
let originalFetch: typeof globalThis.fetch | null = null;
let originalWebSocket: typeof globalThis.WebSocket | null = null;
const activeSockets = new Set<DemoVirtualWebSocket>();
const chatListeners = new Map<string, Set<DemoVirtualWebSocket>>();

function isDemoHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin.toLowerCase() === DEMO_HTTP_ORIGIN;
  } catch {
    return false;
  }
}

function isDemoWsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'wss:' || parsed.protocol === 'ws:') && parsed.host.toLowerCase() === DEMO_WS_HOST
    );
  } catch {
    return false;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function waitMs(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseJsonBody<T>(raw: string): T {
  if (!raw.trim()) return {} as T;
  return JSON.parse(raw) as T;
}

function nextSeq(events: ChatEvent[]): number {
  const last = events[events.length - 1];
  return (last?.seq ?? 0) + 1;
}

function syncHerdrSnapshots(s: DemoState): void {
  const agents = Array.from(s.agentStates.values()).map((entry) => entry.info);
  s.herdr = {
    ...s.herdr,
    agents,
    workspaces: s.herdr.workspaces.map((ws) => {
      const wsAgents = agents.filter((a) => a.workspaceId === ws.workspaceId);
      const status = wsAgents.some((a) => a.agentStatus === 'blocked')
        ? 'blocked'
        : /* v8 ignore next */ wsAgents.some((a) => a.agentStatus === 'working')
          ? 'working'
          : (wsAgents[0]?.agentStatus ?? ws.agentStatus);
      return {
        ...ws,
        paneCount: Math.max(1, wsAgents.length),
        agentStatus: status,
      };
    }),
    panes: s.herdr.panes.map((pane) => {
      const agent = s.agentStates.get(pane.paneId)?.info;
      return agent ? { ...pane, agentStatus: agent.agentStatus, cwd: agent.cwd } : pane;
    }),
    notifyEventSeq: s.notifyEventSeq,
  };
}

function cloneHerdrStatus(herdr: HerdrStatus, notifyEventSeq: number): HerdrStatus {
  return {
    ...herdr,
    sessions: herdr.sessions.map((sess) => ({ ...sess })),
    workspaces: herdr.workspaces.map((ws) => ({ ...ws })),
    agents: herdr.agents.map((a) => ({ ...a })),
    panes: herdr.panes.map((p) => ({ ...p })),
    notifyEventSeq,
  };
}

function resolvePendingChoice(
  s: DemoState,
  agentState: DemoHerdrAgentState,
  choice: { kind: 'option'; index: number } | { kind: 'cancel' } | { kind: 'custom'; text: string },
): string {
  const pending = agentState.pendingChoice!;

  const now = new Date().toISOString();
  const paneId = agentState.info.paneId;
  let toolOutput: string;
  let assistantText: string;
  let previewSummary: string;

  if (choice.kind === 'cancel') {
    toolOutput = 'User cancelled the prompt (Esc)';
    assistantText =
      '已取消本次部署操作（`Esc`），未对现网服务或发布产物做任何改动。需要调整发布清单或重新发起时请随时告诉我。';
    previewSummary = '已取消发布策略确认';
  } else if (choice.kind === 'custom') {
    toolOutput = `User custom response: ${choice.text}`;
    assistantText = [
      `已收到你的自定义发布说明：**${choice.text}**`,
      '',
      '已将其写入本次发布检查清单并完成 dry-run 预检：',
      '- `pnpm typecheck`: passed',
      '- `VITEST_MAX_THREADS=2 pnpm test`: 110/110 passed',
      '- 部署计划已按自定义参数更新，随时可继续下达指令。',
    ].join('\n');
    previewSummary = `已按自定义说明更新发布计划：${choice.text.slice(0, 24)}`;
  } else {
    const clampedIdx = Math.max(0, Math.min(pending.options.length - 1, choice.index));
    const selected = pending.options[clampedIdx]!;
    toolOutput = `User selected option ${clampedIdx + 1}: ${selected.label}`;
    assistantText = selected.replyMarkdown;
    previewSummary = selected.previewSummary;
  }

  let seq = nextSeq(agentState.events);
  agentState.events.push(
    {
      seq: seq++,
      sessionId: paneId,
      timestamp: now,
      payload: {
        type: 'tool_result',
        turnId: pending.turnId,
        toolId: pending.toolId,
        toolName: 'ask_question',
        output: toolOutput,
      },
    },
    {
      seq: seq++,
      sessionId: paneId,
      timestamp: now,
      payload: {
        type: 'text_delta',
        turnId: pending.turnId,
        text: assistantText,
      },
    },
    {
      seq: seq++,
      sessionId: paneId,
      timestamp: now,
      payload: {
        type: 'turn_end',
        turnId: pending.turnId,
        status: 'completed',
        exitCode: 0,
        durationMs: 1840,
        usage: {
          inputTokens: 3280,
          cacheReadTokens: 12400,
          outputTokens: 410,
          costUsd: 0.015,
          model: agentState.activeModel,
          ttftMs: 290,
          decodeTps: 98.5,
          effectiveTps: 86.2,
        },
      },
    },
  );

  agentState.pendingChoice = null;
  agentState.info = {
    ...agentState.info,
    agentStatus: 'done',
    activeTool: undefined,
    stateChangeSeq: seq - 1,
    lastPreview: previewSummary,
    lastActivityAt: now,
  };
  agentState.screenText = `${agentState.info.workspaceLabel} (${agentState.activeModel}) · ready\n❯ `;
  syncHerdrSnapshots(s);
  return previewSummary;
}

function buildInteractiveAssistantReply(
  promptText: string,
  agentState: DemoHerdrAgentState,
): {
  thinking: string;
  toolName: string;
  toolInput: string;
  toolOutput: string;
  markdown: string;
  preview: string;
} {
  const cwd = agentState.info.cwd;
  const escapedSnippet = promptText.replace(/`/g, "'").slice(0, 64);

  const markdown = [
    `已收到指令「**${escapedSnippet}**」，并在 \`${cwd}\` 完成了分析与验证：`,
    '',
    '| 检查项 | 当前状态 | 耗时 | 说明 |',
    '| --- | --- | --- | --- |',
    '| TypeScript 严格校验 | 通过 | 0.9s | 零类型错误与未用变量 |',
    '| Vitest 核心单测 | 110 / 110 | 1.6s | 含隐私与三零架构守卫 |',
    `| 模型上下文 (${agentState.activeModel}) | 命中缓存 82% | 0.34s TTFT | 响应延迟 $T \\approx 18\\text{ ms}$ |`,
    '',
    '```ts',
    `// Demo reply generated in-browser for ${agentState.info.paneId}`,
    `export const demoTask = { target: '${agentState.info.paneId}', model: '${agentState.activeModel}', ok: true };`,
    '```',
    '',
    '提示：你可以继续输入 `/model` 体验一键切换模型、输入 `/compact` 压缩上下文，或切到底部「终端 / 项目 / 用量」标签体验完整交互。',
  ].join('\n');

  return {
    thinking: `分析请求「${escapedSnippet}」，先检查当前工作区 ${cwd} 的变更文件，再输出结构化结论与示例片段。`,
    toolName: 'run_command',
    toolInput: JSON.stringify({ CommandLine: `git -C ${cwd} status -sb` }),
    toolOutput:
      '## feat/radix-router...origin/feat/radix-router [ahead 2]\n M src/router.ts\nM  src/server.ts',
    markdown,
    preview: `已响应：${promptText.slice(0, 32)}`,
  };
}

function handleHerdrKeys(s: DemoState, target: string, keys: string[]): Response {
  const agentState = s.agentStates.get(target);
  if (!agentState) {
    return jsonResponse({ ok: false, error: `Agent ${target} not found` }, 404);
  }

  const normalized = keys.map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (normalized.length === 0) {
    return jsonResponse({ ok: true, output: 'No keys sent' });
  }

  if (agentState.pendingChoice) {
    const pending = agentState.pendingChoice;
    for (const key of normalized) {
      if (key === 'esc' || key === 'escape' || key === 'ctrl+c') {
        const msg = resolvePendingChoice(s, agentState, { kind: 'cancel' });
        return jsonResponse({ ok: true, output: msg });
      }
      if (key === 'up') {
        pending.cursorIndex = Math.max(0, pending.cursorIndex - 1);
        agentState.screenText = renderChoiceScreenText(pending);
        continue;
      }
      if (key === 'down') {
        pending.cursorIndex = Math.min(pending.options.length, pending.cursorIndex + 1);
        agentState.screenText = renderChoiceScreenText(pending);
        continue;
      }
      if (/^[1-9]$/.test(key)) {
        const idx = Number(key) - 1;
        if (idx < pending.options.length) {
          const msg = resolvePendingChoice(s, agentState, { kind: 'option', index: idx });
          return jsonResponse({ ok: true, output: msg });
        }
        continue;
      }
      if (key === 'enter' || key === 'return') {
        const msg = resolvePendingChoice(s, agentState, { kind: 'option', index: pending.cursorIndex });
        return jsonResponse({ ok: true, output: msg });
      }
    }
    return jsonResponse({ ok: true, output: `Moved cursor to option ${pending.cursorIndex + 1}` });
  }

  // Non-blocked interactive screen menu handling (e.g. after /settings or /mcp)
  if (normalized.includes('esc') || normalized.includes('enter')) {
    agentState.screenText = `${agentState.info.workspaceLabel} (${agentState.activeModel}) · ready\n❯ `;
  }
  return jsonResponse({ ok: true, output: `Sent ${normalized.join(' ')}` });
}

function handleHerdrPrompt(
  s: DemoState,
  target: string,
  body: { text?: string; attachments?: AttachmentRef[] },
): Response {
  const agentState = s.agentStates.get(target);
  if (!agentState) {
    return jsonResponse({ ok: false, error: `Agent ${target} not found` }, 404);
  }

  const text = (body.text ?? '').trim();
  if (!text) {
    return jsonResponse({ ok: false, error: 'Prompt text is required' }, 400);
  }

  const now = new Date().toISOString();

  // If user submitted custom text while blocked on ask_question, resolve the pending question cleanly
  if (agentState.pendingChoice && !text.startsWith('/')) {
    const summary = resolvePendingChoice(s, agentState, { kind: 'custom', text });
    return jsonResponse({ ok: true, output: summary });
  }

  // Handle /model <slug>
  const modelMatch = text.match(/^\/model\s+(\S+)/i);
  if (modelMatch?.[1]) {
    const nextModel = modelMatch[1].trim();
    agentState.activeModel = nextModel;
    const seq = nextSeq(agentState.events);
    agentState.events.push({
      seq,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'system_note',
        level: 'info',
        text: `已切换模型为 ${nextModel}（Live Demo 模拟）`,
      },
    });
    agentState.info = {
      ...agentState.info,
      lastPreview: `模型已切换为 ${nextModel}`,
      lastActivityAt: now,
      stateChangeSeq: seq,
    };
    syncHerdrSnapshots(s);
    return jsonResponse({ ok: true, output: `Switched model to ${nextModel}` });
  }

  // Handle /clear or /new
  if (/^\/(?:clear|new)$/i.test(text)) {
    agentState.events = [];
    agentState.pendingChoice = null;
    agentState.screenText = '新对话已就绪，输入指令开始任务…';
    agentState.info = {
      ...agentState.info,
      nativeSessionId: `demo-sess-${Date.now().toString(36)}`,
      agentStatus: 'idle',
      activeTool: undefined,
      lastPreview: '新对话已就绪',
      lastActivityAt: now,
      stateChangeSeq: agentState.info.stateChangeSeq! + 1,
    };
    syncHerdrSnapshots(s);
    return jsonResponse({ ok: true, output: 'Conversation cleared' });
  }

  // Handle /compact
  if (/^\/compact\b/i.test(text)) {
    const seq = nextSeq(agentState.events);
    agentState.events.push({
      seq,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'system_note',
        level: 'info',
        text: '上下文已压缩：38.4k tokens → 8.9k tokens（保留关键决策与最近 diff）',
      },
    });
    agentState.info = {
      ...agentState.info,
      lastPreview: '已完成上下文压缩 (/compact)',
      lastActivityAt: now,
      stateChangeSeq: seq,
    };
    syncHerdrSnapshots(s);
    return jsonResponse({ ok: true, output: 'Context compacted' });
  }

  // Handle interactive slash commands (/settings, /mcp)
  if (/^\/(?:settings|mcp)\b/i.test(text)) {
    agentState.screenText = [
      '╭──────────────────────────────────────────────────────╮',
      `│ ${text.split(/\s+/)[0]} · Demo Interactive Menu`,
      '├──────────────────────────────────────────────────────┤',
      '│ ❯ 1. Permission Mode: accept-edits (Recommended)',
      '│   2. Context Auto-Compact: enabled (at 80%)',
      '│   3. Close menu',
      '│ ↑/↓ to navigate · Enter to confirm · Esc to cancel',
      '╰──────────────────────────────────────────────────────╯',
    ].join('\n');
    return jsonResponse({ ok: true, output: 'Opened interactive menu' });
  }

  // Standard user message -> append user message + rich assistant reply turn
  const reply = buildInteractiveAssistantReply(text, agentState);
  const turnId = `turn-demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const toolId = `tool-demo-${Date.now().toString(36)}`;
  const engine: AgentEngine =
    agentState.info.agent === 'claude' ||
    agentState.info.agent === 'codex' ||
    agentState.info.agent === 'shell'
      ? agentState.info.agent
      : 'agy';

  let seq = nextSeq(agentState.events);
  agentState.events.push(
    {
      seq: seq++,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'user_message',
        text,
        attachments: body.attachments,
      },
    },
    {
      seq: seq++,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'turn_start',
        turnId,
        engine,
        mode: 'accept-edits',
        model: agentState.activeModel,
      },
    },
    {
      seq: seq++,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'thinking_delta',
        turnId,
        text: reply.thinking,
      },
    },
    {
      seq: seq++,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'tool_start',
        turnId,
        toolId,
        toolName: reply.toolName,
        input: reply.toolInput,
      },
    },
    {
      seq: seq++,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'tool_result',
        turnId,
        toolId,
        toolName: reply.toolName,
        output: reply.toolOutput,
      },
    },
    {
      seq: seq++,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'text_delta',
        turnId,
        text: reply.markdown,
      },
    },
    {
      seq: seq++,
      sessionId: target,
      timestamp: now,
      payload: {
        type: 'turn_end',
        turnId,
        status: 'completed',
        exitCode: 0,
        durationMs: 1420,
        usage: {
          inputTokens: 1640,
          cacheReadTokens: 7200,
          outputTokens: 310,
          costUsd: 0.011,
          model: agentState.activeModel,
          ttftMs: 310,
          decodeTps: 96.4,
          effectiveTps: 84.1,
        },
      },
    },
  );

  agentState.info = {
    ...agentState.info,
    agentStatus: 'done',
    lastPreview: reply.preview,
    lastActivityAt: now,
    stateChangeSeq: seq - 1,
  };
  syncHerdrSnapshots(s);
  return jsonResponse({ ok: true, output: 'Prompt delivered' });
}

function handleSpawnHerdrAgent(s: DemoState, body: SpawnHerdrAgentRequest): Response {
  const num = s.nextPaneNum;
  s.nextPaneNum += 1;
  const workspaceId = `w${num}`;
  const paneId = `${workspaceId}:p1`;
  const kind = body.kind || 'agy';
  const cwd = body.cwd?.trim() || '/workspace/pocket-deck';
  const dirBase = cwd.split('/').filter(Boolean).pop() || 'workspace';
  const workspaceLabel = body.label?.trim() || `${dirBase}-${num}`;
  const agentName = body.name?.trim() || `${kind}-demo-${num}`;
  const now = new Date().toISOString();
  const defaultModel =
    kind === 'claude' ? 'claude-sonnet-4-5' : kind === 'codex' ? 'gpt-5.4' : 'gemini-4-neon-xhigh';

  const info: HerdrAgentInfo = {
    paneId,
    workspaceId,
    workspaceLabel,
    tabId: `t${num}`,
    terminalId: `term-${num}`,
    terminalTitle: `${kind} · ${workspaceLabel}`,
    agent: kind,
    agentName,
    agentStatus: 'idle',
    cwd,
    focused: false,
    nativeSessionId: `demo-${kind}-${num}`,
    sessionSource: 'herdr',
    stateChangeSeq: 1,
    lastPreview: `${kind} 已在 ${cwd} 启动就绪`,
    lastActivityAt: now,
  };

  const welcomeEvents: ChatEvent[] = [
    {
      seq: 1,
      sessionId: paneId,
      timestamp: now,
      payload: {
        type: 'system_note',
        level: 'info',
        text: `已在 ${cwd} 启动原生 ${kind} Agent（Live Demo 模拟），可直接发送消息或输入 /model 切换模型。`,
      },
    },
  ];

  s.agentStates.set(paneId, {
    info,
    events: welcomeEvents,
    screenText: `${workspaceLabel} (${defaultModel}) · idle\n❯ `,
    activeModel: defaultModel,
    pendingChoice: null,
  });

  s.herdr.workspaces.push({
    workspaceId,
    label: workspaceLabel,
    number: num,
    paneCount: 1,
    tabCount: 1,
    focused: false,
    agentStatus: 'idle',
  });
  s.herdr.panes.push({
    paneId,
    workspaceId,
    workspaceLabel,
    tabId: info.tabId,
    terminalId: info.terminalId,
    cwd,
    focused: false,
    agent: kind,
    agentStatus: 'idle',
    terminalTitle: info.terminalTitle,
    nativeSessionId: info.nativeSessionId,
  });
  syncHerdrSnapshots(s);

  return jsonResponse({
    ok: true,
    paneId,
    workspaceId,
    agentName,
    agent: info,
  });
}

function broadcastChatMessage(sessionId: string, msg: ChatWsServerMsg): void {
  const sockets = chatListeners.get(sessionId);
  if (!sockets) return;
  for (const sock of sockets) {
    sock.emitServerJson(msg);
  }
}

function handleManagedPrompt(s: DemoState, sessionId: string, req: SendPromptRequest): Response {
  const entry = s.managedSessions.get(sessionId);
  if (!entry) {
    return jsonResponse({ error: `Session ${sessionId} not found` }, 404);
  }
  const text = (req.text ?? '').trim();
  if (!text) {
    return jsonResponse({ error: 'Prompt text is required' }, 400);
  }

  const now = new Date().toISOString();
  const turnId = `turn-sess-${Date.now().toString(36)}`;
  const mode: AgentMode = req.mode ?? entry.session.mode;
  const fallbackModel =
    entry.session.engine === 'codex'
      ? 'gpt-5.4'
      : entry.session.engine === 'agy'
        ? 'gemini-4-neon-xhigh'
        : 'sonnet';
  const model = req.model ?? entry.session.model ?? fallbackModel;
  let seq = nextSeq(entry.events);

  const newEvents: ChatEvent[] = [
    {
      seq: seq++,
      sessionId,
      timestamp: now,
      payload: {
        type: 'user_message',
        text,
        attachments: req.attachments,
      },
    },
    {
      seq: seq++,
      sessionId,
      timestamp: now,
      payload: {
        type: 'turn_start',
        turnId,
        engine: entry.session.engine,
        mode,
        model,
      },
    },
    {
      seq: seq++,
      sessionId,
      timestamp: now,
      payload: {
        type: 'text_delta',
        turnId,
        text: `（托管会话 Demo 回复）已收到「**${text.slice(0, 60)}**」。当前运行模式为 \`${mode}\`，工作目录为 \`${entry.session.cwd}\`。`,
      },
    },
    {
      seq: seq++,
      sessionId,
      timestamp: now,
      payload: {
        type: 'turn_end',
        turnId,
        status: 'completed',
        exitCode: 0,
        durationMs: 980,
        usage: {
          inputTokens: 920,
          cacheReadTokens: 3100,
          outputTokens: 140,
          costUsd: 0.005,
          model,
          ttftMs: 260,
          decodeTps: 94.0,
          effectiveTps: 81.5,
        },
      },
    },
  ];

  entry.events.push(...newEvents);
  entry.session = {
    ...entry.session,
    mode,
    model,
    status: 'idle',
    updatedAt: now,
    lastSeq: seq - 1,
    lastPreview: `已回复：${text.slice(0, 30)}`,
  };

  for (const ev of newEvents) {
    broadcastChatMessage(sessionId, {
      type: 'event',
      event: ev,
      session: entry.session,
    });
  }

  return jsonResponse({ turnId, session: entry.session });
}

function runDemoSnippet(snippet: Snippet, cwd: string): SnippetRunResult {
  const cmd = snippet.command.trim();
  if (/git\s+status/i.test(cmd)) {
    return {
      exitCode: 0,
      stdout: [
        '## feat/radix-router...origin/feat/radix-router [ahead 2]',
        ' M src/router.ts',
        'M  src/server.ts',
        ' M README.md',
        'a1f9c2e perf(router): migrate linear scan to compressed radix trie',
        '7c04b11 feat(web): add fullscreen table viewer with sticky first column',
        '701d777 chore: add Biome lint/format and unified v0.3.1 version',
      ].join('\n'),
      stderr: '',
      durationMs: 42,
    };
  }
  if (/vitest|pnpm\s+test/i.test(cmd)) {
    return {
      exitCode: 0,
      stdout:
        ' ✓ packages/daemon (42 tests) 312ms\n ✓ apps/web (68 tests) 488ms\n Test Files  12 passed (12)\n      Tests  110 passed (110)',
      stderr: '',
      durationMs: 820,
    };
  }
  if (/nvidia-smi/i.test(cmd)) {
    return {
      exitCode: 0,
      stdout: 'name, utilization.gpu [%], memory.used [MiB]\nNVIDIA RTX 4090 (Demo), 34 %, 8420 MiB',
      stderr: '',
      durationMs: 36,
    };
  }
  if (/doctor/i.test(cmd)) {
    return {
      exitCode: 0,
      stdout:
        '[ok] node v22.14.0 · python3 3.12 (stdlib PTY)\n[ok] herdr v0.4.2 running (3 agents)\n[ok] agy / claude / codex detected\n[ok] Zero-GMS · Zero-ACP · Zero node-gyp',
      stderr: '',
      durationMs: 65,
    };
  }
  return {
    exitCode: 0,
    stdout: `[demo-shell] executed in ${cwd}:\n$ ${cmd}\nOK`,
    stderr: '',
    durationMs: 28,
  };
}

async function routeDemoRequest(
  s: DemoState,
  url: URL,
  method: string,
  rawBody: string,
  signal?: AbortSignal | null,
): Promise<Response> {
  const path = url.pathname;

  // Health (simulate realistic ~18ms RTT)
  if (method === 'GET' && path === '/api/health') {
    await waitMs(18, signal);
    return jsonResponse({
      ok: true,
      version: s.version,
      hostname: s.hostname,
      alias: s.alias,
    });
  }

  // Server info & pairing
  if (method === 'GET' && path === '/api/info') {
    return jsonResponse(buildDemoServerInfo(s));
  }
  if (method === 'GET' && path === '/api/pairing') {
    return jsonResponse(buildDemoPairingInfo(s));
  }
  if ((method === 'PUT' || method === 'PATCH' || method === 'POST') && path === '/api/node/alias') {
    const body = parseJsonBody<{ alias?: string }>(rawBody);
    const nextAlias = typeof body.alias === 'string' ? body.alias.trim() : '';
    if (nextAlias.length > 48) {
      return jsonResponse({ error: 'Alias must be 48 characters or fewer' }, 400);
    }
    s.alias = nextAlias;
    return jsonResponse({ ok: true, alias: s.alias });
  }
  if (method === 'POST' && path === '/api/auth/password') {
    return jsonResponse({ ok: true });
  }

  // Remote SSH GPU
  const gpuMatch = path.match(/^\/api\/ssh\/([^/]+)\/gpu$/);
  if (method === 'GET' && gpuMatch?.[1]) {
    const alias = decodeURIComponent(gpuMatch[1]);
    return jsonResponse(buildDemoRemoteGpu(alias));
  }

  // Herdr status & agent endpoints
  if (method === 'GET' && path === '/api/herdr/status') {
    return jsonResponse(cloneHerdrStatus(s.herdr, s.notifyEventSeq));
  }
  if (method === 'POST' && path === '/api/herdr/agents/spawn') {
    const body = parseJsonBody<SpawnHerdrAgentRequest>(rawBody);
    return handleSpawnHerdrAgent(s, body);
  }
  if (method === 'POST' && path === '/api/herdr/shells/spawn') {
    const body = parseJsonBody<SpawnHerdrShellRequest>(rawBody);
    const num = s.nextPaneNum;
    s.nextPaneNum += 1;
    const workspaceId = `w${num}`;
    const paneId = `${workspaceId}:p1`;
    const cwd = body.cwd?.trim() || '/workspace/pocket-deck';
    const label = body.label?.trim() || `shell-${num}`;
    s.herdr.panes.push({
      paneId,
      workspaceId,
      workspaceLabel: label,
      tabId: `t${num}`,
      terminalId: `term-${num}`,
      cwd,
      focused: false,
      agentStatus: 'idle',
      terminalTitle: label,
    });
    return jsonResponse({
      ok: true,
      paneId,
      workspaceId,
      terminalId: `term-${num}`,
      label,
      cwd,
    });
  }

  const closePaneMatch = path.match(/^\/api\/herdr\/panes\/([^/]+)\/close$/);
  if (method === 'POST' && closePaneMatch?.[1]) {
    const paneId = decodeURIComponent(closePaneMatch[1]);
    s.agentStates.delete(paneId);
    s.herdr.panes = s.herdr.panes.filter((p) => p.paneId !== paneId);
    syncHerdrSnapshots(s);
    return jsonResponse({ ok: true });
  }

  const transcriptMatch = path.match(/^\/api\/herdr\/agents\/([^/]+)\/transcript$/);
  if (method === 'GET' && transcriptMatch?.[1]) {
    const target = decodeURIComponent(transcriptMatch[1]);
    const agentState = s.agentStates.get(target);
    if (!agentState) {
      return jsonResponse({ events: [], totalCount: 0, truncated: false });
    }
    const allEvents = agentState.events;
    const totalCount = allEvents.length;
    const afterSeq = Number(url.searchParams.get('afterSeq')) || 0;
    const beforeSeqRaw = Number(url.searchParams.get('beforeSeq') ?? '0') || 0;
    const limitRaw = Number(url.searchParams.get('limit') ?? '0') || 0;
    let filtered = allEvents;
    if (afterSeq > 0) {
      filtered = filtered.filter((ev) => ev.seq > afterSeq);
    }
    if (beforeSeqRaw > 0) {
      filtered = filtered.filter((ev) => ev.seq < beforeSeqRaw);
    }
    let truncated = false;
    if (limitRaw > 0 && filtered.length > limitRaw) {
      filtered = filtered.slice(filtered.length - limitRaw);
      truncated = true;
    }
    const earliestSeq = filtered[0]?.seq;
    return jsonResponse({
      events: filtered,
      totalCount,
      truncated,
      ...(earliestSeq !== undefined ? { earliestSeq } : {}),
    });
  }

  const screenMatch = path.match(/^\/api\/herdr\/agents\/([^/]+)\/screen$/);
  if (method === 'GET' && screenMatch?.[1]) {
    const target = decodeURIComponent(screenMatch[1]);
    const agentState = s.agentStates.get(target);
    const sourceParam = url.searchParams.get('source') === 'recent' ? 'recent' : 'visible';
    if (!agentState) {
      return jsonResponse({ ok: false, text: '', source: sourceParam, error: 'Agent not found' }, 404);
    }
    return jsonResponse({
      ok: true,
      text: agentState.screenText,
      source: sourceParam,
      status: agentState.info.agentStatus,
    });
  }

  const keysMatch = path.match(/^\/api\/herdr\/agents\/([^/]+)\/keys$/);
  if (method === 'POST' && keysMatch?.[1]) {
    const target = decodeURIComponent(keysMatch[1]);
    const body = parseJsonBody<{ keys?: string[] }>(rawBody);
    return handleHerdrKeys(s, target, Array.isArray(body.keys) ? body.keys : []);
  }

  const herdrPromptMatch = path.match(/^\/api\/herdr\/agents\/([^/]+)\/prompt$/);
  if (method === 'POST' && herdrPromptMatch?.[1]) {
    const target = decodeURIComponent(herdrPromptMatch[1]);
    const body = parseJsonBody<{ text?: string; attachments?: AttachmentRef[] }>(rawBody);
    return handleHerdrPrompt(s, target, body);
  }

  // Managed sessions & native sessions
  if (method === 'GET' && path === '/api/sessions') {
    const sessions = Array.from(s.managedSessions.values())
      .map((entry) => entry.session)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return jsonResponse({ sessions });
  }

  if (method === 'POST' && path === '/api/sessions') {
    const req = parseJsonBody<CreateSessionRequest>(rawBody);
    const id = `sess-demo-${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    const session: ChatSession = {
      id,
      title: req.title?.trim() || `${req.engine} 新对话 (Demo)`,
      engine: req.engine,
      cwd: req.cwd?.trim() || '/workspace/pocket-deck',
      mode: req.mode ?? 'accept-edits',
      model: req.model?.trim() || undefined,
      nativeSessionId: req.nativeSessionId,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      lastSeq: 0,
      lastPreview: '新托管会话已就绪',
    };
    s.managedSessions.set(id, { session, events: [] });
    return jsonResponse({ session }, 201);
  }

  const sessEventsMatch = path.match(/^\/api\/sessions\/([^/]+)\/events$/);
  if (method === 'GET' && sessEventsMatch?.[1]) {
    const id = decodeURIComponent(sessEventsMatch[1]);
    const entry = s.managedSessions.get(id);
    if (!entry) return jsonResponse({ error: 'Session not found' }, 404);
    const afterSeq = Number(url.searchParams.get('afterSeq')) || 0;
    return jsonResponse({
      session: entry.session,
      events: entry.events.filter((e) => e.seq > afterSeq),
    });
  }

  const sessPromptMatch = path.match(/^\/api\/sessions\/([^/]+)\/prompt$/);
  if (method === 'POST' && sessPromptMatch?.[1]) {
    const id = decodeURIComponent(sessPromptMatch[1]);
    const req = parseJsonBody<SendPromptRequest>(rawBody);
    return handleManagedPrompt(s, id, req);
  }

  const sessAbortMatch = path.match(/^\/api\/sessions\/([^/]+)\/abort$/);
  if (method === 'POST' && sessAbortMatch?.[1]) {
    const id = decodeURIComponent(sessAbortMatch[1]);
    const entry = s.managedSessions.get(id);
    if (entry) {
      entry.session = { ...entry.session, status: 'idle', updatedAt: new Date().toISOString() };
      broadcastChatMessage(id, { type: 'session_update', session: entry.session });
    }
    return jsonResponse({ ok: true });
  }

  const sessHandoffMatch = path.match(/^\/api\/sessions\/([^/]+)\/handoff-tmux$/);
  if (method === 'POST' && sessHandoffMatch?.[1]) {
    const id = decodeURIComponent(sessHandoffMatch[1]);
    const entry = s.managedSessions.get(id);
    const engine = entry?.session.engine ?? 'claude';
    const nativeId = entry?.session.nativeSessionId ?? id;
    const command =
      engine === 'codex'
        ? `codex resume ${nativeId}`
        : engine === 'agy'
          ? `agy --conversation ${nativeId}`
          : `${engine} --resume ${nativeId}`;
    return jsonResponse({
      tmuxSession: 'pocket-deck',
      command,
      cwd: entry?.session.cwd ?? '/workspace/pocket-deck',
      nativeSessionId: entry?.session.nativeSessionId,
    });
  }

  const sessMatch = path.match(/^\/api\/sessions\/([^/]+)$/);
  if (sessMatch?.[1]) {
    const id = decodeURIComponent(sessMatch[1]);
    if (method === 'PATCH') {
      const entry = s.managedSessions.get(id);
      if (!entry) return jsonResponse({ error: 'Session not found' }, 404);
      const req = parseJsonBody<UpdateSessionRequest>(rawBody);
      entry.session = {
        ...entry.session,
        title: req.title !== undefined ? req.title : entry.session.title,
        mode: req.mode !== undefined ? req.mode : entry.session.mode,
        model: req.model !== undefined ? req.model || undefined : entry.session.model,
        cwd: req.cwd !== undefined ? req.cwd : entry.session.cwd,
        updatedAt: new Date().toISOString(),
      };
      broadcastChatMessage(id, { type: 'session_update', session: entry.session });
      return jsonResponse({ session: entry.session });
    }
    if (method === 'DELETE') {
      s.managedSessions.delete(id);
      return jsonResponse({ ok: true });
    }
  }

  if (method === 'GET' && path === '/api/native-sessions') {
    const limit = Number(url.searchParams.get('limit') ?? '40') || 40;
    return jsonResponse({ sessions: s.nativeSessions.slice(0, limit) });
  }

  if (method === 'POST' && path === '/api/native-sessions/import') {
    const req = parseJsonBody<{
      engine: Exclude<AgentEngine, 'shell'>;
      nativeSessionId: string;
      cwd?: string;
      title?: string;
    }>(rawBody);
    const id = `sess-import-${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    const session: ChatSession = {
      id,
      title: req.title || `Imported ${req.engine} session`,
      engine: req.engine,
      cwd: req.cwd || '/workspace/pocket-deck',
      mode: 'accept-edits',
      nativeSessionId: req.nativeSessionId,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      lastSeq: 1,
      lastPreview: '已从本机历史记录导入（Demo）',
    };
    const events: ChatEvent[] = [
      {
        seq: 1,
        sessionId: id,
        timestamp: now,
        payload: {
          type: 'system_note',
          level: 'info',
          text: `已导入原生会话 ${req.nativeSessionId}（Demo 模式）。`,
          nativeSessionId: req.nativeSessionId,
        },
      },
    ];
    s.managedSessions.set(id, { session, events });
    return jsonResponse({ session, importedEvents: events.length });
  }

  // Git & workspace files
  if (method === 'GET' && path === '/api/git/status') {
    const cwd = url.searchParams.get('cwd') || '/workspace/pocket-deck';
    return jsonResponse(buildDemoGitStatus(s, cwd));
  }

  if (method === 'GET' && path === '/api/git/diff') {
    const cwd = url.searchParams.get('cwd') || '/workspace/pocket-deck';
    const filePath = url.searchParams.get('path') || undefined;
    return jsonResponse({
      cwd,
      path: filePath,
      diff: buildDemoGitDiff(s, cwd, filePath),
    });
  }

  if (method === 'GET' && path === '/api/files') {
    const cwd = url.searchParams.get('cwd') || '/workspace/pocket-deck';
    const rel = url.searchParams.get('rel') || '';
    return jsonResponse(listDemoFiles(s, cwd, rel));
  }

  if (method === 'GET' && path === '/api/files/content') {
    const cwd = url.searchParams.get('cwd') || '/workspace/pocket-deck';
    const rel = url.searchParams.get('rel') || '';
    const file = getDemoFileContent(s, cwd, rel);
    if (!file) return jsonResponse({ error: `File not found: ${rel}` }, 404);
    return jsonResponse(file);
  }

  if (method === 'GET' && path === '/api/files/raw') {
    const cwd = url.searchParams.get('cwd') || '/workspace/pocket-deck';
    const rel = url.searchParams.get('rel') || '';
    const file = getDemoFileContent(s, cwd, rel);
    if (!file) return jsonResponse({ error: `File not found: ${rel}` }, 404);
    return new Response(file.content, {
      status: 200,
      headers: { 'Content-Type': `${file.mimeType}; charset=utf-8` },
    });
  }

  if (method === 'POST' && path === '/api/upload') {
    const cwd = url.searchParams.get('cwd') || '/workspace/pocket-deck';
    const body = parseJsonBody<{ filename?: string; mimeType?: string; base64?: string }>(rawBody);
    const filename = body.filename || url.searchParams.get('filename') || 'upload.bin';
    const sizeBytes = body.base64 ? Math.floor((body.base64.length * 3) / 4) : 0;
    const attachment: AttachmentRef = {
      name: filename,
      path: `${cwd.replace(/\/+$/, '')}/.pocket-deck-uploads/${filename}`,
      mimeType: body.mimeType || 'application/octet-stream',
      sizeBytes,
    };
    return jsonResponse({ attachment });
  }

  // Snippets
  if (method === 'GET' && path === '/api/snippets') {
    return jsonResponse({ snippets: s.snippets });
  }
  if (method === 'POST' && path === '/api/snippets') {
    const body = parseJsonBody<Omit<Snippet, 'id'> & { id?: string }>(rawBody);
    const snippet: Snippet = {
      id: body.id || `snip-${Date.now().toString(36)}`,
      name: body.name || 'Untitled Snippet',
      command: body.command || 'echo ok',
      cwd: body.cwd,
      category: body.category || 'Custom',
      description: body.description,
    };
    s.snippets = [...s.snippets, snippet];
    return jsonResponse({ snippet }, 201);
  }
  const snipRunMatch = path.match(/^\/api\/snippets\/([^/]+)\/run$/);
  if (method === 'POST' && snipRunMatch?.[1]) {
    const id = decodeURIComponent(snipRunMatch[1]);
    const body = parseJsonBody<{ cwd?: string }>(rawBody);
    const snip = s.snippets.find((item) => item.id === id);
    if (!snip) return jsonResponse({ error: 'Snippet not found' }, 404);
    return jsonResponse(runDemoSnippet(snip, body.cwd || snip.cwd || '/workspace/pocket-deck'));
  }
  const snipDeleteMatch = path.match(/^\/api\/snippets\/([^/]+)$/);
  if (method === 'DELETE' && snipDeleteMatch?.[1]) {
    const id = decodeURIComponent(snipDeleteMatch[1]);
    s.snippets = s.snippets.filter((item) => item.id !== id);
    return jsonResponse({ ok: true });
  }

  // Usage dashboard & config
  if (method === 'GET' && path === '/api/usage') {
    return jsonResponse(buildDemoUsageDashboard(s));
  }
  if (method === 'GET' && path === '/api/usage/config') {
    return jsonResponse({ feedUrl: s.usageFeedUrl });
  }
  if (method === 'PUT' && path === '/api/usage/config') {
    const body = parseJsonBody<Partial<UsageConfig>>(rawBody);
    s.usageFeedUrl = typeof body.feedUrl === 'string' ? body.feedUrl.trim() : '';
    return jsonResponse({ feedUrl: s.usageFeedUrl });
  }

  // CLI Permissions (Demo in-memory mock)
  const resolveDemoPermMeta = (rawEng: unknown, rawScope: unknown) => {
    const norm = typeof rawEng === 'string' ? rawEng.trim().toLowerCase() : '';
    const engine: CliPermissionEngine = norm === 'claude' ? 'claude' : norm === 'codex' ? 'codex' : 'agy';
    const scope: CliPermissionScope = engine !== 'agy' && rawScope === 'project' ? 'project' : 'global';
    const filePath =
      engine === 'agy'
        ? '~/.gemini/antigravity-cli/settings.json'
        : engine === 'codex'
          ? scope === 'project'
            ? '.codex/rules/default.rules'
            : '~/.codex/rules/default.rules'
          : scope === 'project'
            ? '.claude/settings.local.json'
            : '~/.claude/settings.json';
    return { engine, scope, key: `${engine}:${scope}`, filePath };
  };

  if (method === 'GET' && path === '/api/cli-permissions') {
    const { engine, scope, key, filePath } = resolveDemoPermMeta(
      url.searchParams.get('engine'),
      url.searchParams.get('scope'),
    );
    const entry = s.cliPermissions[key]!;
    return jsonResponse({
      engine,
      scope,
      supported: true,
      filePath,
      exists: true,
      allow: [...entry.allow],
      deny: [...entry.deny],
      ...(entry.toolPermission ? { toolPermission: entry.toolPermission } : {}),
    });
  }

  if ((method === 'POST' || method === 'DELETE') && path === '/api/cli-permissions/rule') {
    const body = parseJsonBody<Partial<CliPermissionMutationRequest>>(rawBody);
    const { engine, scope, key, filePath } = resolveDemoPermMeta(body.engine, body.scope);
    const kind = body.kind === 'deny' ? 'deny' : 'allow';
    const rule = typeof body.rule === 'string' ? body.rule.trim() : '';
    if (!rule) return jsonResponse({ error: 'Permission rule cannot be empty' }, 400);
    const entry = s.cliPermissions[key]!;
    s.cliPermissions[key] = entry;
    let changed = false;
    if (method === 'POST') {
      if (!entry[kind].includes(rule)) {
        entry[kind] = [...entry[kind], rule];
        changed = true;
      }
    } else {
      const next = entry[kind].filter((r) => r !== rule);
      if (next.length !== entry[kind].length) {
        entry[kind] = next;
        changed = true;
      }
    }
    return jsonResponse({
      engine,
      scope,
      supported: true,
      filePath,
      exists: true,
      allow: [...entry.allow],
      deny: [...entry.deny],
      ...(entry.toolPermission ? { toolPermission: entry.toolPermission } : {}),
      changed,
    });
  }

  // Notify config & test
  if (method === 'GET' && path === '/api/notify') {
    return jsonResponse({ notify: s.notifyConfig });
  }
  if (method === 'PUT' && path === '/api/notify') {
    const body = parseJsonBody<Partial<NotifyConfig>>(rawBody);
    s.notifyConfig = { ...s.notifyConfig, ...body };
    return jsonResponse({ notify: s.notifyConfig });
  }
  if (method === 'POST' && path === '/api/notify/test') {
    return jsonResponse({
      ok: true,
      results: [{ channel: 'ntfy', ok: true, detail: 'Demo push simulated (zero network calls)' }],
    });
  }
  if (method === 'POST' && path === '/api/notify/event') {
    const body = parseJsonBody<Partial<NotifyEventSubmitRequest>>(rawBody);
    const title =
      typeof body.title === 'string' ? body.title.replace(/\r\n/g, '\n').trim().slice(0, 120) : '';
    const reason =
      typeof body.reason === 'string' ? body.reason.replace(/\r\n/g, '\n').trim().slice(0, 48) : '';
    if (!title && !reason) {
      return jsonResponse({ error: 'Notification title or reason is required' }, 400);
    }
    const level: NotifyEventLevel =
      body.level === 'ok' || body.level === 'warn' || body.level === 'error' || body.level === 'info'
        ? body.level
        : 'info';
    const bodyText =
      typeof body.body === 'string' ? body.body.replace(/\r\n/g, '\n').trim().slice(0, 500) : '';
    const source =
      typeof body.source === 'string'
        ? body.source.replace(/\r\n/g, '\n').trim().slice(0, 48) || undefined
        : undefined;
    const summary =
      typeof body.summary === 'string'
        ? body.summary.replace(/\r\n/g, '\n').trim().slice(0, 240) || undefined
        : undefined;
    const rawTarget = typeof body.agentTarget === 'string' ? body.agentTarget.trim().slice(0, 64) : '';
    const agentTarget = rawTarget && /^[a-zA-Z0-9:._-]{1,64}$/.test(rawTarget) ? rawTarget : undefined;

    s.notifyEventSeq += 1;
    const event: ExternalNotifyEvent = {
      id: s.notifyEventSeq,
      timestamp: new Date().toISOString(),
      title: title || reason,
      body: bodyText,
      level,
      ...(source ? { source } : {}),
      ...(reason ? { reason } : {}),
      ...(summary ? { summary } : {}),
      ...(agentTarget ? { agentTarget } : {}),
    };
    s.notifyEvents.push(event);
    if (s.notifyEvents.length > 60) {
      s.notifyEvents.splice(0, s.notifyEvents.length - 60);
    }
    s.herdr.notifyEventSeq = s.notifyEventSeq;

    const external =
      body.dispatchExternal !== false
        ? [{ channel: 'ntfy', ok: true, detail: 'Demo push simulated (zero network calls)' }]
        : [];
    return jsonResponse({ ok: true, event, external }, 201);
  }
  if (method === 'GET' && path === '/api/notify/events') {
    const afterRaw = Number(url.searchParams.get('afterId') ?? '0');
    const afterId = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0;
    const events = afterId > 0 ? s.notifyEvents.filter((ev) => ev.id > afterId) : [...s.notifyEvents];
    return jsonResponse({ latestId: s.notifyEventSeq, events });
  }

  return jsonResponse({ error: `Unhandled demo route: ${method} ${path}` }, 404);
}

// ============================================================================
// Virtual Interactive ANSI Shell & Managed Chat WebSocket
// ============================================================================

const SHELL_COMMANDS = [
  'help',
  'ls',
  'git status',
  'git diff',
  'uname -a',
  'whoami',
  'pwd',
  'cd',
  'cat README.md',
  'nvidia-smi',
  'uptime',
  'date',
  'clear',
];

type WsEventListener = (event: Event) => void;

class DemoVirtualWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  readonly protocol = '';
  readonly extensions = '';
  readonly bufferedAmount = 0;
  binaryType: BinaryType = 'blob';
  readyState: number = DemoVirtualWebSocket.CONNECTING;

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  private readonly listeners = new Map<string, Set<WsEventListener>>();
  private readonly mode: 'terminal' | 'chat';
  private readonly parsedUrl: URL;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  // Interactive shell state
  private cwd = '/workspace/pocket-deck';
  private lineBuffer = '';
  private cursorPos = 0;
  private history: string[] = ['git status', 'ls', 'uname -a'];
  private historyIdx = -1;
  private chatSessionId: string | null = null;

  constructor(url: string) {
    this.url = url;
    this.parsedUrl = new URL(url);
    this.mode = this.parsedUrl.pathname.startsWith('/ws/chat') ? 'chat' : 'terminal';
    activeSockets.add(this);

    const openTimer = setTimeout(() => {
      this.timers.delete(openTimer);
      this.readyState = DemoVirtualWebSocket.OPEN;
      this.dispatch('open', new Event('open'));
      if (this.mode === 'chat') {
        this.handleChatOpen();
      }
    }, 10);
    this.timers.add(openTimer);
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return;
    const fn: WsEventListener = typeof listener === 'function' ? listener : (ev) => listener.handleEvent(ev);
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener || typeof listener !== 'function') return;
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    this.dispatch(event.type, event);
    return true;
  }

  emitServerJson(payload: TerminalServerMsg | ChatWsServerMsg): void {
    const ev = new MessageEvent('message', { data: JSON.stringify(payload) });
    this.dispatch('message', ev);
  }

  send(raw: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.readyState !== DemoVirtualWebSocket.OPEN) return;
    const text = typeof raw === 'string' ? raw : '';
    if (!text) return;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    if (parsed.type === 'ping') {
      this.emitServerJson({ type: 'pong' });
      return;
    }

    if (this.mode === 'terminal') {
      this.handleTerminalMessage(parsed as TerminalClientMsg);
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === DemoVirtualWebSocket.CLOSED) return;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.readyState = DemoVirtualWebSocket.CLOSED;
    activeSockets.delete(this);
    if (this.chatSessionId) {
      chatListeners.get(this.chatSessionId)?.delete(this);
    }
    const closeEv =
      typeof CloseEvent !== 'undefined'
        ? new CloseEvent('close', { code, reason, wasClean: true })
        : (new Event('close') as CloseEvent);
    this.dispatch('close', closeEv);
  }

  private dispatch(type: string, ev: Event): void {
    if (type === 'open') this.onopen?.(ev);
    else if (type === 'message') this.onmessage?.(ev as MessageEvent);
    else if (type === 'error') this.onerror?.(ev);
    else if (type === 'close') this.onclose?.(ev as CloseEvent);

    const set = this.listeners.get(type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(ev);
      }
    }
  }

  private handleChatOpen(): void {
    const sessionId = this.parsedUrl.searchParams.get('sessionId') || '';
    const afterSeq = Number(this.parsedUrl.searchParams.get('afterSeq')) || 0;
    const entry = state!.managedSessions.get(sessionId);
    if (!entry) {
      this.emitServerJson({ type: 'error', message: `Session ${sessionId} not found` });
      return;
    }
    this.chatSessionId = sessionId;
    let listeners = chatListeners.get(sessionId);
    if (!listeners) {
      listeners = new Set();
      chatListeners.set(sessionId, listeners);
    }
    listeners.add(this);
    this.emitServerJson({
      type: 'snapshot',
      session: entry.session,
      events: entry.events.filter((ev) => ev.seq > afterSeq),
    });
  }

  private formatPrompt(): string {
    return `\x1b[1;32mpocketdeck@demo:${this.cwd} $ \x1b[0m`;
  }

  private writeTerm(data: string): void {
    this.emitServerJson({ type: 'output', data });
  }

  private handleTerminalMessage(msg: TerminalClientMsg): void {
    if (msg.type === 'resize') return;

    if (msg.type === 'attach') {
      if (msg.cwd && state?.workspaces.has(msg.cwd)) {
        this.cwd = msg.cwd;
      } else {
        this.cwd = '/workspace/pocket-deck';
      }
      this.lineBuffer = '';
      this.cursorPos = 0;
      this.historyIdx = -1;

      this.emitServerJson({
        type: 'ready',
        ptyId: 'demo-pty-1',
        backend: msg.backend ?? 'shell',
        target: msg.herdrTarget,
        tmuxSession: msg.tmuxSession,
        cwd: this.cwd,
      });

      const targetTag = msg.herdrTarget ? ` (${msg.herdrTarget})` : '';
      const banner = [
        `\x1b[1;36mPocketDeck Interactive Demo Shell${targetTag}\x1b[0m`,
        '\x1b[90mZero-backend virtual PTY · try: help, ls, git status, uname -a, whoami, pwd, clear\x1b[0m',
        '',
      ].join('\r\n');
      this.writeTerm(`${banner}${this.formatPrompt()}`);
      return;
    }

    if (msg.type === 'input') {
      this.processInputData(msg.data);
    }
  }

  private redrawLine(nextLine: string, nextCursor = nextLine.length): void {
    this.lineBuffer = nextLine;
    this.cursorPos = Math.max(0, Math.min(nextLine.length, nextCursor));
    const backSteps = this.lineBuffer.length - this.cursorPos;
    const moveBack = backSteps > 0 ? `\x1b[${backSteps}D` : '';
    this.writeTerm(`\r\x1b[2K${this.formatPrompt()}${this.lineBuffer}${moveBack}`);
  }

  private processInputData(data: string): void {
    let i = 0;
    while (i < data.length) {
      const ch = data[i]!;

      // ANSI escape sequences (Arrow keys, Home, End, Delete)
      if (ch === '\x1b') {
        if (data[i + 1] === '[') {
          const code = data[i + 2];
          if (code === 'A') {
            // Arrow Up -> older history
            if (this.history.length > 0) {
              if (this.historyIdx === -1) {
                this.historyIdx = this.history.length - 1;
              } else if (this.historyIdx > 0) {
                this.historyIdx -= 1;
              }
              this.redrawLine(this.history[this.historyIdx]!);
            }
            i += 3;
            continue;
          }
          if (code === 'B') {
            // Arrow Down -> newer history
            if (this.historyIdx !== -1) {
              if (this.historyIdx < this.history.length - 1) {
                this.historyIdx += 1;
                this.redrawLine(this.history[this.historyIdx]!);
              } else {
                this.historyIdx = -1;
                this.redrawLine('');
              }
            }
            i += 3;
            continue;
          }
          if (code === 'D') {
            // Arrow Left
            if (this.cursorPos > 0) {
              this.cursorPos -= 1;
              this.writeTerm('\x1b[D');
            }
            i += 3;
            continue;
          }
          if (code === 'C') {
            // Arrow Right
            if (this.cursorPos < this.lineBuffer.length) {
              this.cursorPos += 1;
              this.writeTerm('\x1b[C');
            }
            i += 3;
            continue;
          }
          if (code === 'H') {
            // Home
            this.redrawLine(this.lineBuffer, 0);
            i += 3;
            continue;
          }
          if (code === 'F') {
            // End
            this.redrawLine(this.lineBuffer, this.lineBuffer.length);
            i += 3;
            continue;
          }
          if (code === '3' && data[i + 3] === '~') {
            // Delete key
            if (this.cursorPos < this.lineBuffer.length) {
              const next =
                this.lineBuffer.slice(0, this.cursorPos) + this.lineBuffer.slice(this.cursorPos + 1);
              this.redrawLine(next, this.cursorPos);
            }
            i += 4;
            continue;
          }
          // Skip other CSI sequences cleanly
          let end = i + 2;
          while (end < data.length && !/[@-~]/.test(data[end]!)) end += 1;
          i = Math.min(data.length, end + 1);
          continue;
        }
        // Standalone Esc or SS3 sequence
        if (data[i + 1] === 'O' && i + 2 < data.length) {
          i += 3;
          continue;
        }
        i += 1;
        continue;
      }

      // Ctrl+C
      if (ch === '\x03') {
        this.lineBuffer = '';
        this.cursorPos = 0;
        this.historyIdx = -1;
        this.writeTerm(`^C\r\n${this.formatPrompt()}`);
        i += 1;
        continue;
      }

      // Ctrl+L -> clear screen
      if (ch === '\x0c') {
        this.writeTerm(`\x1b[2J\x1b[H${this.formatPrompt()}${this.lineBuffer}`);
        i += 1;
        continue;
      }

      // Ctrl+U -> clear line
      if (ch === '\x15') {
        this.redrawLine('');
        i += 1;
        continue;
      }

      // Ctrl+W -> delete previous word
      if (ch === '\x17') {
        const before = this.lineBuffer.slice(0, this.cursorPos).replace(/\S+\s*$/, '');
        const after = this.lineBuffer.slice(this.cursorPos);
        this.redrawLine(before + after, before.length);
        i += 1;
        continue;
      }

      // Tab completion
      if (ch === '\t') {
        const prefix = this.lineBuffer.trimStart();
        if (prefix) {
          const match = SHELL_COMMANDS.find((cmd) => cmd.startsWith(prefix) && cmd !== prefix);
          if (match) {
            this.redrawLine(match);
          }
        }
        i += 1;
        continue;
      }

      // Backspace
      if (ch === '\x7f' || ch === '\b') {
        if (this.cursorPos > 0) {
          if (this.cursorPos === this.lineBuffer.length) {
            this.lineBuffer = this.lineBuffer.slice(0, -1);
            this.cursorPos -= 1;
            this.writeTerm('\b \b');
          } else {
            const next = this.lineBuffer.slice(0, this.cursorPos - 1) + this.lineBuffer.slice(this.cursorPos);
            this.redrawLine(next, this.cursorPos - 1);
          }
        }
        i += 1;
        continue;
      }

      // Enter (\r or \n)
      if (ch === '\r' || ch === '\n') {
        const cmd = this.lineBuffer.trim();
        this.lineBuffer = '';
        this.cursorPos = 0;
        this.historyIdx = -1;
        this.writeTerm('\r\n');
        this.executeCommand(cmd);
        if (ch === '\r' && data[i + 1] === '\n') {
          i += 2;
        } else {
          i += 1;
        }
        continue;
      }

      // Printable character
      if (ch >= ' ') {
        if (this.cursorPos === this.lineBuffer.length) {
          this.lineBuffer += ch;
          this.cursorPos += 1;
          this.writeTerm(ch);
        } else {
          const next = this.lineBuffer.slice(0, this.cursorPos) + ch + this.lineBuffer.slice(this.cursorPos);
          this.redrawLine(next, this.cursorPos + 1);
        }
      }

      i += 1;
    }
  }

  private executeCommand(cmd: string): void {
    if (!cmd) {
      this.writeTerm(this.formatPrompt());
      return;
    }

    if (this.history[this.history.length - 1] !== cmd) {
      this.history.push(cmd);
    }

    if (cmd === 'clear') {
      this.writeTerm(`\x1b[2J\x1b[H${this.formatPrompt()}`);
      return;
    }

    let output = '';

    if (cmd === 'help') {
      output = [
        '\x1b[1;36mAvailable Demo Commands:\x1b[0m',
        '  \x1b[32mhelp\x1b[0m          Show this command summary',
        '  \x1b[32mls\x1b[0m            List files in current workspace',
        '  \x1b[32mgit status\x1b[0m    Inspect demo Git branch and changed files',
        '  \x1b[32mgit diff\x1b[0m      Preview unified diff in terminal',
        '  \x1b[32muname -a\x1b[0m      Show synthetic Linux kernel info',
        '  \x1b[32mwhoami\x1b[0m        Print demo shell user',
        '  \x1b[32mpwd\x1b[0m           Print working directory',
        '  \x1b[32mcd <dir>\x1b[0m      Switch workspace (pocket-deck, api-gateway, ml-trainer)',
        '  \x1b[32mcat <file>\x1b[0m    Print file content (e.g. cat README.md)',
        '  \x1b[32mnvidia-smi\x1b[0m    Show demo RTX 4090 status',
        '  \x1b[32mclear\x1b[0m         Clear terminal screen',
      ].join('\r\n');
    } else if (cmd === 'whoami') {
      output = 'pocketdeck';
    } else if (cmd === 'pwd') {
      output = this.cwd;
    } else if (cmd === 'uname -a' || cmd === 'uname') {
      output =
        cmd === 'uname' ? 'Linux' : 'Linux tokyo-demo-box 6.8.0-demo #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux';
    } else if (cmd === 'date') {
      output = new Date().toUTCString();
    } else if (cmd === 'uptime') {
      output = ' 14:22:08 up 14 days, 10:50,  1 user,  load average: 1.42, 1.18, 0.96';
    } else if (cmd === 'nvidia-smi') {
      output = [
        '+-----------------------------------------------------------------------------+',
        '| GPU  Name                       Temp  Util   Memory-Usage                   |',
        '|   0  NVIDIA RTX 4090 (Demo)      52C   34%    8420MiB / 24564MiB            |',
        '+-----------------------------------------------------------------------------+',
      ].join('\r\n');
    } else if (/^ls(?:\s+.*)?$/.test(cmd)) {
      const listing = listDemoFiles(state!, this.cwd, '');
      output = listing.entries.map((e) => (e.isDir ? `\x1b[1;34m${e.name}/\x1b[0m` : e.name)).join('  ');
    } else if (cmd === 'git status' || cmd === 'git status -sb') {
      const st = buildDemoGitStatus(state!, this.cwd);
      const lines = [
        `On branch \x1b[1;36m${st.branch}\x1b[0m`,
        `Your branch is ahead of 'origin/${st.branch}' by ${st.ahead} commits.`,
      ];
      for (const f of st.files) {
        const color = f.staged ? '\x1b[32m' : '\x1b[31m';
        lines.push(`  ${color}modified:   ${f.path}\x1b[0m`);
      }
      output = lines.join('\r\n');
    } else if (cmd === 'git diff') {
      const diff = buildDemoGitDiff(state!, this.cwd, 'src/server.ts');
      output = diff
        .split('\n')
        .map((line) => {
          if (line.startsWith('+') && !line.startsWith('+++')) return `\x1b[32m${line}\x1b[0m`;
          if (line.startsWith('-') && !line.startsWith('---')) return `\x1b[31m${line}\x1b[0m`;
          if (line.startsWith('@@')) return `\x1b[36m${line}\x1b[0m`;
          return line;
        })
        .join('\r\n');
    } else if (cmd.startsWith('cd ')) {
      const target = cmd.slice(3).trim();
      const resolved = target.startsWith('/')
        ? target.replace(/\/+$/, '')
        : target === '..'
          ? '/workspace'
          : `/workspace/${target.replace(/^\.\//, '').replace(/\/+$/, '')}`;
      if (resolved === '/workspace' || state?.workspaces.has(resolved)) {
        this.cwd = resolved;
      } else {
        output = `bash: cd: ${target}: No such directory`;
      }
    } else if (cmd.startsWith('cat ')) {
      const rel = cmd.slice(4).trim();
      const file = getDemoFileContent(state!, this.cwd, rel);
      output = file ? file.content.replace(/\n/g, '\r\n') : `cat: ${rel}: No such file in demo workspace`;
    } else if (cmd.startsWith('echo ')) {
      output = cmd.slice(5);
    } else {
      output = `bash: ${cmd.split(/\s+/)[0]}: command not found (demo shell — type 'help')`;
    }

    if (output) {
      this.writeTerm(`${output}\r\n${this.formatPrompt()}`);
    } else {
      this.writeTerm(this.formatPrompt());
    }
  }
}

export function installDemoRuntime(): void {
  if (installed) return;
  state = createInitialDemoState();
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;

  const prevFetch = originalFetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (!isDemoHttpUrl(urlStr) || !state) {
      return prevFetch.call(globalThis, input, init);
    }

    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    let rawBody = '';
    if (typeof init?.body === 'string') {
      rawBody = init.body;
    } else if (input instanceof Request && method !== 'GET' && method !== 'HEAD') {
      rawBody = await input.clone().text();
    }

    return routeDemoRequest(state, new URL(urlStr), method, rawBody, init?.signal);
  };

  if (typeof originalWebSocket === 'function') {
    const WrappedWebSocket = new Proxy(originalWebSocket, {
      construct(target, args, newTarget) {
        const firstArg = args[0];
        const urlStr =
          typeof firstArg === 'string' ? firstArg : firstArg instanceof URL ? firstArg.toString() : '';
        if (isDemoWsUrl(urlStr)) {
          return new DemoVirtualWebSocket(urlStr);
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    globalThis.WebSocket = WrappedWebSocket;
  } else {
    globalThis.WebSocket = DemoVirtualWebSocket as unknown as typeof globalThis.WebSocket;
  }

  installed = true;
}

export function uninstallDemoRuntime(): void {
  if (!installed) return;

  for (const sock of Array.from(activeSockets)) {
    sock.close();
  }
  activeSockets.clear();
  chatListeners.clear();

  if (originalFetch) {
    globalThis.fetch = originalFetch;
  }
  if (originalWebSocket) {
    globalThis.WebSocket = originalWebSocket;
  }

  originalFetch = null;
  originalWebSocket = null;
  state = null;
  installed = false;
}
