import os from 'node:os';
import type { NotifyConfig } from '@pocket-deck/shared';

export type NotifyEventStatus = 'complete' | 'blocked' | 'error' | 'info';

export interface NotificationPayload {
  title: string;
  body: string;
  priority?: 'default' | 'high';
  tags?: string[];
  status?: NotifyEventStatus;
  host?: string;
  source?: string;
  cwd?: string;
  paneId?: string;
  workspaceLabel?: string;
  durationMs?: number;
  preview?: string;
  actionUrl?: string;
}

export interface NotifyResult {
  channel: string;
  ok: boolean;
  detail: string;
}

function resolveStatus(payload: NotificationPayload): NotifyEventStatus {
  if (payload.status) return payload.status;
  if (payload.priority === 'high') return 'blocked';
  return 'info';
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function resolveActionUrl(
  config: NotifyConfig,
  payload: NotificationPayload,
): string | undefined {
  const raw = (payload.actionUrl || config.actionBaseUrl || '').trim();
  if (!raw || !isSafeHttpUrl(raw)) return undefined;
  if (!payload.paneId) return raw;
  try {
    const u = new URL(raw);
    if (!u.searchParams.has('agent')) {
      u.searchParams.set('agent', payload.paneId);
    }
    return u.toString();
  } catch {
    return undefined;
  }
}

function encodeRfc2047Header(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) {
    return clean;
  }
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

export function buildGenericWebhookPayload(
  config: NotifyConfig,
  payload: NotificationPayload,
): { url: string; body: Record<string, unknown>; kind: 'dingtalk' | 'generic' } {
  const url = config.webhookUrl!.trim();
  const lower = url.toLowerCase();
  const actionUrl = resolveActionUrl(config, payload);

  if (lower.includes('oapi.dingtalk.com')) {
    return {
      url,
      kind: 'dingtalk',
      body: {
        msgtype: 'markdown',
        markdown: {
          title: payload.title,
          text: `### ${payload.title}\n\n${payload.body}${actionUrl ? `\n\n[打开 PocketDeck](${actionUrl})` : ''}`,
        },
      },
    };
  }

  return {
    url,
    kind: 'generic',
    body: {
      title: payload.title,
      text: `${payload.title}: ${payload.body}`,
      body: payload.body,
      status: resolveStatus(payload),
      host: payload.host || os.hostname(),
      source: payload.source,
      cwd: payload.cwd,
      durationMs: payload.durationMs,
      preview: payload.preview,
      actionUrl,
    },
  };
}

async function postJson(
  url: string,
  body: unknown,
  timeoutMs = 8000,
): Promise<{ ok: boolean; status: number; text: string; json?: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = undefined;
  }
  return { ok: res.ok, status: res.status, text, json };
}

async function sendNtfy(config: NotifyConfig, payload: NotificationPayload): Promise<NotifyResult> {
  const baseUrl = config.ntfyUrl?.trim();
  const topic = config.ntfyTopic?.trim();
  if (!baseUrl || !topic) {
    return { channel: 'ntfy', ok: false, detail: 'missing ntfy url or topic' };
  }
  const url = `${baseUrl.replace(/\/+$/, '')}/${encodeURIComponent(topic)}`;
  const headers: Record<string, string> = {
    'Content-Type': 'text/plain; charset=utf-8',
    Title: encodeRfc2047Header(payload.title),
    Priority: payload.priority === 'high' ? 'high' : 'default',
  };
  if (payload.tags && payload.tags.length > 0) {
    const safeTags = payload.tags
      .map((t) => t.replace(/[\r\n,]+/g, '').trim())
      .filter((t) => /^[\x20-\x7e]+$/.test(t));
    if (safeTags.length > 0) {
      headers.Tags = safeTags.join(',');
    }
  }
  const token = config.ntfyToken?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const actionUrl = resolveActionUrl(config, payload);
  if (actionUrl && /^https?:\/\/[\x21-\x7e]+$/.test(actionUrl)) {
    headers.Click = actionUrl;
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: payload.body,
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!res.ok) {
      return { channel: 'ntfy', ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 160)}` };
    }
    return { channel: 'ntfy', ok: true, detail: 'ok' };
  } catch (err) {
    return { channel: 'ntfy', ok: false, detail: (err as Error).message };
  }
}

async function sendServerChan(config: NotifyConfig, payload: NotificationPayload): Promise<NotifyResult> {
  const key = config.serverChanKey?.trim();
  if (!key) return { channel: 'serverchan', ok: false, detail: 'missing serverChanKey' };
  const url = `https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`;
  const actionUrl = resolveActionUrl(config, payload);
  const desp = [
    payload.body,
    payload.cwd ? `\n\n- 目录: \`${payload.cwd}\`` : '',
    actionUrl ? `\n- [打开 PocketDeck](${actionUrl})` : '',
  ]
    .filter(Boolean)
    .join('');

  try {
    const res = await postJson(url, { title: payload.title, desp });
    if (!res.ok) {
      return { channel: 'serverchan', ok: false, detail: `HTTP ${res.status}: ${res.text.slice(0, 160)}` };
    }
    if (typeof res.json?.code === 'number' && res.json.code !== 0) {
      return {
        channel: 'serverchan',
        ok: false,
        detail: `code ${res.json.code}: ${String(res.json?.message ?? res.text).slice(0, 160)}`,
      };
    }
    return { channel: 'serverchan', ok: true, detail: 'ok' };
  } catch (err) {
    return { channel: 'serverchan', ok: false, detail: (err as Error).message };
  }
}

async function sendGenericWebhook(
  config: NotifyConfig,
  payload: NotificationPayload,
): Promise<NotifyResult> {
  if (!config.webhookUrl?.trim()) {
    return { channel: 'webhook', ok: false, detail: 'missing webhookUrl' };
  }
  const built = buildGenericWebhookPayload(config, payload);
  try {
    const res = await postJson(built.url, built.body);
    if (!res.ok) {
      return { channel: 'webhook', ok: false, detail: `HTTP ${res.status}: ${res.text.slice(0, 160)}` };
    }
    if (built.kind === 'dingtalk' && typeof res.json?.errcode === 'number' && res.json.errcode !== 0) {
      return {
        channel: 'webhook',
        ok: false,
        detail: `errcode ${res.json.errcode}: ${String(res.json?.errmsg ?? res.text).slice(0, 160)}`,
      };
    }
    return { channel: 'webhook', ok: true, detail: 'ok' };
  } catch (err) {
    return { channel: 'webhook', ok: false, detail: (err as Error).message };
  }
}

export async function dispatchNotification(
  config: NotifyConfig,
  payload: NotificationPayload,
): Promise<NotifyResult[]> {
  const tasks: Promise<NotifyResult>[] = [];

  if (config.ntfyUrl?.trim() && config.ntfyTopic?.trim()) {
    tasks.push(sendNtfy(config, payload));
  }
  if (config.serverChanKey?.trim()) {
    tasks.push(sendServerChan(config, payload));
  }
  if (config.webhookUrl?.trim()) {
    tasks.push(sendGenericWebhook(config, payload));
  }

  if (tasks.length === 0) {
    return [];
  }
  return Promise.all(tasks);
}
