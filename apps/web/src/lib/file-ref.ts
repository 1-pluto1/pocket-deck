export interface ParsedFileRef {
  path: string;
  line?: number;
  endLine?: number;
}

export interface ResolvedWorkspaceFile {
  cwd: string;
  rel: string;
}

function normalizePosixPath(raw: string): string {
  const collapsed = raw.replace(/\/+/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    return collapsed.slice(0, -1);
  }
  return collapsed;
}

/**
 * Parse a `data-pd-file-path` attribute (e.g. `/repo/src/app.ts:42-55`) or a
 * `file:///repo/src/app.ts#L42-L55` URI into a clean POSIX path and optional line range.
 */
export function parseFileRefTarget(raw: string): ParsedFileRef | null {
  let text = raw.trim();
  if (!text) return null;

  let line: number | undefined;
  let endLine: number | undefined;

  if (/^file:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      if (parsed.protocol !== 'file:') return null;
      if (parsed.hostname && parsed.hostname !== 'localhost') return null;
      let decoded = parsed.pathname;
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Keep raw pathname if percent-encoding is malformed
      }
      text = decoded;
      const hashMatch = /^#L(\d+)(?:-L?(\d+))?$/i.exec(parsed.hash);
      if (hashMatch?.[1]) {
        const start = Number.parseInt(hashMatch[1], 10);
        if (Number.isFinite(start) && start >= 1) {
          line = start;
          if (hashMatch[2]) {
            const end = Number.parseInt(hashMatch[2], 10);
            if (Number.isFinite(end) && end >= start) {
              endLine = end;
            }
          }
        }
      }
    } catch {
      return null;
    }
  } else {
    const colonRange = /:(\d+)(?:-(\d+))?$/.exec(text);
    if (colonRange?.[1]) {
      const start = Number.parseInt(colonRange[1], 10);
      if (Number.isFinite(start) && start >= 1) {
        line = start;
        if (colonRange[2]) {
          const end = Number.parseInt(colonRange[2], 10);
          if (Number.isFinite(end) && end >= start) {
            endLine = end;
          }
        }
        text = text.slice(0, colonRange.index);
      }
    }
  }

  // Strip control characters
  // eslint-disable-next-line no-control-regex
  const clean = normalizePosixPath(text.replace(/[\x00-\x1f\x7f]/g, '').trim());
  if (!clean || !clean.startsWith('/') || clean === '/') return null;

  const segments = clean.split('/');
  if (segments.some((seg) => seg === '..')) return null;

  return {
    path: clean,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

function splitRelativeToRoot(absFilePath: string, root: string): ResolvedWorkspaceFile | null {
  const normRoot = normalizePosixPath(root.trim());
  if (!normRoot || !normRoot.startsWith('/')) return null;
  if (normRoot === '/') {
    const rel = absFilePath.slice(1);
    return rel ? { cwd: '/', rel } : null;
  }
  const prefix = `${normRoot}/`;
  if (!absFilePath.startsWith(prefix)) return null;
  const rel = absFilePath.slice(prefix.length);
  if (!rel) return null;
  return { cwd: normRoot, rel };
}

/**
 * Resolve an absolute file path into a `{ cwd, rel }` pair suitable for
 * `GET /api/files/content?cwd=...&rel=...`. Prefers `preferredCwd`, then the
 * most specific known workspace root, and finally the file's parent directory.
 */
export function resolveWorkspaceFileTarget(
  absFilePath: string,
  options: {
    preferredCwd?: string;
    knownCwds?: Array<string | undefined>;
  } = {},
): ResolvedWorkspaceFile | null {
  const clean = normalizePosixPath(absFilePath.trim());
  if (!clean || !clean.startsWith('/') || clean === '/') return null;

  if (options.preferredCwd) {
    const direct = splitRelativeToRoot(clean, options.preferredCwd);
    if (direct) return direct;
  }

  const dedupedRoots = Array.from(
    new Set(
      (options.knownCwds ?? [])
        .map((c) => (c ? normalizePosixPath(c.trim()) : ''))
        .filter((c) => c.startsWith('/')),
    ),
  ).sort((a, b) => b.length - a.length);

  for (const root of dedupedRoots) {
    const matched = splitRelativeToRoot(clean, root);
    if (matched) return matched;
  }

  const lastSlash = clean.lastIndexOf('/');
  if (lastSlash < 0 || lastSlash === clean.length - 1) return null;
  const parentDir = lastSlash === 0 ? '/' : clean.slice(0, lastSlash);
  const rel = clean.slice(lastSlash + 1);
  if (!rel) return null;
  return { cwd: parentDir, rel };
}

export function getParentRelDir(rel: string): string {
  const trimmed = rel.replace(/^\/+|\/+$/g, '');
  const idx = trimmed.lastIndexOf('/');
  return idx > 0 ? trimmed.slice(0, idx) : '';
}
