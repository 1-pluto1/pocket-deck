import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { isPathWithinRoot } from '../config.js';
import { inferMimeType } from '../files.js';
import {
  acceptsGzip,
  GZIP_MIN_BYTES,
  isCompressibleMime,
  safeDecodeURIComponent,
  sendJson,
  sendText,
  setCorsHeaders,
} from './http-utils.js';

const GZIP_MAX_FILE_BYTES = 5 * 1024 * 1024;
const STATIC_GZIP_MAX_ENTRIES = 64;
const STATIC_GZIP_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

interface CachedGzipAsset {
  mtimeMs: number;
  size: number;
  gzip: Buffer;
}

export function resolveWebDistDir(): string | null {
  const candidates: string[] = [];
  if (process.env.POCKET_DECK_WEB_DIR) {
    candidates.push(path.resolve(process.env.POCKET_DECK_WEB_DIR));
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(
    path.resolve(here, '../../web-dist'),
    path.resolve(here, '../web-dist'),
    path.resolve(here, '../../../../apps/web/dist'),
    path.resolve(here, '../../../apps/web/dist'),
    path.resolve(here, '../../apps/web/dist'),
    path.resolve(process.cwd(), 'apps/web/dist'),
  );
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

export function createStaticHandler(webDistDir: string | null) {
  const staticGzipCache = new Map<string, CachedGzipAsset>();
  let staticGzipTotalBytes = 0;

  function putStaticGzipCache(key: string, entry: CachedGzipAsset): void {
    const existing = staticGzipCache.get(key);
    if (existing) {
      staticGzipTotalBytes -= existing.gzip.length;
      staticGzipCache.delete(key);
    }
    staticGzipCache.set(key, entry);
    staticGzipTotalBytes += entry.gzip.length;

    while (
      staticGzipCache.size > STATIC_GZIP_MAX_ENTRIES ||
      staticGzipTotalBytes > STATIC_GZIP_MAX_TOTAL_BYTES
    ) {
      const oldestKey = staticGzipCache.keys().next().value;
      /* v8 ignore next -- defensive guard; single entry <= 5MB < 16MB cap and max entries is 64 */
      if (!oldestKey || oldestKey === key) break;
      const oldest = staticGzipCache.get(oldestKey);
      if (oldest) {
        staticGzipTotalBytes -= oldest.gzip.length;
      }
      staticGzipCache.delete(oldestKey);
    }
  }

  return function serveStaticAsset(req: IncomingMessage, res: ServerResponse, reqUrl: URL): void {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    if (!webDistDir) {
      sendText(
        res,
        200,
        'PocketDeck daemon is running. Build apps/web (`pnpm --filter @pocket-deck/web build`) to serve the PWA UI here.\n',
      );
      return;
    }

    const rawPathname = safeDecodeURIComponent(reqUrl.pathname);
    if (rawPathname.includes('\0')) {
      sendText(res, 400, 'Invalid path');
      return;
    }
    const rel = rawPathname === '/' ? 'index.html' : rawPathname.replace(/^\/+/, '');
    const resolved = path.resolve(webDistDir, rel);

    let fileToServe: string | null = null;
    if (isPathWithinRoot(resolved, webDistDir) && fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) {
        fileToServe = resolved;
      } else if (stat.isDirectory()) {
        const nestedIndex = path.join(resolved, 'index.html');
        if (fs.existsSync(nestedIndex)) {
          fileToServe = nestedIndex;
        }
      }
    }

    if (!fileToServe) {
      if (path.extname(rel)) {
        sendText(res, 404, 'Not found');
        return;
      }
      fileToServe = path.join(webDistDir, 'index.html');
    }

    const stat = fs.statSync(fileToServe);
    const mimeType = inferMimeType(fileToServe);
    const isImmutable = fileToServe.includes(`${path.sep}assets${path.sep}`);
    const cacheControl = isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache';
    setCorsHeaders(res);

    if (
      stat.size >= GZIP_MIN_BYTES &&
      stat.size <= GZIP_MAX_FILE_BYTES &&
      isCompressibleMime(mimeType) &&
      acceptsGzip(req)
    ) {
      let cached = staticGzipCache.get(fileToServe);
      if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
        const raw = fs.readFileSync(fileToServe);
        cached = { mtimeMs: stat.mtimeMs, size: stat.size, gzip: zlib.gzipSync(raw, { level: 6 }) };
        putStaticGzipCache(fileToServe, cached);
      } else {
        staticGzipCache.delete(fileToServe);
        staticGzipCache.set(fileToServe, cached);
      }
      res.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Encoding': 'gzip',
        'Content-Length': cached.gzip.length,
        Vary: 'Accept-Encoding',
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      });
      if (method === 'HEAD') {
        res.end();
        return;
      }
      res.end(cached.gzip);
      return;
    }

    res.writeHead(200, {
      'Content-Type': mimeType,
      'Content-Length': stat.size,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(fileToServe);
    stream.on('error', () => {
      if (!res.headersSent) {
        sendText(res, 500, 'Failed to read static asset');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  };
}
