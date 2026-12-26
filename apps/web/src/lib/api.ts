import { Capacitor } from '@capacitor/core';
import type {
  AgentEngine,
  AttachmentRef,
  ChatEvent,
  ChatSession,
  CliPermissionEngine,
  CliPermissionMutationRequest,
  CliPermissionScope,
  CliPermissionsResponse,
  CreateSessionRequest,
  FileEntry,
  GitStatusResponse,
  HerdrScreenResponse,
  HerdrStatus,
  HotSwitchResponse,
  NativeSessionEntry,
  NotifyConfig,
  NotifyEventsResponse,
  PairingInfo,
  QuickChatRequest,
  QuickChatStreamEvent,
  RemoteGpuResponse,
  SendPromptRequest,
  ServerInfo,
  Snippet,
  SnippetRunResult,
  SpawnHerdrAgentRequest,
  SpawnHerdrAgentResponse,
  SpawnHerdrShellRequest,
  SpawnHerdrShellResponse,
  UpdateSessionRequest,
  UsageConfig,
  UsageDashboardResponse,
} from '@pocket-deck/shared';
import { isDemoMode } from './demo-env';
import { normalizeBaseUrl } from './storage';

export interface ParsedPairing {
  baseUrl: string;
  token: string;
  name?: string;
  tailscaleIp?: string;
}

export interface HealthResponse {
  ok: boolean;
  version?: string;
  hostname?: string;
  alias?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly path: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function extractTailscaleIp(urlStr: string): string | undefined {
  const u = new URL(urlStr);
  if (/^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(u.hostname)) {
    return u.hostname;
  }
  return undefined;
}

function parseSafeHttpBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || /^https?:\/+$/i.test(trimmed)) return null;
  // Reject non-http(s) URI schemes (e.g. javascript:, ftp:, data:, file:) while allowing host:port
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:\/|$))/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  const normalized = normalizeBaseUrl(trimmed);
  try {
    new URL(normalized);
    return normalized;
  } catch {
    return null;
  }
}

export function parsePairingUri(rawInput: string): ParsedPairing | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Support JSON payload paste
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const rawUrl =
        typeof obj.url === 'string' ? obj.url : typeof obj.baseUrl === 'string' ? obj.baseUrl : '';
      const token = typeof obj.token === 'string' ? obj.token.trim() : '';
      const name = typeof obj.name === 'string' ? obj.name.trim() : undefined;
      if (rawUrl && token) {
        const baseUrl = parseSafeHttpBaseUrl(rawUrl);
        if (!baseUrl) return null;
        return { baseUrl, token, name, tailscaleIp: extractTailscaleIp(baseUrl) };
      }
    } catch {
      return null;
    }
  }

  // Support pocketdeck://pair?url=...&token=...&name=...
  if (/^pocketdeck:\/\//i.test(trimmed)) {
    // Normalize custom scheme for URL parser (fixed https host avoids authority parse throws)
    const normalized = trimmed.replace(/^pocketdeck:\/\//i, 'https://pocketdeck.local/');
    const parsed = new URL(normalized);
    const rawUrl = parsed.searchParams.get('url') ?? parsed.searchParams.get('baseUrl') ?? '';
    const token = (parsed.searchParams.get('token') ?? '').trim();
    const name = parsed.searchParams.get('name')?.trim() || undefined;
    if (!rawUrl || !token) return null;
    const baseUrl = parseSafeHttpBaseUrl(rawUrl);
    if (!baseUrl) return null;
    return { baseUrl, token, name, tailscaleIp: extractTailscaleIp(baseUrl) };
  }

  // Support direct http(s) URL with ?token=...
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const token = (parsed.searchParams.get('token') ?? '').trim();
      if (!token) return null;
      const name = parsed.searchParams.get('name')?.trim() || parsed.hostname;
      const baseUrl = `${parsed.protocol}//${parsed.host}`;
      return { baseUrl, token, name, tailscaleIp: extractTailscaleIp(baseUrl) };
    } catch {
      return null;
    }
  }

  return null;
}

export function detectSameOriginBaseUrl(): string | null {
  if (typeof window === 'undefined') return null;
  if (Capacitor.isNativePlatform()) return null;
  const { protocol, origin } = window.location;
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  if (!origin || origin === 'null') return null;
  return normalizeBaseUrl(origin);
}

export async function probeHealth(
  baseUrl: string,
  timeoutMs = 3000,
): Promise<(HealthResponse & { latencyMs: number }) | null> {
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (!cleanBase) return null;
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let out: (HealthResponse & { latencyMs: number }) | null = null;
  try {
    const res = await fetch(`${cleanBase}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = (await res.json()) as HealthResponse;
      if (data?.ok) {
        out = {
          ...data,
          latencyMs: Math.max(1, Math.round(performance.now() - started)),
        };
      }
    }
  } catch {
    out = null;
  } finally {
    clearTimeout(timer);
  }
  return out;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export class PocketDeckApi {
  readonly baseUrl: string;
  readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.token = token.trim();
  }

  private async request<T>(
    path: string,
    init: RequestInit & { timeoutMs?: number; skipAuth?: boolean; retries?: number } = {},
  ): Promise<T> {
    const { timeoutMs = 15000, skipAuth = false, retries, headers: rawHeaders, ...rest } = init;
    const method = (rest.method ?? 'GET').toUpperCase();
    const maxRetries = retries ?? (method === 'GET' && !rest.body ? 1 : 0);

    const headers = new Headers(rawHeaders);
    if (!skipAuth && this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    if (rest.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    let lastError: ApiError | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 350 * attempt));
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let shouldRetry = false;
      let throwErr: ApiError | null = null;
      let value: T | undefined;
      let hasValue = false;
      try {
        const res = await fetch(`${this.baseUrl}${path}`, {
          ...rest,
          headers,
          signal: controller.signal,
        });

        const text = await res.text();
        let json: unknown;
        if (text) {
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
        }

        if (!res.ok) {
          const msg =
            (json &&
            typeof json === 'object' &&
            'error' in json &&
            typeof (json as { error: unknown }).error === 'string'
              ? (json as { error: string }).error
              : undefined) ||
            (res.status === 401 ? '认证失败：Bearer Token 无效' : `请求失败 (${res.status})`);
          const apiErr = new ApiError(msg, res.status, path);
          const isTransientGateway = res.status === 502 || res.status === 503 || res.status === 504;
          if (isTransientGateway && attempt < maxRetries) {
            lastError = apiErr;
            shouldRetry = true;
          } else {
            throwErr = apiErr;
          }
        } else {
          value = (json as T) ?? ({} as T);
          hasValue = true;
        }
      } catch (err) {
        const wrapped =
          err instanceof Error && err.name === 'AbortError'
            ? new ApiError('请求超时，请检查网络连接', 408, path)
            : new ApiError(err instanceof Error ? `网络不可达: ${err.message}` : '网络请求失败', 0, path);
        if (attempt < maxRetries) {
          lastError = wrapped;
          shouldRetry = true;
        } else {
          throwErr = wrapped;
        }
      } finally {
        clearTimeout(timer);
      }
      if (throwErr) throw throwErr;
      if (hasValue) return value as T;
      if (shouldRetry) continue;
    }

    throw lastError!;
  }

  buildWsUrl(path: string, params: Record<string, string | number | undefined> = {}): string {
    const wsBase = this.baseUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    const url = new URL(`${wsBase}${path}`);
    if (this.token) {
      url.searchParams.set('token', this.token);
    }
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  getRawFileUrl(cwd: string, rel: string, rawUrlFromApi?: string): string {
    if (rawUrlFromApi) {
      const full = rawUrlFromApi.startsWith('http') ? rawUrlFromApi : `${this.baseUrl}${rawUrlFromApi}`;
      const u = new URL(full);
      if (this.token && !u.searchParams.has('token')) {
        u.searchParams.set('token', this.token);
      }
      return u.toString();
    }
    const u = new URL(`${this.baseUrl}/api/files/raw`);
    u.searchParams.set('cwd', cwd);
    u.searchParams.set('rel', rel);
    if (this.token) {
      u.searchParams.set('token', this.token);
    }
    return u.toString();
  }

  async health(): Promise<HealthResponse & { latencyMs: number }> {
    const started = performance.now();
    const res = await this.request<HealthResponse>('/api/health', { skipAuth: true, timeoutMs: 4000 });
    return {
      ...res,
      latencyMs: Math.max(1, Math.round(performance.now() - started)),
    };
  }

  getInfo(fresh = false): Promise<ServerInfo> {
    return this.request<ServerInfo>(fresh ? '/api/info?fresh=1' : '/api/info');
  }

  getPairing(): Promise<PairingInfo> {
    return this.request<PairingInfo>('/api/pairing');
  }

  async listSessions(): Promise<ChatSession[]> {
    const res = await this.request<{ sessions: ChatSession[] }>('/api/sessions');
    return res.sessions ?? [];
  }

  async createSession(req: CreateSessionRequest): Promise<ChatSession> {
    const res = await this.request<{ session: ChatSession }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(req),
    });
    return res.session;
  }

  async updateSession(id: string, req: UpdateSessionRequest): Promise<ChatSession> {
    const res = await this.request<{ session: ChatSession }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(req),
    });
    return res.session;
  }

  deleteSession(id: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  getSessionEvents(id: string, afterSeq = 0): Promise<{ session: ChatSession; events: ChatEvent[] }> {
    return this.request<{ session: ChatSession; events: ChatEvent[] }>(
      `/api/sessions/${encodeURIComponent(id)}/events?afterSeq=${afterSeq}`,
    );
  }

  sendPrompt(id: string, req: SendPromptRequest): Promise<{ turnId: string; session: ChatSession }> {
    return this.request<{ turnId: string; session: ChatSession }>(
      `/api/sessions/${encodeURIComponent(id)}/prompt`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
    );
  }

  abortSession(id: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/abort`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  handoffTmux(id: string): Promise<HotSwitchResponse> {
    return this.request<HotSwitchResponse>(`/api/sessions/${encodeURIComponent(id)}/handoff-tmux`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async listNativeSessions(limit = 40): Promise<NativeSessionEntry[]> {
    const res = await this.request<{ sessions: NativeSessionEntry[] }>(`/api/native-sessions?limit=${limit}`);
    return res.sessions ?? [];
  }

  importNativeSession(req: {
    engine: Exclude<AgentEngine, 'shell'>;
    nativeSessionId: string;
    cwd?: string;
    title?: string;
  }): Promise<{ session: ChatSession; importedEvents: number }> {
    return this.request<{ session: ChatSession; importedEvents: number }>('/api/native-sessions/import', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  getHerdrStatus(fresh = false): Promise<HerdrStatus> {
    return this.request<HerdrStatus>(fresh ? '/api/herdr/status?fresh=1' : '/api/herdr/status');
  }

  getHerdrTranscript(
    target: string,
    opts: {
      engine?: string;
      nativeSessionId?: string;
      afterSeq?: number;
      beforeSeq?: number;
      limit?: number;
    } = {},
  ): Promise<{
    events: ChatEvent[];
    fallbackText?: string;
    totalCount?: number;
    truncated?: boolean;
    earliestSeq?: number;
  }> {
    const qs = new URLSearchParams();
    if (opts.engine) qs.set('engine', opts.engine);
    if (opts.nativeSessionId) qs.set('nativeSessionId', opts.nativeSessionId);
    qs.set('afterSeq', String(opts.afterSeq ?? 0));
    if (opts.beforeSeq && opts.beforeSeq > 0) qs.set('beforeSeq', String(opts.beforeSeq));
    if (opts.limit && opts.limit > 0) qs.set('limit', String(opts.limit));
    return this.request<{
      events: ChatEvent[];
      fallbackText?: string;
      totalCount?: number;
      truncated?: boolean;
      earliestSeq?: number;
    }>(`/api/herdr/agents/${encodeURIComponent(target)}/transcript?${qs.toString()}`);
  }

  sendHerdrPrompt(
    target: string,
    req: { text: string; attachments?: AttachmentRef[] },
  ): Promise<{ ok: boolean; output?: string; error?: string }> {
    return this.request<{ ok: boolean; output?: string; error?: string }>(
      `/api/herdr/agents/${encodeURIComponent(target)}/prompt`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
    );
  }

  sendHerdrKeys(target: string, keys: string[]): Promise<{ ok: boolean; output?: string; error?: string }> {
    return this.request<{ ok: boolean; output?: string; error?: string }>(
      `/api/herdr/agents/${encodeURIComponent(target)}/keys`,
      {
        method: 'POST',
        body: JSON.stringify({ keys }),
      },
    );
  }

  getHerdrScreen(
    target: string,
    lines = 28,
    source: 'visible' | 'recent' = 'visible',
  ): Promise<HerdrScreenResponse> {
    const qs = new URLSearchParams({ lines: String(lines), source });
    return this.request<HerdrScreenResponse>(
      `/api/herdr/agents/${encodeURIComponent(target)}/screen?${qs.toString()}`,
      { timeoutMs: 8000 },
    );
  }

  spawnHerdrAgent(req: SpawnHerdrAgentRequest): Promise<SpawnHerdrAgentResponse> {
    return this.request<SpawnHerdrAgentResponse>('/api/herdr/agents/spawn', {
      method: 'POST',
      timeoutMs: 45000,
      body: JSON.stringify(req),
    });
  }

  spawnHerdrShell(req: SpawnHerdrShellRequest): Promise<SpawnHerdrShellResponse> {
    return this.request<SpawnHerdrShellResponse>('/api/herdr/shells/spawn', {
      method: 'POST',
      timeoutMs: 12000,
      body: JSON.stringify(req),
    });
  }

  closeHerdrPane(paneId: string): Promise<{ ok: boolean; error?: string }> {
    return this.request<{ ok: boolean; error?: string }>(
      `/api/herdr/panes/${encodeURIComponent(paneId)}/close`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    );
  }

  getRemoteSshGpu(alias: string, fresh = false): Promise<RemoteGpuResponse> {
    const suffix = fresh ? '?fresh=1' : '';
    return this.request<RemoteGpuResponse>(`/api/ssh/${encodeURIComponent(alias)}/gpu${suffix}`, {
      timeoutMs: 12000,
    });
  }

  getGitStatus(cwd: string): Promise<GitStatusResponse> {
    const qs = new URLSearchParams({ cwd });
    return this.request<GitStatusResponse>(`/api/git/status?${qs.toString()}`);
  }

  getGitDiff(cwd: string, filePath?: string): Promise<{ cwd: string; path?: string; diff: string }> {
    const qs = new URLSearchParams({ cwd });
    if (filePath) qs.set('path', filePath);
    return this.request<{ cwd: string; path?: string; diff: string }>(`/api/git/diff?${qs.toString()}`);
  }

  listFiles(cwd: string, rel = ''): Promise<{ cwd: string; rel: string; entries: FileEntry[] }> {
    const qs = new URLSearchParams({ cwd, rel });
    return this.request<{ cwd: string; rel: string; entries: FileEntry[] }>(`/api/files?${qs.toString()}`);
  }

  getFileContent(
    cwd: string,
    rel: string,
  ): Promise<{
    path: string;
    mimeType: string;
    isBinary: boolean;
    sizeBytes: number;
    content?: string;
    rawUrl: string;
  }> {
    const qs = new URLSearchParams({ cwd, rel });
    return this.request(`/api/files/content?${qs.toString()}`);
  }

  async uploadFile(cwd: string, file: File): Promise<AttachmentRef> {
    const buf = await file.arrayBuffer();
    const base64 = arrayBufferToBase64(buf);
    const qs = new URLSearchParams({ cwd, filename: file.name || 'upload.bin' });
    const res = await this.request<{ attachment: AttachmentRef }>(`/api/upload?${qs.toString()}`, {
      method: 'POST',
      timeoutMs: 30000,
      body: JSON.stringify({
        filename: file.name || 'upload.bin',
        mimeType: file.type || 'application/octet-stream',
        base64,
      }),
    });
    return res.attachment;
  }

  async listSnippets(): Promise<Snippet[]> {
    const res = await this.request<{ snippets?: Snippet[] } | Snippet[]>('/api/snippets');
    if (Array.isArray(res)) return res;
    return res.snippets ?? [];
  }

  async createSnippet(snippet: Omit<Snippet, 'id'> & { id?: string }): Promise<Snippet> {
    const res = await this.request<{ snippet?: Snippet } & Partial<Snippet>>('/api/snippets', {
      method: 'POST',
      body: JSON.stringify(snippet),
    });
    return res.snippet ?? (res as Snippet);
  }

  deleteSnippet(id: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/snippets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  runSnippet(id: string, cwd?: string): Promise<SnippetRunResult> {
    return this.request<SnippetRunResult>(`/api/snippets/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      timeoutMs: 30000,
      body: JSON.stringify(cwd ? { cwd } : {}),
    });
  }

  async getNotifyConfig(): Promise<NotifyConfig> {
    const res = await this.request<{ notify?: NotifyConfig; config?: NotifyConfig } & Partial<NotifyConfig>>(
      '/api/notify',
    );
    return (res.notify ?? res.config ?? res) as NotifyConfig;
  }

  async updateNotifyConfig(config: NotifyConfig): Promise<NotifyConfig> {
    const res = await this.request<{ notify?: NotifyConfig; config?: NotifyConfig } & Partial<NotifyConfig>>(
      '/api/notify',
      {
        method: 'PUT',
        body: JSON.stringify(config),
      },
    );
    return (res.notify ?? res.config ?? res) as NotifyConfig;
  }

  testNotify(): Promise<{ ok?: boolean; results?: { channel: string; ok: boolean; detail: string }[] }> {
    return this.request('/api/notify/test', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  getNotifyEvents(afterId = 0): Promise<NotifyEventsResponse> {
    const qs = afterId > 0 ? `?afterId=${Math.floor(afterId)}` : '';
    return this.request<NotifyEventsResponse>(`/api/notify/events${qs}`);
  }

  changePassword(newPassword: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    });
  }

  updateNodeAlias(alias: string): Promise<{ ok: boolean; alias: string }> {
    return this.request<{ ok: boolean; alias: string }>('/api/node/alias', {
      method: 'PUT',
      body: JSON.stringify({ alias }),
    });
  }

  getUsage(refresh = false): Promise<UsageDashboardResponse> {
    return this.request<UsageDashboardResponse>(refresh ? '/api/usage?refresh=1' : '/api/usage', {
      timeoutMs: 25000,
    });
  }

  async getUsageConfig(): Promise<UsageConfig> {
    const res = await this.request<UsageConfig & { config?: UsageConfig }>('/api/usage/config');
    const url = res.config?.feedUrl ?? res.feedUrl;
    return { feedUrl: typeof url === 'string' ? url : '' };
  }

  async updateUsageConfig(config: UsageConfig): Promise<UsageConfig> {
    const res = await this.request<UsageConfig & { config?: UsageConfig }>('/api/usage/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    });
    const url = res.config?.feedUrl ?? res.feedUrl;
    return { feedUrl: typeof url === 'string' ? url : '' };
  }

  getCliPermissions(
    engine: CliPermissionEngine,
    scope: CliPermissionScope = 'global',
    cwd?: string,
  ): Promise<CliPermissionsResponse> {
    const qs = new URLSearchParams({ engine, scope });
    if (cwd) qs.set('cwd', cwd);
    return this.request<CliPermissionsResponse>(`/api/cli-permissions?${qs.toString()}`);
  }

  addCliPermissionRule(
    req: CliPermissionMutationRequest,
  ): Promise<CliPermissionsResponse & { changed: boolean }> {
    return this.request<CliPermissionsResponse & { changed: boolean }>('/api/cli-permissions/rule', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  removeCliPermissionRule(
    req: CliPermissionMutationRequest,
  ): Promise<CliPermissionsResponse & { changed: boolean }> {
    return this.request<CliPermissionsResponse & { changed: boolean }>('/api/cli-permissions/rule', {
      method: 'DELETE',
      body: JSON.stringify(req),
    });
  }

  async streamQuickChat(
    req: QuickChatRequest,
    handlers: {
      onDelta: (text: string) => void;
      onDone?: () => void;
      onError?: (message: string) => void;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) {
      return;
    }

    if (isDemoMode()) {
      const lastUserText =
        [...req.messages]
          .reverse()
          .find((m) => m.role === 'user')
          ?.text.trim() ?? '';
      const snippet = lastUserText.length > 36 ? `${lastUserText.slice(0, 36)}…` : lastUserText;
      const modelLabel = req.model ? `${req.engine} · ${req.model}` : req.engine;
      const reply = snippet
        ? `当前是演示模式，我已收到「${snippet}」。连接真实主机后，这里会通过 ${modelLabel} 实时流式回复，不修改文件、也不保存聊天记录。`
        : `当前是演示模式（${modelLabel}）。连接真实主机后即可体验随口聊聊，关掉窗口自动清空。`;
      const chars = Array.from(reply);
      const chunkSize = 3;
      for (let i = 0; i < chars.length; i += chunkSize) {
        handlers.onDelta(chars.slice(i, i + chunkSize).join(''));
        if (signal?.aborted) {
          return;
        }
        const completed = await new Promise<boolean>((resolve) => {
          const onAbort = () => {
            clearTimeout(timer);
            resolve(false);
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve(true);
          }, 30);
          signal?.addEventListener('abort', onAbort, { once: true });
        });
        if (!completed || signal?.aborted) {
          return;
        }
      }
      if (!signal?.aborted) {
        handlers.onDone?.();
      }
      return;
    }

    let finished = false;
    const finishDone = () => {
      if (!finished) {
        finished = true;
        handlers.onDone?.();
      }
    };
    const finishError = (message: string) => {
      if (!finished) {
        finished = true;
        handlers.onError?.(message);
      }
    };

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (this.token) {
        headers.Authorization = `Bearer ${this.token}`;
      }

      const res = await fetch(`${this.baseUrl}/api/quick-chat/stream`, {
        method: 'POST',
        headers,
        body: JSON.stringify(req),
        signal,
      });

      if (!res.ok) {
        const text = await res.text();
        let errorMsg: string | undefined;
        if (text) {
          try {
            const parsed = JSON.parse(text) as unknown;
            if (
              parsed &&
              typeof parsed === 'object' &&
              'error' in parsed &&
              typeof (parsed as { error: unknown }).error === 'string'
            ) {
              errorMsg = (parsed as { error: string }).error;
            }
          } catch {
            errorMsg = undefined;
          }
        }
        finishError(
          errorMsg ||
            (res.status === 401
              ? '认证失败：Bearer Token 无效'
              : res.statusText || `请求失败 (${res.status})`),
        );
        return;
      }

      if (!res.body) {
        finishError('响应不支持流式读取');
        return;
      }

      const processLine = (rawLine: string): boolean => {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (!line || line.startsWith(':') || !line.startsWith('data:')) {
          return false;
        }
        const payload = line.slice(5).trimStart();
        if (!payload) {
          return false;
        }
        let event: QuickChatStreamEvent;
        try {
          event = JSON.parse(payload) as QuickChatStreamEvent;
        } catch {
          return false;
        }
        if (event.type === 'delta') {
          if (typeof event.text === 'string' && event.text.length > 0) {
            handlers.onDelta(event.text);
          }
          return false;
        }
        if (event.type === 'done') {
          finishDone();
          return true;
        }
        if (event.type === 'error') {
          finishError(event.message || '流式对话出错');
          return true;
        }
        return false;
      };

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (signal?.aborted) return;
          buffer += decoder.decode(value, { stream: true });
          let newlineIdx = buffer.indexOf('\n');
          while (newlineIdx !== -1) {
            const line = buffer.slice(0, newlineIdx);
            buffer = buffer.slice(newlineIdx + 1);
            if (processLine(line)) {
              return;
            }
            newlineIdx = buffer.indexOf('\n');
          }
        }
        buffer += decoder.decode();
        if (buffer.length > 0) {
          for (const line of buffer.split('\n')) {
            if (processLine(line)) {
              return;
            }
          }
        }
        if (!signal?.aborted) {
          finishDone();
        }
      } finally {
        reader.releaseLock();
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      finishError(err instanceof Error ? `网络不可达: ${err.message}` : '流式请求失败');
    }
  }
}
