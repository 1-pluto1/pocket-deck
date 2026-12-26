export type AgentEngine = 'agy' | 'claude' | 'codex' | 'opencode' | 'pi' | 'omp' | 'zcode' | 'shell';

export type HerdrAgentKind = Exclude<AgentEngine, 'shell'>;

export type AgentMode = 'default' | 'plan' | 'accept-edits' | 'auto';

export interface AgentEngineInfo {
  id: AgentEngine;
  label: string;
  available: boolean;
  path?: string;
  version?: string;
  supportsResume: boolean;
  supportsImages: boolean;
  modes: AgentMode[];
}

export interface TailscalePeer {
  id: string;
  hostname: string;
  dnsName: string;
  ip: string;
  os: string;
  online: boolean;
  isSelf?: boolean;
}

export interface TailscaleStatus {
  available: boolean;
  online: boolean;
  hostname?: string;
  dnsName?: string;
  selfIp?: string;
  peers: TailscalePeer[];
}

export interface GpuMetric {
  index: number;
  name: string;
  utilPercent: number;
  memUsedMiB: number;
  memTotalMiB: number;
  tempC?: number;
}

export interface RemoteGpuProcess {
  pid: number;
  name: string;
  usedMemMiB: number;
}

export interface RemoteGpuResponse {
  alias: string;
  online: boolean;
  gpus: GpuMetric[];
  processes: RemoteGpuProcess[];
  checkedAt: string;
  error?: string;
}

export interface SpawnHerdrAgentRequest {
  kind: HerdrAgentKind;
  cwd: string;
  label?: string;
  name?: string;
}

export interface SpawnHerdrAgentResponse {
  ok: boolean;
  paneId?: string;
  workspaceId?: string;
  agentName?: string;
  agent?: HerdrAgentInfo;
  error?: string;
}

export interface HerdrScreenResponse {
  ok: boolean;
  text: string;
  source: 'visible' | 'recent';
  status?: HerdrAgentStatus;
  error?: string;
}

export interface TmuxSessionInfo {
  name: string;
  windows: number;
  attached: boolean;
  createdAt?: string;
}

export type HerdrAgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

export interface HerdrWorkspaceInfo {
  workspaceId: string;
  label: string;
  number: number;
  paneCount: number;
  tabCount: number;
  focused: boolean;
  agentStatus: HerdrAgentStatus;
}

export interface HerdrAgentInfo {
  paneId: string;
  workspaceId: string;
  workspaceLabel?: string;
  tabId: string;
  terminalId?: string;
  terminalTitle?: string;
  agent: string;
  agentName?: string;
  agentStatus: HerdrAgentStatus;
  cwd: string;
  focused: boolean;
  nativeSessionId?: string;
  sessionSource?: string;
  stateChangeSeq?: number;
  lastPreview?: string;
  activeTool?: string;
  lastActivityAt?: string;
}

export interface HerdrPaneInfo {
  paneId: string;
  workspaceId: string;
  workspaceLabel?: string;
  tabId: string;
  terminalId?: string;
  cwd: string;
  focused: boolean;
  agent?: string;
  agentStatus: HerdrAgentStatus;
  terminalTitle?: string;
  nativeSessionId?: string;
}

export interface SpawnHerdrShellRequest {
  cwd?: string;
  label?: string;
}

export interface SpawnHerdrShellResponse {
  ok: boolean;
  paneId?: string;
  workspaceId?: string;
  terminalId?: string;
  label?: string;
  cwd?: string;
  error?: string;
}

export interface HerdrStatus {
  available: boolean;
  running: boolean;
  version?: string;
  sessions: { name: string; status: string; socket?: string }[];
  workspaces: HerdrWorkspaceInfo[];
  agents: HerdrAgentInfo[];
  panes: HerdrPaneInfo[];
  notifyEventSeq?: number;
}

export type NotifyEventLevel = 'info' | 'ok' | 'warn' | 'error';

export interface ExternalNotifyEvent {
  id: number;
  timestamp: string;
  title: string;
  body: string;
  level: NotifyEventLevel;
  source?: string;
  reason?: string;
  summary?: string;
  agentTarget?: string;
}

export interface NotifyEventSubmitRequest {
  title: string;
  body?: string;
  level?: NotifyEventLevel;
  source?: string;
  reason?: string;
  summary?: string;
  agentTarget?: string;
  dispatchExternal?: boolean;
}

export interface NotifyEventsResponse {
  latestId: number;
  events: ExternalNotifyEvent[];
}

export interface SshHostEntry {
  alias: string;
  hostname?: string;
  user?: string;
  port?: number;
  proxyJump?: string;
}

export interface NativeSessionEntry {
  engine: Exclude<AgentEngine, 'shell'>;
  nativeSessionId: string;
  title: string;
  cwd?: string;
  updatedAt: string;
  transcriptPath: string;
  messageCount?: number;
}

export interface HotSwitchResponse {
  tmuxSession: string;
  command: string;
  cwd: string;
  nativeSessionId?: string;
}

export interface PairingInfo {
  hostname: string;
  alias?: string;
  token: string;
  localUrl: string;
  tailscaleIpUrl?: string;
  tailscaleDnsUrl?: string;
  pairingUri: string;
  qrSvg: string;
}

export interface SystemMetrics {
  cpuCount: number;
  loadAvg: [number, number, number];
  memTotalBytes: number;
  memUsedBytes: number;
  diskTotalBytes?: number;
  diskUsedBytes?: number;
  uptimeSec: number;
  gpus: GpuMetric[];
  tmuxSessions: TmuxSessionInfo[];
}

export interface ServerInfo {
  version: string;
  hostname: string;
  alias?: string;
  platform: string;
  arch: string;
  defaultCwd: string;
  allowedRoot: string;
  workspaces: string[];
  engines: AgentEngineInfo[];
  sshHosts: SshHostEntry[];
  herdr: HerdrStatus;
  tailscale: TailscaleStatus;
  system: SystemMetrics;
}

export type SessionStatus = 'idle' | 'running' | 'error';

export interface ChatSession {
  id: string;
  title: string;
  engine: AgentEngine;
  cwd: string;
  mode: AgentMode;
  model?: string;
  nativeSessionId?: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  lastPreview?: string;
}

export interface AttachmentRef {
  name: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
}

export interface UsageInfo {
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  model?: string;
  ttftMs?: number;
  decodeMs?: number;
  decodeTps?: number;
  effectiveTps?: number;
}

export interface UsageConfig {
  feedUrl: string;
}

export interface UsageRow {
  date: string;
  harness: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
  turns: number;
  sessions: number;
}

export interface UsageMachineFeed {
  id: string;
  label?: string;
  updatedAt: string;
  rows: UsageRow[];
}

export interface UsageFeedSnapshot {
  source: 'remote' | 'local' | 'merged' | 'none';
  feedUrlConfigured: boolean;
  feedError?: string;
  updatedAt: string;
  timezone: string;
  rows: UsageRow[];
  machines: UsageMachineFeed[];
}

export interface ModelSpeedHarnessStat {
  harness: string;
  samples: number;
  p50Tps: number;
  p90Tps: number;
  avgDurationMs: number;
  avgTtftMs?: number;
  decodeP50Tps?: number;
  decodeSamples?: number;
  outputTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  costUsd: number;
}

export interface ModelSpeedEntry {
  model: string;
  samples: number;
  p10Tps: number;
  p50Tps: number;
  p90Tps: number;
  avgDurationMs: number;
  decodeSamples?: number;
  avgTtftMs?: number;
  p50TtftMs?: number;
  decodeP50Tps?: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  outputShare: number;
  costUsd: number;
  usdPer1MOut?: number;
  lastSeenAt: string;
  harnesses: ModelSpeedHarnessStat[];
}

export interface DailyTpsPoint {
  date: string;
  samples: number;
  p50Tps: number;
  p90Tps: number;
  avgTtftMs?: number;
  outputTokens: number;
  topModel?: string;
}

export interface RecentSpeedSample {
  timestamp: string;
  date: string;
  harness: string;
  model: string;
  outputTokens: number;
  durationMs: number;
  effectiveTps: number;
  ttftMs?: number;
  decodeTps?: number;
  source: 'local-log' | 'managed-stream';
}

export interface LocalSpeedSummary {
  scannedAt: string;
  scanDurationMs: number;
  machineName: string;
  totalSamples: number;
  managedStreamSamples: number;
  recent1hSamples: number;
  recent1hP50Tps?: number;
  overallP50Tps?: number;
  overallP90Tps?: number;
  overallAvgTtftMs?: number;
  filterRule: {
    minDurationMs: number;
    minOutputTokens: number;
    maxDurationMs: number;
  };
  models: ModelSpeedEntry[];
  dailyTps: DailyTpsPoint[];
  recentSamples: RecentSpeedSample[];
}

export interface ModelPriceRate {
  model: string;
  inputPer1M: number;
  cacheReadPer1M: number;
  cacheWritePer1M: number;
  outputPer1M: number;
  estimated?: boolean;
}

export interface UsageDashboardResponse {
  generatedAt: string;
  feed: UsageFeedSnapshot;
  speed: LocalSpeedSummary;
  live: {
    activeAgents: number;
    workingAgents: number;
    blockedAgents: number;
    runningSessions: number;
  };
  pricing?: ModelPriceRate[];
}

export type ChatEventPayload =
  | {
      type: 'user_message';
      text: string;
      attachments?: AttachmentRef[];
    }
  | {
      type: 'turn_start';
      turnId: string;
      engine: AgentEngine;
      mode: AgentMode;
      model?: string;
    }
  | {
      type: 'thinking_delta';
      turnId: string;
      text: string;
    }
  | {
      type: 'text_delta';
      turnId: string;
      text: string;
    }
  | {
      type: 'tool_start';
      turnId: string;
      toolId: string;
      toolName: string;
      input: string;
    }
  | {
      type: 'tool_result';
      turnId: string;
      toolId: string;
      toolName?: string;
      output: string;
      isError?: boolean;
    }
  | {
      type: 'system_note';
      turnId?: string;
      level: 'info' | 'warn' | 'error';
      text: string;
      nativeSessionId?: string;
    }
  | {
      type: 'turn_end';
      turnId: string;
      status: 'completed' | 'aborted' | 'error';
      exitCode: number | null;
      durationMs: number;
      error?: string;
      usage?: UsageInfo;
      nativeSessionId?: string;
    };

export interface ChatEvent {
  seq: number;
  sessionId: string;
  timestamp: string;
  payload: ChatEventPayload;
}

export interface CreateSessionRequest {
  title?: string;
  engine: AgentEngine;
  cwd?: string;
  mode?: AgentMode;
  model?: string;
  nativeSessionId?: string;
}

export interface UpdateSessionRequest {
  title?: string;
  mode?: AgentMode;
  model?: string;
  cwd?: string;
}

export interface SendPromptRequest {
  text: string;
  attachments?: AttachmentRef[];
  mode?: AgentMode;
  model?: string;
}

export interface Snippet {
  id: string;
  name: string;
  command: string;
  cwd?: string;
  category?: string;
  description?: string;
}

export interface SnippetRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface GitFileStatus {
  path: string;
  status: string;
  staged: boolean;
  additions?: number;
  deletions?: number;
}

export interface GitStatusResponse {
  isGitRepo: boolean;
  cwd: string;
  branch?: string;
  ahead?: number;
  behind?: number;
  files: GitFileStatus[];
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

export interface NotifyConfig {
  ntfyUrl: string;
  ntfyTopic: string;
  ntfyToken?: string;
  webhookUrl?: string;
  serverChanKey?: string;
  actionBaseUrl?: string;
  notifyOnComplete: boolean;
  notifyOnBlocked: boolean;
  notifyOnError: boolean;
}

export type TerminalClientMsg =
  | {
      type: 'attach';
      backend?: 'tmux' | 'herdr-agent' | 'herdr-shell' | 'herdr-session' | 'ssh' | 'shell';
      tmuxSession?: string;
      herdrTarget?: string;
      sshHost?: string;
      cwd?: string;
      cols: number;
      rows: number;
      command?: string;
    }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'ping' };

export type TerminalServerMsg =
  | { type: 'ready'; ptyId: string; backend: string; target?: string; tmuxSession?: string; cwd: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; code: number | null }
  | { type: 'error'; message: string }
  | { type: 'pong' };

export type ChatWsServerMsg =
  | { type: 'snapshot'; session: ChatSession; events: ChatEvent[] }
  | { type: 'event'; event: ChatEvent; session: ChatSession }
  | { type: 'session_update'; session: ChatSession }
  | { type: 'error'; message: string }
  | { type: 'pong' };

export type HerdrTranscriptWsServerMsg =
  | { type: 'ready'; watching: boolean }
  | { type: 'dirty'; paneId: string; engine: string; nativeSessionId: string }
  | { type: 'pong' }
  | { type: 'error'; message: string };

export interface ServerProfile {
  id: string;
  name: string;
  baseUrl: string;
  token: string;
  tailscaleIp?: string;
  lastConnectedAt?: string;
}

export type CliPermissionEngine = 'agy' | 'claude' | 'codex';
export type CliPermissionScope = 'global' | 'project';
export type CliPermissionKind = 'allow' | 'deny';

export interface CliPermissionsResponse {
  engine: CliPermissionEngine;
  scope: CliPermissionScope;
  supported: boolean;
  filePath: string;
  exists: boolean;
  allow: string[];
  deny: string[];
  toolPermission?: string;
}

export interface CliPermissionMutationRequest {
  engine: CliPermissionEngine;
  scope?: CliPermissionScope;
  cwd?: string;
  kind: CliPermissionKind;
  rule: string;
}

export type QuickChatEngine = 'agy' | 'claude' | 'codex';

export interface QuickChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface QuickChatRequest {
  engine: QuickChatEngine;
  model?: string;
  messages: QuickChatMessage[];
}

export type QuickChatStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string };
