import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import zlib from 'node:zlib';
import type {
  ChatWsServerMsg,
  PairingInfo,
  ServerInfo,
  TerminalServerMsg,
} from '@pocket-deck/shared';
import QRCode from 'qrcode';
import { WebSocket } from 'ws';
import type { DaemonConfig } from '../config.js';
import { isSafeHttpUrl } from '../notify.js';
import { getServerInfo } from '../system.js';

export const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BODY_BYTES = 28 * 1024 * 1024;
export const GZIP_MIN_BYTES = 1024;

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function getLanIpv4(): string | undefined {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('100.')) {
        return addr.address;
      }
    }
  }
  return undefined;
}

export function getNodeLabel(config: DaemonConfig): string {
  return config.nodeName?.trim() || os.hostname();
}

export async function buildPairingInfo(
  config: DaemonConfig,
  port: number,
  existingInfo?: ServerInfo,
): Promise<PairingInfo> {
  const info = existingInfo ?? (await getServerInfo(config.defaultCwd, config.allowedRoot, config.nodeName));
  const lanIp = getLanIpv4();
  const localUrl = `http://${lanIp || '127.0.0.1'}:${port}`;
  const tailscaleIpUrl = info.tailscale.selfIp
    ? `http://${info.tailscale.selfIp}:${port}`
    : undefined;
  const tailscaleDnsUrl = info.tailscale.dnsName
    ? `http://${info.tailscale.dnsName}:${port}`
    : undefined;

  const preferredUrl = tailscaleIpUrl || tailscaleDnsUrl || localUrl;
  const effectiveName = config.nodeName?.trim() || info.alias || info.hostname;
  const pairingUri = `pocketdeck://pair?url=${encodeURIComponent(preferredUrl)}&token=${encodeURIComponent(config.authToken)}&name=${encodeURIComponent(effectiveName)}`;
  const qrSvg = await QRCode.toString(pairingUri, { type: 'svg', margin: 1 });

  return {
    hostname: info.hostname,
    ...(config.nodeName?.trim() ? { alias: config.nodeName.trim() } : {}),
    token: config.authToken,
    localUrl: `http://127.0.0.1:${port}`,
    tailscaleIpUrl,
    tailscaleDnsUrl,
    pairingUri,
    qrSvg,
  };
}

export function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Filename');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export function parseRequestUrl(rawUrl: string | undefined): URL | null {
  try {
    return new URL(rawUrl || '/', 'http://localhost');
  } catch {
    return null;
  }
}

export function assertOptionalHttpUrl(val: string | undefined, field: string): void {
  if (!val) return;
  if (!isSafeHttpUrl(val)) {
    throw new HttpError(`Invalid ${field}: only http:// and https:// URLs are allowed`, 400);
  }
}

export function acceptsGzip(req: IncomingMessage | undefined): boolean {
  const header = req?.headers['accept-encoding'];
  if (!header) return false;
  return /\bgzip\b/i.test(Array.isArray(header) ? header.join(',') : header);
}

export function isCompressibleMime(mime: string): boolean {
  return /^(?:text\/|application\/(?:json|javascript|xml|manifest\+json)|image\/svg\+xml)/i.test(mime);
}

export function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  setCorsHeaders(res);
  const raw = Buffer.from(JSON.stringify(data), 'utf8');
  if (raw.length >= GZIP_MIN_BYTES && acceptsGzip(res.req)) {
    const gz = zlib.gzipSync(raw, { level: 5 });
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Content-Length': gz.length,
      Vary: 'Accept-Encoding',
      'Cache-Control': 'no-store',
    });
    res.end(gz);
    return;
  }
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': raw.length,
    'Cache-Control': 'no-store',
  });
  res.end(raw);
}

export function sendText(res: ServerResponse, statusCode: number, text: string): void {
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

export async function readBodyBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new HttpError(`Request body exceeds ${maxBytes} bytes`, 413);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(`Request body exceeds ${maxBytes} bytes`, 413);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const buf = await readBodyBuffer(req, MAX_JSON_BODY_BYTES);
  if (buf.length === 0) return {} as T;
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError('JSON body must be an object', 400);
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError('Invalid JSON request body', 400);
  }
}

export function extractToken(req: IncomingMessage, reqUrl: URL): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  const queryToken = reqUrl.searchParams.get('token');
  return queryToken?.trim() || undefined;
}

export function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError('Malformed URL component', 400);
  }
}

export function wsSend(ws: WebSocket, msg: ChatWsServerMsg | TerminalServerMsg): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(msg));
}

export function sanitizeSnippetId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return `${slug || 'snippet'}-${Date.now().toString(36)}`;
}
