import type { IncomingMessage } from 'node:http';
import { type DaemonConfig, timingSafeTokenEqual } from '../config.js';
import { extractToken } from './http-utils.js';

export function isLoopbackAddress(remoteAddress?: string): boolean {
  if (!remoteAddress) return false;
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
}

export function resolveClientIp(
  remoteAddress: string | undefined,
  headers: IncomingMessage['headers'],
  trustProxy = process.env.POCKET_DECK_TRUST_PROXY === '1',
): string {
  if (trustProxy || isLoopbackAddress(remoteAddress)) {
    const cfRay = headers['cf-ray'];
    const cfIp = headers['cf-connecting-ip'];
    if (typeof cfRay === 'string' && cfRay.trim() && typeof cfIp === 'string' && cfIp.trim()) {
      return cfIp.trim().slice(0, 128);
    }
    const xff = headers['x-forwarded-for'];
    const xffRaw = Array.isArray(xff) ? xff.join(',') : xff;
    if (typeof xffRaw === 'string' && xffRaw.trim()) {
      const entries = xffRaw
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      const rightmost = entries[entries.length - 1];
      if (rightmost) return rightmost.slice(0, 128);
    }
  }
  return remoteAddress || 'unknown';
}

export class AuthRateLimiter {
  private readonly records = new Map<string, { fails: number; blockedUntil: number; lastSeenAt: number }>();

  constructor(
    private readonly maxFails = 10,
    private readonly blockMs = 15 * 60 * 1000,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly maxTracked = 2000,
  ) {}

  get size(): number {
    return this.records.size;
  }

  clear(): void {
    this.records.clear();
  }

  checkBlocked(ip: string, now = Date.now()): { blocked: false } | { blocked: true; retrySec: number } {
    const rec = this.records.get(ip);
    if (rec && rec.blockedUntil > now) {
      return { blocked: true, retrySec: Math.ceil((rec.blockedUntil - now) / 1000) };
    }
    return { blocked: false };
  }

  recordSuccess(ip: string): void {
    this.records.delete(ip);
  }

  recordFailure(ip: string, now = Date.now()): { locked: boolean } {
    const prev = this.records.get(ip);
    const prevActive = prev && prev.blockedUntil === 0 && now - prev.lastSeenAt <= this.windowMs;
    const nextFails = (prevActive ? prev.fails : 0) + 1;
    const blockedUntil = nextFails >= this.maxFails ? now + this.blockMs : 0;

    // Refresh insertion order for LRU eviction
    this.records.delete(ip);
    this.records.set(ip, { fails: nextFails, blockedUntil, lastSeenAt: now });

    if (this.records.size > this.maxTracked) {
      this.evict(now, ip);
    }

    return { locked: blockedUntil > now };
  }

  private evict(now: number, protectedIp: string): void {
    // 1. Evict expired unblocked records first
    for (const [key, rec] of this.records) {
      if (this.records.size <= this.maxTracked) return;
      if (key === protectedIp) continue;
      if (rec.blockedUntil <= now && now - rec.lastSeenAt > this.windowMs) {
        this.records.delete(key);
      }
    }
    // 2. Evict oldest unblocked records so active bans stay intact
    for (const [key, rec] of this.records) {
      if (this.records.size <= this.maxTracked) return;
      if (key === protectedIp) continue;
      if (rec.blockedUntil <= now) {
        this.records.delete(key);
      }
    }
    // 3. Hard memory cap fallback: evict oldest remaining entries
    for (const key of this.records.keys()) {
      if (this.records.size <= this.maxTracked) return;
      if (key === protectedIp) continue;
      this.records.delete(key);
    }
  }
}

export type AuthCheckResult = { ok: true } | { ok: false; status: 401 | 429; message: string };

export function createAuthGuard(config: DaemonConfig, limiter: AuthRateLimiter) {
  return function checkAuthWithRateLimit(req: IncomingMessage, reqUrl: URL): AuthCheckResult {
    const ip = resolveClientIp(req.socket.remoteAddress, req.headers);
    const now = Date.now();
    const blocked = limiter.checkBlocked(ip, now);
    if (blocked.blocked) {
      return { ok: false, status: 429, message: `Too many failed attempts. Retry in ${blocked.retrySec}s.` };
    }
    const token = extractToken(req, reqUrl);
    if (timingSafeTokenEqual(token, config.authToken)) {
      limiter.recordSuccess(ip);
      return { ok: true };
    }
    const { locked } = limiter.recordFailure(ip, now);
    return {
      ok: false,
      status: locked ? 429 : 401,
      message: locked ? 'Too many failed attempts. Locked for 15 minutes.' : 'Unauthorized',
    };
  };
}
