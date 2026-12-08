import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { Snippet, SnippetRunResult } from '@pocket-deck/shared';
import { saveConfig } from '../../config.js';
import {
  getGitDiff,
  getGitStatus,
  listDirectory,
  readFilePreview,
  resolveRawFile,
  resolveWorkspaceCwd,
  saveUpload,
} from '../../files.js';
import {
  HttpError,
  MAX_UPLOAD_BODY_BYTES,
  readBodyBuffer,
  readJsonBody,
  safeDecodeURIComponent,
  sanitizeSnippetId,
  sendJson,
  setCorsHeaders,
} from '../http-utils.js';
import type { ApiRouteHandler } from './context.js';

const execFileAsync = promisify(execFile);

export const handleWorkspaceRoutes: ApiRouteHandler = async (req, res, reqUrl, method, pathname, ctx) => {
  const { config } = ctx;

  if (method === 'GET' && pathname === '/api/git/status') {
    const cwd = reqUrl.searchParams.get('cwd') || config.defaultCwd;
    const status = await getGitStatus(cwd, config.allowedRoot);
    sendJson(res, 200, status);
    return true;
  }

  if (method === 'GET' && pathname === '/api/git/diff') {
    const cwd = reqUrl.searchParams.get('cwd') || config.defaultCwd;
    const filePath = reqUrl.searchParams.get('path') || undefined;
    const diff = await getGitDiff(cwd, config.allowedRoot, filePath);
    sendJson(res, 200, diff);
    return true;
  }

  if (method === 'GET' && pathname === '/api/files') {
    const cwd = reqUrl.searchParams.get('cwd') || config.defaultCwd;
    const rel = reqUrl.searchParams.get('rel') || '';
    const listing = await listDirectory(cwd, config.allowedRoot, rel);
    sendJson(res, 200, listing);
    return true;
  }

  if (method === 'GET' && pathname === '/api/files/content') {
    const cwd = reqUrl.searchParams.get('cwd') || config.defaultCwd;
    const rel = reqUrl.searchParams.get('rel') || '';
    const preview = await readFilePreview(cwd, config.allowedRoot, rel);
    const rawUrl = `/api/files/raw?cwd=${encodeURIComponent(cwd)}&rel=${encodeURIComponent(preview.path)}`;
    sendJson(res, 200, { ...preview, rawUrl });
    return true;
  }

  if (method === 'GET' && pathname === '/api/files/raw') {
    const cwd = reqUrl.searchParams.get('cwd') || config.defaultCwd;
    const rel = reqUrl.searchParams.get('rel') || '';
    const raw = await resolveRawFile(cwd, config.allowedRoot, rel);
    const asciiFallbackName = raw.filename.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'file';
    setCorsHeaders(res);
    res.writeHead(200, {
      'Content-Type': raw.mimeType,
      'Content-Length': raw.sizeBytes,
      'Cache-Control': 'private, max-age=60',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      'Content-Disposition': `inline; filename="${asciiFallbackName}"; filename*=UTF-8''${encodeURIComponent(raw.filename)}`,
    });
    const stream = fs.createReadStream(raw.fullPath);
    stream.on('error', () => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Failed to read file' });
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
    return true;
  }

  if (method === 'POST' && pathname === '/api/upload') {
    const cwd = reqUrl.searchParams.get('cwd') || config.defaultCwd;
    const queryFilename = reqUrl.searchParams.get('filename') || '';
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const rawBuf = await readBodyBuffer(req, MAX_UPLOAD_BODY_BYTES);

    let filename = queryFilename || String(req.headers['x-filename'] || '') || 'upload.bin';
    let mimeType = contentType || 'application/octet-stream';
    let data: Buffer;

    if (contentType.includes('application/json')) {
      let rawParsed: unknown;
      try {
        rawParsed = JSON.parse(rawBuf.toString('utf8'));
      } catch {
        throw new HttpError('Invalid JSON upload payload', 400);
      }
      if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
        throw new HttpError('JSON upload payload must be an object', 400);
      }
      const parsed = rawParsed as { filename?: unknown; mimeType?: unknown; base64?: unknown };
      if (parsed.filename !== undefined) {
        if (typeof parsed.filename !== 'string') {
          throw new HttpError('Invalid filename: expected string', 400);
        }
        if (parsed.filename) filename = parsed.filename;
      }
      if (parsed.mimeType !== undefined) {
        if (typeof parsed.mimeType !== 'string') {
          throw new HttpError('Invalid mimeType: expected string', 400);
        }
        if (parsed.mimeType) mimeType = parsed.mimeType;
      }
      if (typeof parsed.base64 !== 'string') {
        throw new HttpError('Missing base64 field in JSON upload', 400);
      }
      const cleaned = parsed.base64.replace(/^data:[^;]+;base64,/, '');
      data = Buffer.from(cleaned, 'base64');
    } else {
      data = rawBuf;
    }

    const attachment = await saveUpload(cwd, config.allowedRoot, filename, mimeType, data);
    sendJson(res, 201, { attachment });
    return true;
  }

  // Snippets
  if (method === 'GET' && pathname === '/api/snippets') {
    sendJson(res, 200, { snippets: config.snippets });
    return true;
  }

  if (method === 'POST' && pathname === '/api/snippets') {
    const body = await readJsonBody<Record<string, unknown>>(req);
    if (typeof body.name !== 'string' || typeof body.command !== 'string') {
      throw new HttpError('Snippet name and command must be strings', 400);
    }
    const name = body.name.trim();
    const command = body.command.trim();
    if (!name || !command) {
      throw new HttpError('Snippet name and command are required', 400);
    }
    if (body.cwd !== undefined && typeof body.cwd !== 'string') {
      throw new HttpError('Snippet cwd must be a string', 400);
    }
    if (body.id !== undefined && typeof body.id !== 'string') {
      throw new HttpError('Snippet id must be a string', 400);
    }
    if (body.category !== undefined && typeof body.category !== 'string') {
      throw new HttpError('Snippet category must be a string', 400);
    }
    if (body.description !== undefined && typeof body.description !== 'string') {
      throw new HttpError('Snippet description must be a string', 400);
    }
    let snippetCwd: string | undefined;
    if (body.cwd?.trim()) {
      snippetCwd = resolveWorkspaceCwd(body.cwd.trim(), config.allowedRoot);
    }
    const id = body.id?.trim() || sanitizeSnippetId(name);
    const snippet: Snippet = {
      id,
      name,
      command,
      cwd: snippetCwd,
      category: body.category?.trim() || undefined,
      description: body.description?.trim() || undefined,
    };
    const idx = config.snippets.findIndex((s) => s.id === id);
    if (idx >= 0) {
      config.snippets[idx] = snippet;
    } else {
      config.snippets.push(snippet);
    }
    saveConfig(config);
    sendJson(res, 201, { snippet, snippets: config.snippets });
    return true;
  }

  const snippetDeleteMatch = /^\/api\/snippets\/([^/]+)$/.exec(pathname);
  if (snippetDeleteMatch?.[1] && method === 'DELETE') {
    const id = safeDecodeURIComponent(snippetDeleteMatch[1]);
    const idx = config.snippets.findIndex((s) => s.id === id);
    if (idx < 0) throw new HttpError(`Snippet not found: ${id}`, 404);
    config.snippets.splice(idx, 1);
    saveConfig(config);
    sendJson(res, 200, { ok: true, snippets: config.snippets });
    return true;
  }

  const snippetRunMatch = /^\/api\/snippets\/([^/]+)\/run$/.exec(pathname);
  if (snippetRunMatch?.[1] && method === 'POST') {
    const id = safeDecodeURIComponent(snippetRunMatch[1]);
    const snippet = config.snippets.find((s) => s.id === id);
    if (!snippet) throw new HttpError(`Snippet not found: ${id}`, 404);
    const body = await readJsonBody<{ cwd?: unknown }>(req);
    if (body.cwd !== undefined && typeof body.cwd !== 'string') {
      throw new HttpError('Snippet run cwd must be a string', 400);
    }
    const cwd = resolveWorkspaceCwd(body.cwd?.trim() || snippet.cwd || config.defaultCwd, config.allowedRoot);
    const startedAt = Date.now();
    const shell = process.env.SHELL || '/bin/bash';
    let result: SnippetRunResult;
    try {
      const { stdout, stderr } = await execFileAsync(shell, ['-lc', snippet.command], {
        cwd,
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
        env: process.env,
      });
      result = {
        exitCode: 0,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const e = err as { code?: number | string | null; stdout?: string; stderr?: string };
      result = {
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? (err as Error).message,
        durationMs: Date.now() - startedAt,
      };
    }
    sendJson(res, 200, result);
    return true;
  }

  return false;
};
