import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AttachmentRef,
  FileEntry,
  GitFileStatus,
  GitStatusResponse,
} from '@pocket-deck/shared';
import { isPathWithinRoot } from './config.js';
import { trimIncompleteUtf8Tail } from './text-clean.js';

const execFileAsync = promisify(execFile);

const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;
const MAX_UNTRACKED_DIFF_BYTES = 64 * 1024;
const MAX_TOTAL_UNTRACKED_DIFF_BYTES = 256 * 1024;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export class WorkspaceFileError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'WorkspaceFileError';
  }
}

const MIME_MAP: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.tsx': 'text/tsx; charset=utf-8',
  '.mts': 'text/typescript; charset=utf-8',
  '.cts': 'text/typescript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jsx': 'text/jsx; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.scss': 'text/x-scss; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.toml': 'text/toml; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8',
  '.env': 'text/plain; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.bash': 'text/x-shellscript; charset=utf-8',
  '.zsh': 'text/x-shellscript; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.rs': 'text/x-rust; charset=utf-8',
  '.go': 'text/x-go; charset=utf-8',
  '.java': 'text/x-java-source; charset=utf-8',
  '.kt': 'text/x-kotlin; charset=utf-8',
  '.c': 'text/x-c; charset=utf-8',
  '.cpp': 'text/x-c++; charset=utf-8',
  '.h': 'text/x-c; charset=utf-8',
  '.hpp': 'text/x-c++; charset=utf-8',
  '.sql': 'text/x-sql; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.ico',
  '.avif',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.tgz',
  '.7z',
  '.rar',
  '.wasm',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.mov',
  '.webm',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.apk',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
]);

export function inferMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext && MIME_MAP[ext]) {
    return MIME_MAP[ext];
  }
  return 'application/octet-stream';
}

function assertCleanPathInput(input: string, label: string): void {
  if (input.includes('\0')) {
    throw new WorkspaceFileError(`Invalid ${label}: null byte`, 400);
  }
}

export function resolveWorkspaceCwd(cwd: string, allowedRoot: string): string {
  assertCleanPathInput(cwd, 'cwd');
  const resolvedCwd = path.resolve(cwd);
  if (!isPathWithinRoot(resolvedCwd, allowedRoot)) {
    throw new WorkspaceFileError(`Workspace path is outside allowed root: ${resolvedCwd}`, 403);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedCwd);
  } catch {
    throw new WorkspaceFileError(`Workspace directory not found: ${resolvedCwd}`, 404);
  }
  if (!stat.isDirectory()) {
    throw new WorkspaceFileError(`Workspace path is not a directory: ${resolvedCwd}`, 400);
  }
  return resolvedCwd;
}

function resolveWorkspaceTarget(
  cwd: string,
  allowedRoot: string,
  rel: string,
  requireWithinCwd = true,
): { resolvedCwd: string; target: string; normalizedRel: string } {
  const resolvedCwd = resolveWorkspaceCwd(cwd, allowedRoot);
  assertCleanPathInput(rel, 'path');
  const target = path.resolve(resolvedCwd, rel);
  if (!isPathWithinRoot(target, allowedRoot)) {
    throw new WorkspaceFileError('Access denied: path escapes allowed root', 403);
  }
  if (requireWithinCwd && !isPathWithinRoot(target, resolvedCwd)) {
    throw new WorkspaceFileError('Access denied: path escapes workspace directory', 403);
  }
  const normalizedRel = path.relative(resolvedCwd, target).replace(/\\/g, '/') || '.';
  return { resolvedCwd, target, normalizedRel };
}

async function execGit(
  cwd: string,
  args: string[],
  timeoutMs = 5000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['--literal-pathspecs', '-C', cwd, ...args], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    return { ok: false, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function parseBranchHeader(header: string): { branch?: string; ahead?: number; behind?: number } {
  const raw = header.replace(/^##\s*/, '').trim();
  if (!raw) return {};

  const noCommitsMatch = /^No commits yet on (.+)$/.exec(raw) || /^Initial commit on (.+)$/.exec(raw);
  if (noCommitsMatch) {
    return { branch: noCommitsMatch[1]?.trim() };
  }
  if (raw.startsWith('HEAD (no branch)')) {
    return { branch: 'HEAD (detached)' };
  }

  const [branchPart, rest = ''] = raw.split('...');
  let branch = branchPart?.trim();
  if (!raw.includes('...')) {
    const bracketIdx = raw.indexOf(' [');
    branch = (bracketIdx >= 0 ? raw.slice(0, bracketIdx) : raw).trim();
  }

  const metaSource = raw.includes('...') ? rest : raw;
  const aheadMatch = /\[[^\]]*ahead (\d+)/.exec(metaSource);
  const behindMatch = /\[[^\]]*behind (\d+)/.exec(metaSource);

  return {
    branch: branch || undefined,
    ahead: aheadMatch ? Number(aheadMatch[1]) : undefined,
    behind: behindMatch ? Number(behindMatch[1]) : undefined,
  };
}

function parseNumstatMap(output: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>();
  for (const rec of output.split('\0')) {
    if (!rec) continue;
    const parts = rec.split('\t');
    if (parts.length < 3) continue;
    const addRaw = parts[0];
    const delRaw = parts[1];
    const filePath = parts.slice(2).join('\t');
    if (!filePath) continue;
    const additions = addRaw === '-' ? 0 : Number(addRaw);
    const deletions = delRaw === '-' ? 0 : Number(delRaw);
    if (!Number.isFinite(additions) || !Number.isFinite(deletions)) continue;
    const prev = map.get(filePath);
    map.set(filePath, {
      additions: (prev?.additions ?? 0) + additions,
      deletions: (prev?.deletions ?? 0) + deletions,
    });
  }
  return map;
}

export async function getGitStatus(
  cwd: string,
  allowedRoot: string,
): Promise<GitStatusResponse> {
  const resolvedCwd = resolveWorkspaceCwd(cwd, allowedRoot);
  const insideRes = await execGit(resolvedCwd, ['rev-parse', '--is-inside-work-tree']);
  if (!insideRes.ok || insideRes.stdout.trim() !== 'true') {
    return {
      isGitRepo: false,
      cwd: resolvedCwd,
      files: [],
    };
  }

  const [toplevelRes, statusRes, unstagedStatRes, stagedStatRes] = await Promise.all([
    execGit(resolvedCwd, ['rev-parse', '--show-toplevel']),
    execGit(resolvedCwd, ['status', '--porcelain=v1', '--branch', '-z']),
    execGit(resolvedCwd, ['diff', '--numstat', '--no-renames', '-z']),
    execGit(resolvedCwd, ['diff', '--cached', '--numstat', '--no-renames', '-z']),
  ]);

  const repoRoot = toplevelRes.ok && toplevelRes.stdout.trim()
    ? path.resolve(toplevelRes.stdout.trim())
    : resolvedCwd;

  const numstats = new Map<string, { additions: number; deletions: number }>();
  for (const res of [unstagedStatRes, stagedStatRes]) {
    if (!res.ok || !res.stdout) continue;
    for (const [file, counts] of parseNumstatMap(res.stdout)) {
      const prev = numstats.get(file);
      numstats.set(file, {
        additions: (prev?.additions ?? 0) + counts.additions,
        deletions: (prev?.deletions ?? 0) + counts.deletions,
      });
    }
  }

  const tokens = statusRes.stdout.split('\0');
  let branchInfo: { branch?: string; ahead?: number; behind?: number } = {};
  const files: GitFileStatus[] = [];

  let i = 0;
  if (tokens[0]?.startsWith('## ')) {
    branchInfo = parseBranchHeader(tokens[0]);
    i = 1;
  }

  while (i < tokens.length) {
    const entry = tokens[i];
    i += 1;
    if (!entry || entry.length < 4) continue;

    const x = entry[0] ?? ' ';
    const y = entry[1] ?? ' ';
    const rawPath = entry.slice(3);
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      // Porcelain v1 -z puts old path as the next NUL-separated token
      i += 1;
    }

    const absFile = path.resolve(repoRoot, rawPath);
    if (!isPathWithinRoot(absFile, allowedRoot)) {
      continue;
    }

    const displayPath =
      repoRoot === resolvedCwd
        ? rawPath
        : path.relative(resolvedCwd, absFile).replace(/\\/g, '/');

    const xy = `${x}${y}`;
    const staged = x !== ' ' && x !== '?';
    const status = xy === '??' ? '??' : xy.trim() || xy;
    const stats = numstats.get(rawPath) ?? numstats.get(displayPath);

    files.push({
      path: displayPath,
      status,
      staged,
      additions: stats?.additions,
      deletions: stats?.deletions,
    });
  }

  return {
    isGitRepo: true,
    cwd: resolvedCwd,
    branch: branchInfo.branch,
    ahead: branchInfo.ahead,
    behind: branchInfo.behind,
    files,
  };
}

function buildUntrackedDiffBlock(displayPath: string, fullPath: string, maxBytes: number): string {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    return '';
  }
  if (!stat.isFile()) return '';

  const toRead = Math.min(stat.size, maxBytes);
  const buf = Buffer.allocUnsafe(toRead);
  const fd = fs.openSync(fullPath, 'r');
  try {
    const bytesRead = fs.readSync(fd, buf, 0, toRead, 0);
    const slice = buf.subarray(0, bytesRead);
    const checkLen = Math.min(slice.length, 8192);
    if (slice.subarray(0, checkLen).includes(0)) {
      return [
        `diff --git a/${displayPath} b/${displayPath}`,
        'new file mode 100644',
        `Binary files /dev/null and b/${displayPath} differ (${stat.size} bytes)`,
      ].join('\n');
    }

    const text = trimIncompleteUtf8Tail(slice).toString('utf8');
    const lines = text.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    const plusLines = lines.map((line) => `+${line}`);
    if (stat.size > maxBytes) {
      plusLines.push(`+... [truncated at ${Math.floor(maxBytes / 1024)} KB, total ${stat.size} bytes]`);
    }
    const lineCount = Math.max(1, plusLines.length);
    return [
      `diff --git a/${displayPath} b/${displayPath}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${displayPath}`,
      `@@ -0,0 +1,${lineCount} @@`,
      ...plusLines,
    ].join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

export async function getGitDiff(
  cwd: string,
  allowedRoot: string,
  filePath?: string,
): Promise<{ cwd: string; path?: string; diff: string }> {
  const resolvedCwd = resolveWorkspaceCwd(cwd, allowedRoot);
  let targetPath: string | undefined;
  let relForGit: string | undefined;

  if (filePath !== undefined && filePath !== '') {
    const resolved = resolveWorkspaceTarget(resolvedCwd, allowedRoot, filePath, false);
    targetPath = resolved.target;
    relForGit = path.relative(resolvedCwd, resolved.target).replace(/\\/g, '/') || '.';
  }

  const insideRes = await execGit(resolvedCwd, ['rev-parse', '--is-inside-work-tree']);
  if (!insideRes.ok || insideRes.stdout.trim() !== 'true') {
    return { cwd: resolvedCwd, path: filePath, diff: '' };
  }

  const toplevelRes = await execGit(resolvedCwd, ['rev-parse', '--show-toplevel']);
  const repoRoot =
    toplevelRes.ok && toplevelRes.stdout.trim() ? path.resolve(toplevelRes.stdout.trim()) : resolvedCwd;
  const repoWithinAllowed = isPathWithinRoot(repoRoot, allowedRoot);

  const pathArgs = relForGit ? ['--', relForGit] : repoWithinAllowed ? [] : ['--', '.'];
  const [stagedRes, unstagedRes] = await Promise.all([
    execGit(resolvedCwd, ['diff', '--cached', '--no-color', ...pathArgs]),
    execGit(resolvedCwd, ['diff', '--no-color', ...pathArgs]),
  ]);

  const sections: string[] = [];
  if (stagedRes.ok && stagedRes.stdout.trim()) {
    sections.push(stagedRes.stdout.trimEnd());
  }
  if (unstagedRes.ok && unstagedRes.stdout.trim()) {
    sections.push(unstagedRes.stdout.trimEnd());
  }

  if (relForGit && targetPath) {
    const untrackedRes = await execGit(resolvedCwd, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      relForGit,
    ]);
    if (untrackedRes.ok && untrackedRes.stdout.trim() && isPathWithinRoot(targetPath, allowedRoot)) {
      const block = buildUntrackedDiffBlock(relForGit, targetPath, MAX_UNTRACKED_DIFF_BYTES);
      if (block) sections.push(block);
    }
  } else {
    const untrackedRes = await execGit(resolvedCwd, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
    ]);
    if (untrackedRes.ok && untrackedRes.stdout) {
      let remaining = MAX_TOTAL_UNTRACKED_DIFF_BYTES;
      const files = untrackedRes.stdout.split('\0').filter(Boolean).slice(0, 30);
      for (const rel of files) {
        if (remaining <= 0) break;
        const abs = path.resolve(resolvedCwd, rel);
        if (!isPathWithinRoot(abs, allowedRoot)) continue;
        const cap = Math.min(MAX_UNTRACKED_DIFF_BYTES, remaining);
        const block = buildUntrackedDiffBlock(rel, abs, cap);
        if (block) {
          sections.push(block);
          remaining -= Buffer.byteLength(block, 'utf8');
        }
      }
    }
  }

  return {
    cwd: resolvedCwd,
    path: filePath || undefined,
    diff: sections.join('\n\n'),
  };
}

export async function listDirectory(
  cwd: string,
  allowedRoot: string,
  rel = '',
): Promise<{ cwd: string; rel: string; entries: FileEntry[] }> {
  const { resolvedCwd, target, normalizedRel } = resolveWorkspaceTarget(
    cwd,
    allowedRoot,
    rel || '.',
    true,
  );

  let dirStat: fs.Stats;
  try {
    dirStat = await fs.promises.stat(target);
  } catch {
    throw new WorkspaceFileError(`Directory not found: ${normalizedRel}`, 404);
  }
  if (!dirStat.isDirectory()) {
    throw new WorkspaceFileError(`Path is not a directory: ${normalizedRel}`, 400);
  }

  const dirents = await fs.promises.readdir(target, { withFileTypes: true });
  const entries: FileEntry[] = [];

  for (const dirent of dirents) {
    const fullChild = path.join(target, dirent.name);
    if (!isPathWithinRoot(fullChild, allowedRoot)) {
      continue;
    }
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(fullChild);
    } catch {
      try {
        stat = await fs.promises.lstat(fullChild);
      } catch {
        continue;
      }
    }

    const isDir = stat.isDirectory();
    const relPath = path.relative(resolvedCwd, fullChild).replace(/\\/g, '/');
    entries.push({
      name: dirent.name,
      path: relPath,
      isDir,
      sizeBytes: isDir ? 0 : stat.size,
      mtimeMs: stat.mtimeMs,
    });
  }

  entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));

  return {
    cwd: resolvedCwd,
    rel: normalizedRel === '.' ? '' : normalizedRel,
    entries,
  };
}

function isBinaryFile(fullPath: string, sizeBytes: number): boolean {
  const ext = path.extname(fullPath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return true;
  }
  const sampleLen = Math.min(sizeBytes, 8192);
  if (sampleLen === 0) return false;
  const buf = Buffer.allocUnsafe(sampleLen);
  const fd = fs.openSync(fullPath, 'r');
  try {
    const read = fs.readSync(fd, buf, 0, sampleLen, 0);
    return buf.subarray(0, read).includes(0);
  } finally {
    fs.closeSync(fd);
  }
}

export async function readFilePreview(
  cwd: string,
  allowedRoot: string,
  rel: string,
): Promise<{
  path: string;
  mimeType: string;
  isBinary: boolean;
  sizeBytes: number;
  content?: string;
}> {
  if (!rel || !rel.trim()) {
    throw new WorkspaceFileError('Missing rel file path', 400);
  }
  const { target, normalizedRel } = resolveWorkspaceTarget(cwd, allowedRoot, rel, true);

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(target);
  } catch {
    throw new WorkspaceFileError(`File not found: ${normalizedRel}`, 404);
  }
  if (!stat.isFile()) {
    throw new WorkspaceFileError(`Path is not a regular file: ${normalizedRel}`, 400);
  }

  const mimeType = inferMimeType(target);
  const isBinary = isBinaryFile(target, stat.size);

  if (isBinary) {
    return {
      path: normalizedRel,
      mimeType,
      isBinary: true,
      sizeBytes: stat.size,
    };
  }

  const bytesToRead = Math.min(stat.size, MAX_TEXT_PREVIEW_BYTES);
  const buf = Buffer.allocUnsafe(bytesToRead);
  const handle = await fs.promises.open(target, 'r');
  let content = '';
  try {
    const { bytesRead } = await handle.read(buf, 0, bytesToRead, 0);
    content = trimIncompleteUtf8Tail(buf.subarray(0, bytesRead)).toString('utf8');
  } finally {
    await handle.close();
  }

  return {
    path: normalizedRel,
    mimeType,
    isBinary: false,
    sizeBytes: stat.size,
    content,
  };
}

export async function resolveRawFile(
  cwd: string,
  allowedRoot: string,
  rel: string,
): Promise<{
  fullPath: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  filename: string;
}> {
  if (!rel || !rel.trim()) {
    throw new WorkspaceFileError('Missing rel file path', 400);
  }
  const { target, normalizedRel } = resolveWorkspaceTarget(cwd, allowedRoot, rel, true);

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(target);
  } catch {
    throw new WorkspaceFileError(`File not found: ${normalizedRel}`, 404);
  }
  if (!stat.isFile()) {
    throw new WorkspaceFileError(`Path is not a regular file: ${normalizedRel}`, 400);
  }

  return {
    fullPath: target,
    path: normalizedRel,
    mimeType: inferMimeType(target),
    sizeBytes: stat.size,
    filename: path.basename(target),
  };
}

function sanitizeUploadFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\0/g, '').trim() || 'upload.bin');
  const sanitized = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    return 'upload.bin';
  }
  return sanitized.slice(0, 120);
}

export async function saveUpload(
  cwd: string,
  allowedRoot: string,
  filename: string,
  mimeType: string,
  data: Buffer,
): Promise<AttachmentRef> {
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new WorkspaceFileError(
      `Upload exceeds maximum allowed size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB`,
      413,
    );
  }

  const resolvedCwd = resolveWorkspaceCwd(cwd, allowedRoot);
  const uploadsDir = path.join(resolvedCwd, '.pocket-deck-uploads');
  if (!isPathWithinRoot(uploadsDir, allowedRoot)) {
    throw new WorkspaceFileError('Upload directory outside allowed root', 403);
  }
  try {
    const existingUploads = await fs.promises.lstat(uploadsDir);
    if (existingUploads.isSymbolicLink()) {
      throw new WorkspaceFileError('Upload directory cannot be a symbolic link', 403);
    }
  } catch (err) {
    if (err instanceof WorkspaceFileError) throw err;
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      throw new WorkspaceFileError('Unable to inspect upload directory', 403);
    }
  }

  await fs.promises.mkdir(uploadsDir, { recursive: true, mode: 0o755 });

  const cleanName = sanitizeUploadFilename(filename);
  const storedName = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}_${cleanName}`;
  const destPath = path.join(uploadsDir, storedName);

  if (!isPathWithinRoot(destPath, uploadsDir) || !isPathWithinRoot(destPath, allowedRoot)) {
    throw new WorkspaceFileError('Access denied: invalid upload target path', 403);
  }

  await fs.promises.writeFile(destPath, data);

  return {
    name: cleanName,
    path: destPath,
    mimeType: mimeType?.trim() || inferMimeType(cleanName),
    sizeBytes: data.length,
  };
}
