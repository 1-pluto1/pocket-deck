import type {
  AgentEngineInfo,
  ChatEvent,
  ChatSession,
  DailyTpsPoint,
  ExternalNotifyEvent,
  FileEntry,
  GitFileStatus,
  GitStatusResponse,
  HerdrAgentInfo,
  HerdrPaneInfo,
  HerdrStatus,
  HerdrWorkspaceInfo,
  ModelPriceRate,
  ModelSpeedEntry,
  NativeSessionEntry,
  NotifyConfig,
  PairingInfo,
  RecentSpeedSample,
  RemoteGpuResponse,
  ServerInfo,
  Snippet,
  SshHostEntry,
  TailscaleStatus,
  UsageDashboardResponse,
  UsageMachineFeed,
  UsageRow,
} from '@pocket-deck/shared';
import { DEMO_BASE_URL, DEMO_SERVER_PROFILE, DEMO_TOKEN } from './demo-env';

export { DEMO_BASE_URL, DEMO_SERVER_PROFILE, DEMO_TOKEN };

export interface DemoChoiceOption {
  label: string;
  description: string;
  recommended?: boolean;
  replyMarkdown: string;
  previewSummary: string;
}

export interface DemoPendingChoice {
  toolId: string;
  turnId: string;
  question: string;
  header: string;
  cursorIndex: number;
  options: DemoChoiceOption[];
}

export interface DemoHerdrAgentState {
  info: HerdrAgentInfo;
  events: ChatEvent[];
  screenText: string;
  activeModel: string;
  pendingChoice: DemoPendingChoice | null;
}

export interface DemoManagedSessionState {
  session: ChatSession;
  events: ChatEvent[];
}

export interface DemoVirtualFile {
  rel: string;
  mimeType: string;
  content: string;
  mtimeMs: number;
}

export interface DemoWorkspaceFixture {
  cwd: string;
  branch: string;
  ahead: number;
  behind: number;
  gitFiles: GitFileStatus[];
  diffs: Record<string, string>;
  files: DemoVirtualFile[];
}

export interface DemoState {
  alias: string;
  hostname: string;
  version: string;
  herdr: HerdrStatus;
  agentStates: Map<string, DemoHerdrAgentState>;
  nextPaneNum: number;
  managedSessions: Map<string, DemoManagedSessionState>;
  nativeSessions: NativeSessionEntry[];
  snippets: Snippet[];
  notifyConfig: NotifyConfig;
  notifyEvents: ExternalNotifyEvent[];
  notifyEventSeq: number;
  usageFeedUrl: string;
  cliPermissions: Record<string, { allow: string[]; deny: string[]; toolPermission?: string }>;
  workspaces: Map<string, DemoWorkspaceFixture>;
}

const RELEASE_CHOICE_OPTIONS: DemoChoiceOption[] = [
  {
    label: '金丝雀灰度发布 (Canary 10%)',
    description: '先切流 10% 观察 15 分钟 P99 延迟与错误率，确认稳定后全量放量',
    recommended: true,
    previewSummary: '已启动 v0.3.1 金丝雀灰度发布（10% 流量观察中）',
    replyMarkdown: [
      '已确认选择 **金丝雀灰度发布 (Canary 10%)**，部署流水线已执行完成：',
      '',
      '| 阶段 | 目标流量 | P99 延迟 | 错误率 | 状态 |',
      '| --- | --- | --- | --- | --- |',
      '| Build & Sign | Zero-GMS APK + PWA | — | 0.00% | 已完成 |',
      '| Canary 10% | `edge-tokyo-01` | 18.4 ms | 0.00% | 健康观察中 |',
      '| Full Rollout | 100% 生产节点 | 预计 15m 后 | — | 待触发 |',
      '',
      '当前所有健康探针均返回 `200 OK`，可随时回复 `promote` 推进至 100% 全量发布。',
    ].join('\n'),
  },
  {
    label: '蓝绿全量发布 (Blue-Green)',
    description: '构建新版本并一次性切流，保留旧版本实例 30 分钟支持秒级回滚',
    previewSummary: '已完成 Blue-Green 切流至 v0.3.1（保留回滚槽位）',
    replyMarkdown: [
      '已确认选择 **蓝绿全量发布 (Blue-Green)**，流量已平滑切换至 `green` 集群：',
      '',
      '- **当前激活槽位**: `green (v0.3.1)`',
      '- **热备回滚槽位**: `blue (v0.2.9)`（保留 30 分钟）',
      '- **健康检查**: `/api/health` 连续 10 次探测通过，平均 RTT `17 ms`',
    ].join('\n'),
  },
  {
    label: '仅发布 GitHub Release & APK',
    description: '生成 Release Notes 与 Zero-GMS Android APK，不重启现网守护进程',
    previewSummary: '已打包 Zero-GMS APK 与 GitHub Release 草稿',
    replyMarkdown: [
      '已按 **仅发布 GitHub Release & APK** 策略完成打包，未触碰在线服务：',
      '',
      '```bash',
      'dist-apk/pocketdeck-v0.3.1-zero-gms.apk  (4.6 MB · SHA256 verified)',
      'packages/daemon/pocket-deck-0.3.1.tgz    (118 KB · ESM)',
      '```',
      '',
      'Release Draft 已准备就绪，随时可在 GitHub Releases 页面点击 Publish。',
    ].join('\n'),
  },
];

export function renderChoiceScreenText(choice: DemoPendingChoice): string {
  const lines: string[] = [
    '╭────────────────────────────────────────────────────────────────╮',
    `│ ${choice.header}                                                       │`,
    '├────────────────────────────────────────────────────────────────┤',
    `│ ${choice.question}`,
    '│',
  ];
  choice.options.forEach((opt, idx) => {
    const cursor = idx === choice.cursorIndex ? '❯' : ' ';
    const rec = opt.recommended ? ' (Recommended)' : '';
    lines.push(`│ ${cursor} ${idx + 1}. ${opt.label}${rec}`);
    lines.push(`│      ${opt.description}`);
  });
  lines.push('│');
  lines.push('│ ↑/↓ to navigate · Enter to select · Esc to cancel');
  lines.push('╰────────────────────────────────────────────────────────────────╯');
  return lines.join('\n');
}

function isoMinutesAgo(minutesAgo: number): string {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}

function formatYmdShanghai(date: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC
  }
  return date.toISOString().slice(0, 10);
}

function daysAgoYmd(daysAgo: number): string {
  return formatYmdShanghai(new Date(Date.now() - daysAgo * 86_400_000));
}

function createInitialAgentStates(): {
  herdr: HerdrStatus;
  agentStates: Map<string, DemoHerdrAgentState>;
} {
  const pendingChoice: DemoPendingChoice = {
    toolId: 'tool-w1-choice',
    turnId: 'turn-w1-1',
    question: '请选择 PocketDeck v0.3.1 的部署策略？',
    header: '发布策略确认',
    cursorIndex: 0,
    options: RELEASE_CHOICE_OPTIONS,
  };

  const w1Info: HerdrAgentInfo = {
    paneId: 'w1:p1',
    workspaceId: 'w1',
    workspaceLabel: 'pocket-deck',
    tabId: 't1',
    terminalId: 'term-1',
    terminalTitle: 'agy · pocket-deck',
    agent: 'agy',
    agentName: 'release-bot',
    agentStatus: 'blocked',
    cwd: '/workspace/pocket-deck',
    focused: true,
    nativeSessionId: 'demo-agy-release-01',
    sessionSource: 'herdr',
    stateChangeSeq: 7,
    activeTool: 'ask_question',
    lastPreview: '请选择 PocketDeck v0.3.1 的部署策略？',
    lastActivityAt: isoMinutesAgo(1),
  };

  const w1Events: ChatEvent[] = [
    {
      seq: 1,
      sessionId: 'w1:p1',
      timestamp: isoMinutesAgo(3),
      payload: {
        type: 'user_message',
        text: '请检查 release/v0.3.1 分支的测试与构建状态，准备执行发布流程。',
      },
    },
    {
      seq: 2,
      sessionId: 'w1:p1',
      timestamp: isoMinutesAgo(3),
      payload: {
        type: 'turn_start',
        turnId: 'turn-w1-1',
        engine: 'agy',
        mode: 'accept-edits',
        model: 'gemini-4-neon-xhigh',
      },
    },
    {
      seq: 3,
      sessionId: 'w1:p1',
      timestamp: isoMinutesAgo(2),
      payload: {
        type: 'thinking_delta',
        turnId: 'turn-w1-1',
        text: '先运行全量 Vitest 测试与构建检查，确认 Zero-GMS / Zero-ACP 约束全部通过后，再向用户确认本次部署策略。',
      },
    },
    {
      seq: 4,
      sessionId: 'w1:p1',
      timestamp: isoMinutesAgo(2),
      payload: {
        type: 'tool_start',
        turnId: 'turn-w1-1',
        toolId: 'tool-w1-checks',
        toolName: 'run_command',
        input: JSON.stringify({ CommandLine: 'VITEST_MAX_THREADS=2 pnpm test && pnpm build' }),
      },
    },
    {
      seq: 5,
      sessionId: 'w1:p1',
      timestamp: isoMinutesAgo(2),
      payload: {
        type: 'tool_result',
        turnId: 'turn-w1-1',
        toolId: 'tool-w1-checks',
        toolName: 'run_command',
        output:
          '✓ @pocket-deck/daemon: 42 passed (1.4s)\n✓ @pocket-deck/web: 68 passed (2.1s)\n✓ Zero-GMS & Zero-ACP invariants verified\n✓ dist/ built cleanly in 4.6s',
      },
    },
    {
      seq: 6,
      sessionId: 'w1:p1',
      timestamp: isoMinutesAgo(1),
      payload: {
        type: 'text_delta',
        turnId: 'turn-w1-1',
        text: '全量 110 项单测、Biome 规范检查以及 Zero-GMS / Zero-ACP 架构守卫均已通过。继续执行前，请选择发布方式：',
      },
    },
    {
      seq: 7,
      sessionId: 'w1:p1',
      timestamp: isoMinutesAgo(1),
      payload: {
        type: 'tool_start',
        turnId: 'turn-w1-1',
        toolId: pendingChoice.toolId,
        toolName: 'ask_question',
        input: JSON.stringify({
          questions: [
            {
              question: pendingChoice.question,
              header: pendingChoice.header,
              is_multi_select: false,
              options: pendingChoice.options.map((opt) => ({
                label: opt.recommended ? `(Recommended) ${opt.label}` : opt.label,
                description: opt.description,
              })),
            },
          ],
        }),
      },
    },
  ];

  const w2Info: HerdrAgentInfo = {
    paneId: 'w2:p1',
    workspaceId: 'w2',
    workspaceLabel: 'api-gateway',
    tabId: 't2',
    terminalId: 'term-2',
    terminalTitle: 'claude · api-gateway',
    agent: 'claude',
    agentName: 'perf-architect',
    agentStatus: 'done',
    cwd: '/workspace/api-gateway',
    focused: false,
    nativeSessionId: 'demo-claude-perf-02',
    sessionSource: 'herdr',
    stateChangeSeq: 12,
    lastPreview: 'Radix Trie 路由重构完成，P99 延迟从 14.6ms 降至 0.42ms',
    lastActivityAt: isoMinutesAgo(4),
  };

  const w2Markdown = [
    '已完成网关路由表从线性正则匹配重构为 **Compressed Radix Trie**，并跑完了 60s 压测。',
    '',
    '### 复杂度与吞吐分析',
    '',
    '当路由规则数量为 $N$、请求路径段长度为 $L$ 时，旧实现排序二分方案仍需 $O(N \\log N)$ 预处理与动态回溯，而压缩前缀树将单次匹配稳定在 $O(L)$ 且零正则回溯：',
    '',
    '$$',
    'T_{\\text{lookup}}(L, N) = \\mathcal{O}(L) \\ll \\mathcal{O}(N \\log N), \\quad \\text{Speedup}_{P99} = \\frac{14.60\\text{ ms}}{0.42\\text{ ms}} \\approx 34.8\\times',
    '$$',
    '',
    '### 基准对比（点击表格右上角可全屏 & 冻结首列查看）',
    '',
    '| 路由方案 | 理论复杂度 | P50 延迟 | P99 延迟 | 峰值 QPS | 堆内存 | 零分配路径 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| Linear Scan | $O(N)$ | 2.40 ms | 14.60 ms | 18,400 | 4.2 MB | 否 |',
    '| Binary Prefix | $O(N \\log N)$ | 0.88 ms | 3.90 ms | 54,200 | 6.8 MB | 部分 |',
    '| Compiled Regex | $O(N \\cdot L)$ | 1.95 ms | 11.20 ms | 23,100 | 9.4 MB | 否 |',
    '| **Radix Trie (新)** | **$O(L)$** | **0.14 ms** | **0.42 ms** | **142,800** | **5.1 MB** | **是** |',
    '',
    '### 核心匹配片段',
    '',
    '```ts',
    'export function matchRadixRoute(root: RadixNode, pathname: string): RouteMatch | null {',
    '  let node: RadixNode | undefined = root;',
    '  let offset = 1;',
    '  while (node && offset < pathname.length) {',
    '    const nextSlash = pathname.indexOf("/", offset);',
    '    const end = nextSlash === -1 ? pathname.length : nextSlash;',
    '    const seg = pathname.slice(offset, end);',
    '    node = node.staticChildren.get(seg) ?? node.paramChild;',
    '    offset = end + 1;',
    '  }',
    '  return node?.handler ? { handler: node.handler, params: {} } : null;',
    '}',
    '```',
  ].join('\n');

  const w2Events: ChatEvent[] = [
    {
      seq: 1,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(6),
      payload: {
        type: 'user_message',
        text: '把 api-gateway 的路由查找重构为 Radix Trie，给出复杂度对比表和压测数据。',
      },
    },
    {
      seq: 2,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(6),
      payload: {
        type: 'turn_start',
        turnId: 'turn-w2-1',
        engine: 'claude',
        mode: 'accept-edits',
        model: 'claude-sonnet-4-5',
      },
    },
    {
      seq: 3,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(6),
      payload: {
        type: 'thinking_delta',
        turnId: 'turn-w2-1',
        text: '先读取 src/router.ts 检查现有的线性匹配逻辑与参数提取契约，然后替换为静态段优先 + 参数节点回退的 Radix Trie 实现，并用 benchmark 验证 P50/P99 吞吐提升。',
      },
    },
    {
      seq: 4,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(5),
      payload: {
        type: 'tool_start',
        turnId: 'turn-w2-1',
        toolId: 'tool-w2-read',
        toolName: 'read_file',
        input: JSON.stringify({ Path: '/workspace/api-gateway/src/router.ts' }),
      },
    },
    {
      seq: 5,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(5),
      payload: {
        type: 'tool_result',
        turnId: 'turn-w2-1',
        toolId: 'tool-w2-read',
        toolName: 'read_file',
        output: 'Read 148 lines from /workspace/api-gateway/src/router.ts',
      },
    },
    {
      seq: 6,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(5),
      payload: {
        type: 'tool_start',
        turnId: 'turn-w2-1',
        toolId: 'tool-w2-edit',
        toolName: 'edit_file',
        input: JSON.stringify({
          Path: '/workspace/api-gateway/src/router.ts',
          Target: 'for (const route of this.routes) {\n  if (route.regex.test(pathname)) return route;\n}',
          Replacement: 'const hit = matchRadixRoute(this.radixRoot, pathname);\nif (hit) return hit;',
        }),
      },
    },
    {
      seq: 7,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(5),
      payload: {
        type: 'tool_result',
        turnId: 'turn-w2-1',
        toolId: 'tool-w2-edit',
        toolName: 'edit_file',
        output: 'Updated /workspace/api-gateway/src/router.ts (+24, -9)',
      },
    },
    {
      seq: 8,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(4),
      payload: {
        type: 'tool_start',
        turnId: 'turn-w2-1',
        toolId: 'tool-w2-bench',
        toolName: 'run_command',
        input: JSON.stringify({ CommandLine: 'pnpm bench --filter router --routes 2048' }),
      },
    },
    {
      seq: 9,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(4),
      payload: {
        type: 'tool_result',
        turnId: 'turn-w2-1',
        toolId: 'tool-w2-bench',
        toolName: 'run_command',
        output:
          'linear-scan :  18,400 req/s (p50 2.40ms, p99 14.60ms)\nbinary-pref :  54,200 req/s (p50 0.88ms, p99  3.90ms)\nradix-trie  : 142,800 req/s (p50 0.14ms, p99  0.42ms)',
      },
    },
    {
      seq: 10,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(4),
      payload: {
        type: 'text_delta',
        turnId: 'turn-w2-1',
        text: w2Markdown,
      },
    },
    {
      seq: 11,
      sessionId: 'w2:p1',
      timestamp: isoMinutesAgo(4),
      payload: {
        type: 'turn_end',
        turnId: 'turn-w2-1',
        status: 'completed',
        exitCode: 0,
        durationMs: 6420,
        usage: {
          inputTokens: 4820,
          cacheReadTokens: 18400,
          outputTokens: 1290,
          costUsd: 0.031,
          model: 'claude-sonnet-4-5',
          ttftMs: 410,
          decodeTps: 86.4,
          effectiveTps: 74.2,
        },
      },
    },
  ];

  const w3Info: HerdrAgentInfo = {
    paneId: 'w3:p1',
    workspaceId: 'w3',
    workspaceLabel: 'ml-trainer',
    tabId: 't3',
    terminalId: 'term-3',
    terminalTitle: 'codex · ml-trainer',
    agent: 'codex',
    agentName: 'cuda-tuner',
    agentStatus: 'idle',
    cwd: '/workspace/ml-trainer',
    focused: false,
    nativeSessionId: 'demo-codex-ml-03',
    sessionSource: 'herdr',
    stateChangeSeq: 6,
    lastPreview: 'Checkpoint eval 完成，等待下一轮微调参数',
    lastActivityAt: isoMinutesAgo(18),
  };

  const w3Events: ChatEvent[] = [
    {
      seq: 1,
      sessionId: 'w3:p1',
      timestamp: isoMinutesAgo(20),
      payload: {
        type: 'user_message',
        text: '检查最新 BF16 checkpoint 的显存占用和吞吐指标。',
      },
    },
    {
      seq: 2,
      sessionId: 'w3:p1',
      timestamp: isoMinutesAgo(20),
      payload: {
        type: 'turn_start',
        turnId: 'turn-w3-1',
        engine: 'codex',
        mode: 'default',
        model: 'gpt-5.4',
      },
    },
    {
      seq: 3,
      sessionId: 'w3:p1',
      timestamp: isoMinutesAgo(19),
      payload: {
        type: 'tool_start',
        turnId: 'turn-w3-1',
        toolId: 'tool-w3-gpu',
        toolName: 'run_command',
        input: JSON.stringify({ CommandLine: 'python3 src/train.py --eval-only --ckpt step-4200' }),
      },
    },
    {
      seq: 4,
      sessionId: 'w3:p1',
      timestamp: isoMinutesAgo(19),
      payload: {
        type: 'tool_result',
        turnId: 'turn-w3-1',
        toolId: 'tool-w3-gpu',
        toolName: 'run_command',
        output: 'step=4200 val_loss=1.412 ppl=4.10 tokens/s=18,920 peak_vram=19.4GiB',
      },
    },
    {
      seq: 5,
      sessionId: 'w3:p1',
      timestamp: isoMinutesAgo(18),
      payload: {
        type: 'text_delta',
        turnId: 'turn-w3-1',
        text: 'Step 4200 评估完成：验证集 `val_loss = 1.412`（`PPL = 4.10`），峰值显存 **19.4 GiB**，吞吐稳定在 **18.9k tok/s**。随时可以输入新指令启动下一阶段训练或调整学习率。',
      },
    },
    {
      seq: 6,
      sessionId: 'w3:p1',
      timestamp: isoMinutesAgo(18),
      payload: {
        type: 'turn_end',
        turnId: 'turn-w3-1',
        status: 'completed',
        exitCode: 0,
        durationMs: 3180,
        usage: {
          inputTokens: 2150,
          cacheReadTokens: 6400,
          outputTokens: 320,
          costUsd: 0.012,
          model: 'gpt-5.4',
          ttftMs: 320,
          decodeTps: 102.5,
          effectiveTps: 89.1,
        },
      },
    },
  ];

  const workspaces: HerdrWorkspaceInfo[] = [
    {
      workspaceId: 'w1',
      label: 'pocket-deck',
      number: 1,
      paneCount: 1,
      tabCount: 1,
      focused: true,
      agentStatus: 'blocked',
    },
    {
      workspaceId: 'w2',
      label: 'api-gateway',
      number: 2,
      paneCount: 1,
      tabCount: 1,
      focused: false,
      agentStatus: 'done',
    },
    {
      workspaceId: 'w3',
      label: 'ml-trainer',
      number: 3,
      paneCount: 1,
      tabCount: 1,
      focused: false,
      agentStatus: 'idle',
    },
  ];

  const panes: HerdrPaneInfo[] = [w1Info, w2Info, w3Info].map((a) => ({
    paneId: a.paneId,
    workspaceId: a.workspaceId,
    workspaceLabel: a.workspaceLabel,
    tabId: a.tabId,
    terminalId: a.terminalId,
    cwd: a.cwd,
    focused: a.focused,
    agent: a.agent,
    agentStatus: a.agentStatus,
    terminalTitle: a.terminalTitle,
    nativeSessionId: a.nativeSessionId,
  }));

  const herdr: HerdrStatus = {
    available: true,
    running: true,
    version: '0.4.2',
    sessions: [{ name: 'main', status: 'running', socket: '/tmp/herdr-demo.sock' }],
    workspaces,
    agents: [w1Info, w2Info, w3Info],
    panes,
    notifyEventSeq: 0,
  };

  const agentStates = new Map<string, DemoHerdrAgentState>([
    [
      'w1:p1',
      {
        info: w1Info,
        events: w1Events,
        screenText: renderChoiceScreenText(pendingChoice),
        activeModel: 'gemini-4-neon-xhigh',
        pendingChoice,
      },
    ],
    [
      'w2:p1',
      {
        info: w2Info,
        events: w2Events,
        screenText: 'api-gateway (claude-sonnet-4-5) · ready\n❯ ',
        activeModel: 'claude-sonnet-4-5',
        pendingChoice: null,
      },
    ],
    [
      'w3:p1',
      {
        info: w3Info,
        events: w3Events,
        screenText: 'ml-trainer (gpt-5.4) · idle\n❯ ',
        activeModel: 'gpt-5.4',
        pendingChoice: null,
      },
    ],
  ]);

  return { herdr, agentStates };
}

function createInitialWorkspaces(): Map<string, DemoWorkspaceFixture> {
  const now = Date.now();

  const pocketDeckReadme = [
    '# PocketDeck',
    '',
    '> Self-hosted, **Zero-GMS**, **Zero-ACP**, **Zero `node-gyp`** pocket remote for AI coding agents.',
    '',
    '## Highlights',
    '',
    '- **Native CLI Driving**: Drives `agy`, `claude`, `codex`, and `herdr` directly without wrapper protocols.',
    '- **Interactive Mobile Choice Prompts**: Detects approval/choice menus and renders one-tap cards.',
    '- **Desktop-Grade PC Keyboard**: 3-tab mobile keyboard (`QWERTY`, `Nav/Ctrl`, `Fn/Sys`) for xterm.js.',
    '- **Git Diff & Code Reader**: Syntax-highlighted diffs and workspace file preview with direct Ask-Agent handoff.',
    '',
    '## Quick Start',
    '',
    '```bash',
    'pnpm install && pnpm build',
    'node packages/daemon/dist/cli.js start',
    '```',
  ].join('\n');

  const pocketDeckServerTs = [
    "import http from 'node:http';",
    "import { createRouter } from './router';",
    '',
    'export interface DaemonOptions {',
    '  host: string;',
    '  port: number;',
    '  allowedRoot: string;',
    '}',
    '',
    'export function startDaemonServer(opts: DaemonOptions): http.Server {',
    '  const router = createRouter({ allowedRoot: opts.allowedRoot });',
    '  const server = http.createServer((req, res) => {',
    '    void router.handle(req, res);',
    '  });',
    '',
    '  // Keep alive above Cloudflare Tunnel 60s idle pool timeout',
    '  server.keepAliveTimeout = 95_000;',
    '  server.headersTimeout = 96_000;',
    '  server.listen(opts.port, opts.host);',
    '  return server;',
    '}',
  ].join('\n');

  const pocketDeckRouterTs = [
    "import type http from 'node:http';",
    '',
    'export interface RadixNode {',
    '  staticChildren: Map<string, RadixNode>;',
    '  paramChild?: RadixNode;',
    '  handler?: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;',
    '}',
    '',
    'export function createRouter(config: { allowedRoot: string }) {',
    '  const root: RadixNode = { staticChildren: new Map() };',
    '',
    '  return {',
    '    allowedRoot: config.allowedRoot,',
    '    async handle(req: http.IncomingMessage, res: http.ServerResponse) {',
    "      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;",
    "      if (pathname === '/api/health') {",
    "        res.writeHead(200, { 'Content-Type': 'application/json' });",
    "        res.end(JSON.stringify({ ok: true, version: '0.3.1' }));",
    '        return;',
    '      }',
    '      let node: RadixNode | undefined = root;',
    "      for (const seg of pathname.split('/').filter(Boolean)) {",
    '        node = node.staticChildren.get(seg) ?? node.paramChild;',
    '        if (!node) break;',
    '      }',
    '      if (node?.handler) {',
    '        await node.handler(req, res);',
    '        return;',
    '      }',
    "      res.writeHead(404, { 'Content-Type': 'application/json' });",
    "      res.end(JSON.stringify({ error: 'Not found' }));",
    '    },',
    '  };',
    '}',
  ].join('\n');

  const routerDiff = [
    'diff --git a/src/router.ts b/src/router.ts',
    'index 84a1b2c..f92e41d 100644',
    '--- a/src/router.ts',
    '+++ b/src/router.ts',
    '@@ -1,14 +1,27 @@',
    " import type http from 'node:http';",
    ' ',
    '-interface RouteEntry {',
    '-  pattern: RegExp;',
    '-  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;',
    '+export interface RadixNode {',
    '+  staticChildren: Map<string, RadixNode>;',
    '+  paramChild?: RadixNode;',
    '+  handler?: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;',
    ' }',
    ' ',
    ' export function createRouter(config: { allowedRoot: string }) {',
    '-  const routes: RouteEntry[] = [];',
    '+  const root: RadixNode = { staticChildren: new Map() };',
    ' ',
    '   return {',
    '     allowedRoot: config.allowedRoot,',
    '     async handle(req: http.IncomingMessage, res: http.ServerResponse) {',
    "       const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;",
    '-      for (const route of routes) {',
    '-        if (route.pattern.test(pathname)) {',
    '-          await route.handler(req, res);',
    '-          return;',
    '-        }',
    '+      let node: RadixNode | undefined = root;',
    "+      for (const seg of pathname.split('/').filter(Boolean)) {",
    '+        node = node.staticChildren.get(seg) ?? node.paramChild;',
    '+        if (!node) break;',
    '+      }',
    '+      if (node?.handler) {',
    '+        await node.handler(req, res);',
    '+        return;',
    '       }',
    "       res.writeHead(404, { 'Content-Type': 'application/json' });",
    "       res.end(JSON.stringify({ error: 'Not found' }));",
  ].join('\n');

  const serverDiff = [
    'diff --git a/src/server.ts b/src/server.ts',
    'index 12c4e9a..77d3f10 100644',
    '--- a/src/server.ts',
    '+++ b/src/server.ts',
    '@@ -11,5 +11,8 @@ export function startDaemonServer(opts: DaemonOptions): http.Server {',
    '   const server = http.createServer((req, res) => {',
    '     void router.handle(req, res);',
    '   });',
    '-  server.keepAliveTimeout = 5_000;',
    '+  // Keep alive above Cloudflare Tunnel 60s idle pool timeout',
    '+  server.keepAliveTimeout = 95_000;',
    '+  server.headersTimeout = 96_000;',
    '   server.listen(opts.port, opts.host);',
    '   return server;',
    ' }',
  ].join('\n');

  const readmeDiff = [
    'diff --git a/README.md b/README.md',
    'index 44a9e12..b91c0d3 100644',
    '--- a/README.md',
    '+++ b/README.md',
    '@@ -5,6 +5,9 @@',
    ' ## Highlights',
    ' ',
    ' - **Native CLI Driving**: Drives `agy`, `claude`, `codex`, and `herdr` directly without wrapper protocols.',
    '+- **Interactive Mobile Choice Prompts**: Detects approval/choice menus and renders one-tap cards.',
    '+- **Desktop-Grade PC Keyboard**: 3-tab mobile keyboard (`QWERTY`, `Nav/Ctrl`, `Fn/Sys`) for xterm.js.',
    '+- **Git Diff & Code Reader**: Syntax-highlighted diffs and workspace file preview with direct Ask-Agent handoff.',
  ].join('\n');

  const pocketDeckFixture: DemoWorkspaceFixture = {
    cwd: '/workspace/pocket-deck',
    branch: 'feat/radix-router',
    ahead: 2,
    behind: 0,
    gitFiles: [
      { path: 'src/router.ts', status: 'M', staged: false, additions: 19, deletions: 9 },
      { path: 'src/server.ts', status: 'M', staged: true, additions: 3, deletions: 1 },
      { path: 'README.md', status: 'M', staged: false, additions: 3, deletions: 0 },
    ],
    diffs: {
      'src/router.ts': routerDiff,
      'src/server.ts': serverDiff,
      'README.md': readmeDiff,
    },
    files: [
      { rel: 'README.md', mimeType: 'text/markdown', content: pocketDeckReadme, mtimeMs: now - 120_000 },
      {
        rel: 'package.json',
        mimeType: 'application/json',
        content: JSON.stringify(
          {
            name: 'pocket-deck',
            version: '0.3.1',
            private: true,
            scripts: { build: 'pnpm -r build', test: 'vitest run' },
          },
          null,
          2,
        ),
        mtimeMs: now - 300_000,
      },
      {
        rel: 'src/server.ts',
        mimeType: 'text/typescript',
        content: pocketDeckServerTs,
        mtimeMs: now - 180_000,
      },
      {
        rel: 'src/router.ts',
        mimeType: 'text/typescript',
        content: pocketDeckRouterTs,
        mtimeMs: now - 60_000,
      },
    ],
  };

  const apiGatewayFixture: DemoWorkspaceFixture = {
    cwd: '/workspace/api-gateway',
    branch: 'perf/radix-trie',
    ahead: 1,
    behind: 0,
    gitFiles: [{ path: 'src/router.ts', status: 'M', staged: false, additions: 19, deletions: 9 }],
    diffs: {
      'src/router.ts': routerDiff,
    },
    files: [
      {
        rel: 'README.md',
        mimeType: 'text/markdown',
        content: '# API Gateway (Demo)\n\nHigh-throughput Radix Trie HTTP router and rate-limiter.\n',
        mtimeMs: now - 600_000,
      },
      {
        rel: 'src/router.ts',
        mimeType: 'text/typescript',
        content: pocketDeckRouterTs,
        mtimeMs: now - 90_000,
      },
      {
        rel: 'src/server.ts',
        mimeType: 'text/typescript',
        content: pocketDeckServerTs,
        mtimeMs: now - 240_000,
      },
    ],
  };

  const mlTrainerPy = [
    'import math',
    'import time',
    '',
    'def evaluate_checkpoint(step: int = 4200) -> dict[str, float]:',
    '    loss = 1.412',
    '    return {',
    '        "step": float(step),',
    '        "val_loss": loss,',
    '        "ppl": round(math.exp(loss), 2),',
    '        "tokens_per_sec": 18920.0,',
    '    }',
    '',
    'if __name__ == "__main__":',
    '    t0 = time.perf_counter()',
    '    metrics = evaluate_checkpoint()',
    '    print(metrics, f"elapsed={time.perf_counter() - t0:.2f}s")',
  ].join('\n');

  const mlTrainerFixture: DemoWorkspaceFixture = {
    cwd: '/workspace/ml-trainer',
    branch: 'main',
    ahead: 0,
    behind: 0,
    gitFiles: [],
    diffs: {},
    files: [
      {
        rel: 'README.md',
        mimeType: 'text/markdown',
        content: '# ML Trainer (Demo)\n\nBF16 distributed fine-tuning & checkpoint evaluator.\n',
        mtimeMs: now - 900_000,
      },
      {
        rel: 'src/train.py',
        mimeType: 'text/x-python',
        content: mlTrainerPy,
        mtimeMs: now - 500_000,
      },
    ],
  };

  return new Map<string, DemoWorkspaceFixture>([
    [pocketDeckFixture.cwd, pocketDeckFixture],
    [apiGatewayFixture.cwd, apiGatewayFixture],
    [mlTrainerFixture.cwd, mlTrainerFixture],
  ]);
}

function createInitialManagedSessions(): Map<string, DemoManagedSessionState> {
  const sessionId = 'sess-demo-arch';
  const session: ChatSession = {
    id: sessionId,
    title: 'Zero-GMS 推送与重连策略评审',
    engine: 'claude',
    cwd: '/workspace/pocket-deck',
    mode: 'accept-edits',
    model: 'sonnet',
    nativeSessionId: 'demo-native-claude-91',
    status: 'idle',
    createdAt: isoMinutesAgo(45),
    updatedAt: isoMinutesAgo(12),
    lastSeq: 4,
    lastPreview: '已整理好 ntfy + 本地通知的断线退避方案',
  };

  const events: ChatEvent[] = [
    {
      seq: 1,
      sessionId,
      timestamp: isoMinutesAgo(15),
      payload: {
        type: 'user_message',
        text: '总结一下 PocketDeck 如何在零 Google 服务的 Android 设备上实现可靠推送？',
      },
    },
    {
      seq: 2,
      sessionId,
      timestamp: isoMinutesAgo(14),
      payload: {
        type: 'turn_start',
        turnId: 'turn-sess-1',
        engine: 'claude',
        mode: 'accept-edits',
        model: 'sonnet',
      },
    },
    {
      seq: 3,
      sessionId,
      timestamp: isoMinutesAgo(12),
      payload: {
        type: 'text_delta',
        turnId: 'turn-sess-1',
        text: 'PocketDeck 采用 **三层零 GMS 通知链路**：\n\n1. **前台/亮屏**：Capacitor `LocalNotifications` + 触觉反馈即时提醒。\n2. **后台/息屏**：Host Daemon 在 Agent 状态流转至 `blocked` / `done` 时直接推送至自托管 `ntfy` 或 Webhook。\n3. **深链直达**：点击通知携带 `?agent=w1:p1` 参数，直接打开对应的审批弹窗。',
      },
    },
    {
      seq: 4,
      sessionId,
      timestamp: isoMinutesAgo(12),
      payload: {
        type: 'turn_end',
        turnId: 'turn-sess-1',
        status: 'completed',
        exitCode: 0,
        durationMs: 2140,
        usage: {
          inputTokens: 1420,
          cacheReadTokens: 4800,
          outputTokens: 210,
          costUsd: 0.008,
          model: 'claude-sonnet-4-5',
          ttftMs: 360,
          decodeTps: 88.2,
          effectiveTps: 76.5,
        },
      },
    },
  ];

  return new Map([[sessionId, { session, events }]]);
}

function createInitialNativeSessions(): NativeSessionEntry[] {
  return [
    {
      engine: 'agy',
      nativeSessionId: 'agy-demo-conv-101',
      title: 'Refactor Mobile Terminal Keyboard Layout',
      cwd: '/workspace/pocket-deck',
      updatedAt: isoMinutesAgo(35),
      transcriptPath: '/workspace/.demo-transcripts/agy-101.jsonl',
      messageCount: 18,
    },
    {
      engine: 'claude',
      nativeSessionId: 'claude-demo-conv-202',
      title: 'Radix Trie Benchmark & P99 Tail Latency',
      cwd: '/workspace/api-gateway',
      updatedAt: isoMinutesAgo(90),
      transcriptPath: '/workspace/.demo-transcripts/claude-202.jsonl',
      messageCount: 24,
    },
    {
      engine: 'codex',
      nativeSessionId: 'codex-demo-conv-303',
      title: 'BF16 Gradient Accumulation Checkpoints',
      cwd: '/workspace/ml-trainer',
      updatedAt: isoMinutesAgo(210),
      transcriptPath: '/workspace/.demo-transcripts/codex-303.jsonl',
      messageCount: 11,
    },
  ];
}

function createInitialSnippets(): Snippet[] {
  return [
    {
      id: 'snip-git-status',
      name: 'Git Status & Recent Commits',
      command: 'git status -sb && git log -n 3 --oneline',
      category: 'Git',
      description: 'Inspect branch status and recent commits',
    },
    {
      id: 'snip-tests',
      name: 'Run Unit Tests',
      command: 'VITEST_MAX_THREADS=2 pnpm test',
      category: 'Test',
      description: 'Run bounded-thread Vitest suite',
    },
    {
      id: 'snip-gpu',
      name: 'GPU Telemetry',
      command: 'nvidia-smi --query-gpu=name,utilization.gpu,memory.used --format=csv',
      category: 'System',
      description: 'Check local GPU utilization and VRAM',
    },
    {
      id: 'snip-doctor',
      name: 'Daemon Doctor',
      command: 'node packages/daemon/dist/cli.js doctor',
      category: 'Ops',
      description: 'Verify daemon engines and PTY bridge',
    },
  ];
}

export function createInitialDemoState(): DemoState {
  const { herdr, agentStates } = createInitialAgentStates();
  return {
    alias: 'Dev Box (Demo)',
    hostname: 'tokyo-demo-box',
    version: '0.3.2',
    herdr,
    agentStates,
    nextPaneNum: 4,
    managedSessions: createInitialManagedSessions(),
    nativeSessions: createInitialNativeSessions(),
    snippets: createInitialSnippets(),
    notifyConfig: {
      ntfyUrl: 'https://ntfy.sh',
      ntfyTopic: 'pocketdeck-demo-alerts',
      ntfyToken: '',
      webhookUrl: '',
      serverChanKey: '',
      actionBaseUrl: DEMO_BASE_URL,
      notifyOnComplete: true,
      notifyOnBlocked: true,
      notifyOnError: true,
    },
    notifyEvents: [],
    notifyEventSeq: 0,
    usageFeedUrl: '',
    cliPermissions: {
      'agy:global': {
        allow: ['command(pnpm test)', 'command(git status)', 'mcp(agy-fast_fast/*)'],
        deny: ['command(rm -rf)', 'command(sudo)'],
        toolPermission: 'always-proceed',
      },
      'claude:global': {
        allow: ['Bash(pnpm test*)', 'Bash(git status)', 'Read', 'Edit'],
        deny: ['Bash(rm -rf*)'],
      },
      'claude:project': {
        allow: ['Bash(vitest run*)'],
        deny: [],
      },
      'codex:global': {
        allow: ['git status', 'git diff', 'pnpm test'],
        deny: ['rm -rf', 'sudo'],
      },
      'codex:project': {
        allow: ['pytest'],
        deny: [],
      },
    },
    workspaces: createInitialWorkspaces(),
  };
}

export function buildDemoServerInfo(state: DemoState): ServerInfo {
  const engines: AgentEngineInfo[] = [
    {
      id: 'agy',
      label: 'Antigravity CLI (agy)',
      available: true,
      path: '/usr/local/bin/agy',
      version: '0.9.4',
      supportsResume: true,
      supportsImages: true,
      modes: ['default', 'plan', 'accept-edits', 'auto'],
    },
    {
      id: 'claude',
      label: 'Claude Code',
      available: true,
      path: '/usr/local/bin/claude',
      version: '1.0.34',
      supportsResume: true,
      supportsImages: true,
      modes: ['default', 'plan', 'accept-edits', 'auto'],
    },
    {
      id: 'codex',
      label: 'OpenAI Codex CLI',
      available: true,
      path: '/usr/local/bin/codex',
      version: '0.19.0',
      supportsResume: true,
      supportsImages: true,
      modes: ['default', 'accept-edits', 'auto'],
    },
    {
      id: 'shell',
      label: 'Interactive Shell',
      available: true,
      path: '/bin/bash',
      version: '5.2.21',
      supportsResume: false,
      supportsImages: false,
      modes: ['default'],
    },
  ];

  const sshHosts: SshHostEntry[] = [
    { alias: 'a100-train-01', hostname: '198.51.100.42', user: 'mlops', port: 22 },
    { alias: 'h100-cluster', hostname: '198.51.100.43', user: 'mlops', port: 22 },
    { alias: 'staging-edge', hostname: '198.51.100.25', user: 'deploy', port: 22 },
  ];

  const tailscale: TailscaleStatus = {
    available: true,
    online: true,
    hostname: state.hostname,
    dnsName: 'tokyo-demo-box.tail-demo.ts.net',
    selfIp: '100.64.0.10',
    peers: [
      {
        id: 'ts-self',
        hostname: state.hostname,
        dnsName: 'tokyo-demo-box.tail-demo.ts.net',
        ip: '100.64.0.10',
        os: 'linux',
        online: true,
        isSelf: true,
      },
      {
        id: 'ts-gpu-01',
        hostname: 'gpu-node-a100',
        dnsName: 'gpu-node-a100.tail-demo.ts.net',
        ip: '100.64.0.21',
        os: 'linux',
        online: true,
      },
      {
        id: 'ts-phone-01',
        hostname: 'pixel-pocket',
        dnsName: 'pixel-pocket.tail-demo.ts.net',
        ip: '100.64.0.34',
        os: 'android',
        online: true,
      },
    ],
  };

  return {
    version: state.version,
    hostname: state.hostname,
    alias: state.alias || undefined,
    platform: 'linux',
    arch: 'x64',
    defaultCwd: '/workspace/pocket-deck',
    allowedRoot: '/workspace',
    workspaces: Array.from(state.workspaces.keys()),
    engines,
    sshHosts,
    herdr: { ...state.herdr, notifyEventSeq: state.notifyEventSeq },
    tailscale,
    system: {
      cpuCount: 16,
      loadAvg: [1.42, 1.18, 0.96],
      memTotalBytes: 64 * 1024 ** 3,
      memUsedBytes: Math.round(24.6 * 1024 ** 3),
      diskTotalBytes: 512 * 1024 ** 3,
      diskUsedBytes: 186 * 1024 ** 3,
      uptimeSec: 1_248_600,
      gpus: [
        {
          index: 0,
          name: 'NVIDIA RTX 4090 (Demo)',
          utilPercent: 34,
          memUsedMiB: 8420,
          memTotalMiB: 24564,
          tempC: 52,
        },
      ],
      tmuxSessions: [
        { name: 'pocket-deck', windows: 3, attached: true },
        { name: 'api-bench', windows: 2, attached: false },
      ],
    },
  };
}

export function buildDemoPairingInfo(state: DemoState): PairingInfo {
  const displayLabel = state.alias || state.hostname;
  const pairingUri = `pocketdeck://pair?url=${encodeURIComponent(DEMO_BASE_URL)}&token=${DEMO_TOKEN}&name=${encodeURIComponent(displayLabel)}`;
  const qrSvg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">',
    '<rect width="120" height="120" fill="#ffffff"/>',
    '<rect x="10" y="10" width="28" height="28" fill="#26242a"/>',
    '<rect x="15" y="15" width="18" height="18" fill="#ffffff"/>',
    '<rect x="19" y="19" width="10" height="10" fill="#26242a"/>',
    '<rect x="82" y="10" width="28" height="28" fill="#26242a"/>',
    '<rect x="87" y="15" width="18" height="18" fill="#ffffff"/>',
    '<rect x="91" y="19" width="10" height="10" fill="#26242a"/>',
    '<rect x="10" y="82" width="28" height="28" fill="#26242a"/>',
    '<rect x="15" y="87" width="18" height="18" fill="#ffffff"/>',
    '<rect x="19" y="91" width="10" height="10" fill="#26242a"/>',
    '<rect x="48" y="48" width="24" height="24" rx="4" fill="#4d669e"/>',
    '<rect x="54" y="18" width="12" height="12" fill="#26242a"/>',
    '<rect x="18" y="54" width="12" height="12" fill="#26242a"/>',
    '<rect x="88" y="54" width="16" height="12" fill="#26242a"/>',
    '<rect x="52" y="88" width="20" height="14" fill="#26242a"/>',
    '<rect x="84" y="84" width="18" height="18" fill="#26242a"/>',
    '</svg>',
  ].join('');

  return {
    hostname: state.hostname,
    alias: state.alias || undefined,
    token: DEMO_TOKEN,
    localUrl: 'http://198.51.100.10:8787',
    tailscaleIpUrl: 'http://100.64.0.10:8787',
    tailscaleDnsUrl: DEMO_BASE_URL,
    pairingUri,
    qrSvg,
  };
}

export function buildDemoRemoteGpu(alias: string): RemoteGpuResponse {
  const isH100 = /h100/i.test(alias);
  const gpuName = isH100 ? 'NVIDIA H100 80GB HBM3 (Demo)' : 'NVIDIA A100-SXM4-80GB (Demo)';
  return {
    alias,
    online: true,
    gpus: [
      {
        index: 0,
        name: gpuName,
        utilPercent: isH100 ? 78 : 64,
        memUsedMiB: isH100 ? 58400 : 46200,
        memTotalMiB: 81920,
        tempC: isH100 ? 63 : 58,
      },
      {
        index: 1,
        name: gpuName,
        utilPercent: isH100 ? 72 : 51,
        memUsedMiB: isH100 ? 54100 : 39800,
        memTotalMiB: 81920,
        tempC: isH100 ? 61 : 55,
      },
    ],
    processes: [
      { pid: 41208, name: 'python3 src/train.py --bf16', usedMemMiB: 44120 },
      { pid: 41890, name: 'vllm-eval-worker', usedMemMiB: 12480 },
    ],
    checkedAt: new Date().toISOString(),
  };
}

export function buildDemoGitStatus(state: DemoState, cwd: string): GitStatusResponse {
  const ws = state.workspaces.get(cwd) ?? state.workspaces.get('/workspace/pocket-deck')!;
  return {
    isGitRepo: true,
    cwd: ws.cwd,
    branch: ws.branch,
    ahead: ws.ahead,
    behind: ws.behind,
    files: ws.gitFiles.map((f) => ({ ...f })),
  };
}

export function buildDemoGitDiff(state: DemoState, cwd: string, filePath?: string): string {
  const ws = state.workspaces.get(cwd) ?? state.workspaces.get('/workspace/pocket-deck')!;
  if (filePath && ws.diffs[filePath]) {
    return ws.diffs[filePath]!;
  }
  return Object.values(ws.diffs).join('\n\n');
}

export function listDemoFiles(
  state: DemoState,
  cwd: string,
  rel: string,
): { cwd: string; rel: string; entries: FileEntry[] } {
  const cleanCwd = cwd.replace(/\/+$/, '') || '/workspace/pocket-deck';
  const cleanRel = rel.replace(/^\/+|\/+$/g, '');

  // Browsing allowedRoot (/workspace) for DirectoryPickerSheet
  if (cleanCwd === '/workspace' && !cleanRel) {
    const entries: FileEntry[] = Array.from(state.workspaces.keys()).map((wsPath) => {
      const name = wsPath.split('/').pop()!;
      return {
        name,
        path: name,
        isDir: true,
        sizeBytes: 4096,
        mtimeMs: Date.now() - 60_000,
      };
    });
    return { cwd: cleanCwd, rel: '', entries };
  }

  let effectiveCwd = cleanCwd;
  let effectiveRel = cleanRel;
  if (cleanCwd === '/workspace' && cleanRel) {
    const [first, ...rest] = cleanRel.split('/');
    const candidate = `/workspace/${first}`;
    if (state.workspaces.has(candidate)) {
      effectiveCwd = candidate;
      effectiveRel = rest.join('/');
    }
  }

  const ws = state.workspaces.get(effectiveCwd) ?? state.workspaces.get('/workspace/pocket-deck')!;
  const prefix = effectiveRel ? `${effectiveRel}/` : '';
  const dirSet = new Set<string>();
  const entries: FileEntry[] = [];

  for (const file of ws.files) {
    if (prefix && !file.rel.startsWith(prefix)) continue;
    const remainder = prefix ? file.rel.slice(prefix.length) : file.rel;
    const slashIdx = remainder.indexOf('/');
    if (slashIdx >= 0) {
      const dirName = remainder.slice(0, slashIdx);
      const dirPath = cleanRel ? `${cleanRel}/${dirName}` : dirName;
      if (!dirSet.has(dirPath)) {
        dirSet.add(dirPath);
        entries.push({
          name: dirName,
          path: dirPath,
          isDir: true,
          sizeBytes: 4096,
          mtimeMs: file.mtimeMs,
        });
      }
    } else {
      const filePath = cleanRel ? `${cleanRel}/${remainder}` : remainder;
      entries.push({
        name: remainder,
        path: filePath,
        isDir: false,
        sizeBytes: new TextEncoder().encode(file.content).length,
        mtimeMs: file.mtimeMs,
      });
    }
  }

  return { cwd: cleanCwd, rel: cleanRel, entries };
}

export function getDemoFileContent(
  state: DemoState,
  cwd: string,
  rel: string,
): {
  path: string;
  mimeType: string;
  isBinary: boolean;
  sizeBytes: number;
  content: string;
  rawUrl: string;
} | null {
  const cleanCwd = cwd.replace(/\/+$/, '') || '/workspace/pocket-deck';
  const cleanRel = rel.replace(/^\/+/, '');
  const ws = state.workspaces.get(cleanCwd) ?? state.workspaces.get('/workspace/pocket-deck')!;
  const file = ws.files.find((f) => f.rel === cleanRel);
  if (!file) return null;
  const sizeBytes = new TextEncoder().encode(file.content).length;
  return {
    path: file.rel,
    mimeType: file.mimeType,
    isBinary: false,
    sizeBytes,
    content: file.content,
    rawUrl: `/api/files/raw?cwd=${encodeURIComponent(ws.cwd)}&rel=${encodeURIComponent(file.rel)}`,
  };
}

export function buildDemoUsageDashboard(state: DemoState): UsageDashboardResponse {
  const nowIso = new Date().toISOString();
  const tokyoRows: UsageRow[] = [];
  const gpuRows: UsageRow[] = [];
  const dailyTps: DailyTpsPoint[] = [];

  for (let d = 13; d >= 0; d -= 1) {
    const date = daysAgoYmd(d);
    const wave = 0.78 + ((14 - d) % 5) * 0.14;

    tokyoRows.push(
      {
        date,
        harness: 'agy',
        model: 'gemini-4-neon-xhigh',
        inputTokens: Math.round(42_000 * wave),
        cacheReadTokens: Math.round(310_000 * wave),
        cacheWriteTokens: Math.round(28_000 * wave),
        outputTokens: Math.round(18_500 * wave),
        costUsd: Number((0.84 * wave).toFixed(3)),
        turns: Math.round(24 * wave),
        sessions: Math.max(2, Math.round(4 * wave)),
      },
      {
        date,
        harness: 'claude',
        model: 'claude-sonnet-4-5',
        inputTokens: Math.round(36_000 * wave),
        cacheReadTokens: Math.round(265_000 * wave),
        cacheWriteTokens: Math.round(22_000 * wave),
        outputTokens: Math.round(14_200 * wave),
        costUsd: Number((0.68 * wave).toFixed(3)),
        turns: Math.round(19 * wave),
        sessions: Math.max(1, Math.round(3 * wave)),
      },
    );

    gpuRows.push({
      date,
      harness: 'codex',
      model: 'gpt-5.4',
      inputTokens: Math.round(28_000 * wave),
      cacheReadTokens: Math.round(140_000 * wave),
      cacheWriteTokens: Math.round(12_000 * wave),
      outputTokens: Math.round(11_600 * wave),
      costUsd: Number((0.46 * wave).toFixed(3)),
      turns: Math.round(14 * wave),
      sessions: Math.max(1, Math.round(2 * wave)),
    });

    dailyTps.push({
      date,
      samples: Math.round(26 * wave),
      p50Tps: Number((84 + (d % 4) * 4.5).toFixed(1)),
      p90Tps: Number((118 + (d % 3) * 6.2).toFixed(1)),
      avgTtftMs: Math.round(380 + (d % 4) * 35),
      outputTokens: Math.round(44_000 * wave),
      topModel: d % 2 === 0 ? 'gemini-4-neon-xhigh' : 'claude-sonnet-4-5',
    });
  }

  const allRows = [...tokyoRows, ...gpuRows];
  const machineLabel = state.alias || state.hostname;
  const machines: UsageMachineFeed[] = [
    { id: 'tokyo-demo-box', label: machineLabel, updatedAt: nowIso, rows: tokyoRows },
    { id: 'gpu-node-a100', label: 'A100 Trainer', updatedAt: nowIso, rows: gpuRows },
  ];

  const models: ModelSpeedEntry[] = [
    {
      model: 'gemini-4-neon-xhigh',
      samples: 148,
      p10Tps: 68.4,
      p50Tps: 94.6,
      p90Tps: 128.2,
      avgDurationMs: 4210,
      decodeSamples: 148,
      avgTtftMs: 365,
      p50TtftMs: 340,
      decodeP50Tps: 104.2,
      inputTokens: 612_000,
      cacheReadTokens: 4_520_000,
      cacheWriteTokens: 410_000,
      outputTokens: 274_000,
      totalTokens: 5_816_000,
      cacheHitRate: 0.815,
      outputShare: 0.047,
      costUsd: 12.18,
      usdPer1MOut: 44.45,
      lastSeenAt: isoMinutesAgo(1),
      harnesses: [
        {
          harness: 'agy',
          samples: 148,
          p50Tps: 94.6,
          p90Tps: 128.2,
          avgDurationMs: 4210,
          avgTtftMs: 365,
          decodeP50Tps: 104.2,
          decodeSamples: 148,
          outputTokens: 274_000,
          totalTokens: 5_816_000,
          cacheHitRate: 0.815,
          costUsd: 12.18,
        },
      ],
    },
    {
      model: 'claude-sonnet-4-5',
      samples: 112,
      p10Tps: 61.2,
      p50Tps: 82.8,
      p90Tps: 109.5,
      avgDurationMs: 4680,
      decodeSamples: 112,
      avgTtftMs: 420,
      p50TtftMs: 395,
      decodeP50Tps: 91.4,
      inputTokens: 518_000,
      cacheReadTokens: 3_810_000,
      cacheWriteTokens: 320_000,
      outputTokens: 204_000,
      totalTokens: 4_852_000,
      cacheHitRate: 0.819,
      outputShare: 0.042,
      costUsd: 9.86,
      usdPer1MOut: 48.33,
      lastSeenAt: isoMinutesAgo(4),
      harnesses: [
        {
          harness: 'claude',
          samples: 112,
          p50Tps: 82.8,
          p90Tps: 109.5,
          avgDurationMs: 4680,
          avgTtftMs: 420,
          decodeP50Tps: 91.4,
          decodeSamples: 112,
          outputTokens: 204_000,
          totalTokens: 4_852_000,
          cacheHitRate: 0.819,
          costUsd: 9.86,
        },
      ],
    },
    {
      model: 'gpt-5.4',
      samples: 76,
      p10Tps: 72.1,
      p50Tps: 101.4,
      p90Tps: 134.8,
      avgDurationMs: 3190,
      decodeSamples: 76,
      avgTtftMs: 310,
      p50TtftMs: 295,
      decodeP50Tps: 112.0,
      inputTokens: 394_000,
      cacheReadTokens: 2_040_000,
      cacheWriteTokens: 174_000,
      outputTokens: 168_000,
      totalTokens: 2_776_000,
      cacheHitRate: 0.782,
      outputShare: 0.061,
      costUsd: 6.64,
      usdPer1MOut: 39.52,
      lastSeenAt: isoMinutesAgo(18),
      harnesses: [
        {
          harness: 'codex',
          samples: 76,
          p50Tps: 101.4,
          p90Tps: 134.8,
          avgDurationMs: 3190,
          avgTtftMs: 310,
          decodeP50Tps: 112.0,
          decodeSamples: 76,
          outputTokens: 168_000,
          totalTokens: 2_776_000,
          cacheHitRate: 0.782,
          costUsd: 6.64,
        },
      ],
    },
  ];

  const today = daysAgoYmd(0);
  const recentSamples: RecentSpeedSample[] = [
    {
      timestamp: isoMinutesAgo(2),
      date: today,
      harness: 'agy',
      model: 'gemini-4-neon-xhigh',
      outputTokens: 980,
      durationMs: 4120,
      effectiveTps: 98.4,
      ttftMs: 340,
      decodeTps: 108.6,
      source: 'local-log',
    },
    {
      timestamp: isoMinutesAgo(4),
      date: today,
      harness: 'claude',
      model: 'claude-sonnet-4-5',
      outputTokens: 1290,
      durationMs: 6420,
      effectiveTps: 81.2,
      ttftMs: 410,
      decodeTps: 89.6,
      source: 'local-log',
    },
    {
      timestamp: isoMinutesAgo(18),
      date: today,
      harness: 'codex',
      model: 'gpt-5.4',
      outputTokens: 640,
      durationMs: 3180,
      effectiveTps: 104.5,
      ttftMs: 305,
      decodeTps: 115.2,
      source: 'local-log',
    },
    {
      timestamp: isoMinutesAgo(34),
      date: today,
      harness: 'agy',
      model: 'gemini-4-neon-xhigh',
      outputTokens: 1520,
      durationMs: 5890,
      effectiveTps: 92.1,
      ttftMs: 375,
      decodeTps: 101.4,
      source: 'managed-stream',
    },
  ];

  const pricing: ModelPriceRate[] = [
    {
      model: 'gemini-4-neon-xhigh',
      inputPer1M: 2.5,
      cacheReadPer1M: 0.25,
      cacheWritePer1M: 3.12,
      outputPer1M: 12.0,
    },
    {
      model: 'claude-sonnet-4-5',
      inputPer1M: 3.0,
      cacheReadPer1M: 0.3,
      cacheWritePer1M: 3.75,
      outputPer1M: 15.0,
    },
    {
      model: 'gpt-5.4',
      inputPer1M: 2.5,
      cacheReadPer1M: 0.25,
      cacheWritePer1M: 3.0,
      outputPer1M: 10.0,
    },
  ];

  const liveAgents = state.herdr.agents;
  const runningSessions = Array.from(state.managedSessions.values()).filter(
    (s) => s.session.status === 'running',
  ).length;

  return {
    generatedAt: nowIso,
    feed: {
      source: 'merged',
      feedUrlConfigured: Boolean(state.usageFeedUrl),
      updatedAt: nowIso,
      timezone: 'Asia/Shanghai',
      rows: allRows,
      machines,
    },
    speed: {
      scannedAt: nowIso,
      scanDurationMs: 14,
      machineName: machineLabel,
      totalSamples: 336,
      managedStreamSamples: 42,
      recent1hSamples: 14,
      recent1hP50Tps: 94.6,
      overallP50Tps: 91.2,
      overallP90Tps: 126.4,
      overallAvgTtftMs: 372,
      filterRule: {
        minDurationMs: 300,
        minOutputTokens: 20,
        maxDurationMs: 600_000,
      },
      models,
      dailyTps,
      recentSamples,
    },
    live: {
      activeAgents: liveAgents.length,
      workingAgents: liveAgents.filter((a) => a.agentStatus === 'working').length,
      blockedAgents: liveAgents.filter((a) => a.agentStatus === 'blocked').length,
      runningSessions,
    },
    pricing,
  };
}
