/**
 * Pure path formatting, workspace suggestion ranking, and browse-path utilities
 * for the mobile-first DirectoryPicker.
 */

const RECENT_WORKSPACES_KEY = 'pd_recent_workspaces_v1';
const MAX_RECENT_WORKSPACES = 12;

export interface WorkspaceSuggestion {
  path: string;
  name: string;
  shortPath: string;
  parentPath: string;
  isCurrent: boolean;
  isRecent: boolean;
  activeAgents: number;
}

export function normalizeDirPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '/') return '/';
  return trimmed.replace(/\/+$/, '');
}

export function shortenPathForDisplay(fullPath: string): string {
  const clean = normalizeDirPath(fullPath);
  if (!clean) return '';
  return clean.replace(/^\/(?:home|Users)\/[^/]+/, '~');
}

export function getPathBasename(fullPath: string): string {
  const clean = normalizeDirPath(fullPath);
  if (!clean) return '';
  if (clean === '/' || clean === '~') return clean;
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

export function getParentDisplayPath(fullPath: string): string {
  const short = shortenPathForDisplay(fullPath);
  if (!short || short === '/' || short === '~') return short;
  const idx = short.lastIndexOf('/');
  if (idx <= 0) return short.startsWith('/') ? '/' : short;
  return short.slice(0, idx);
}

export function computeRelativeBrowsePath(root: string, target: string): string {
  const cleanRoot = normalizeDirPath(root);
  const cleanTarget = normalizeDirPath(target);
  if (!cleanRoot || !cleanTarget || cleanTarget === cleanRoot) return '';
  const prefix = cleanRoot === '/' ? '/' : `${cleanRoot}/`;
  if (cleanTarget.startsWith(prefix)) {
    return cleanTarget.slice(prefix.length);
  }
  return '';
}

export function joinBrowsePath(root: string, rel: string): string {
  const cleanRoot = normalizeDirPath(root);
  const cleanRel = rel.trim().replace(/^\/+|\/+$/g, '');
  if (!cleanRel) return cleanRoot;
  if (!cleanRoot) return cleanRel;
  return cleanRoot === '/' ? `/${cleanRel}` : `${cleanRoot}/${cleanRel}`;
}

export function buildWorkspaceSuggestions(input: {
  activeCwd?: string;
  defaultCwd?: string;
  workspaces?: string[];
  agentCwds?: string[];
  recentCwds?: string[];
}): WorkspaceSuggestion[] {
  const activeNorm = normalizeDirPath(input.activeCwd ?? '');
  const recentSet = new Set((input.recentCwds ?? []).map(normalizeDirPath).filter(Boolean));
  const agentCounts = new Map<string, number>();
  for (const cwd of input.agentCwds ?? []) {
    const norm = normalizeDirPath(cwd);
    if (!norm) continue;
    agentCounts.set(norm, (agentCounts.get(norm) ?? 0) + 1);
  }

  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string) => {
    const norm = normalizeDirPath(raw ?? '');
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    ordered.push(norm);
  };

  add(input.activeCwd);
  for (const cwd of input.recentCwds ?? []) add(cwd);
  for (const cwd of input.agentCwds ?? []) add(cwd);
  add(input.defaultCwd);
  for (const cwd of input.workspaces ?? []) add(cwd);

  const items: WorkspaceSuggestion[] = ordered.map((dirPath) => ({
    path: dirPath,
    name: getPathBasename(dirPath),
    shortPath: shortenPathForDisplay(dirPath),
    parentPath: getParentDisplayPath(dirPath),
    isCurrent: Boolean(activeNorm && dirPath === activeNorm),
    isRecent: recentSet.has(dirPath),
    activeAgents: agentCounts.get(dirPath) ?? 0,
  }));

  // Rank: active current workspace -> directories with live agents -> recent -> rest
  items.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (a.activeAgents > 0 !== b.activeAgents > 0) return a.activeAgents > 0 ? -1 : 1;
    if (a.isRecent !== b.isRecent) return a.isRecent ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return items;
}

export interface WorkspaceTreeNode {
  item: WorkspaceSuggestion;
  label: string;
  depth: number;
  children: WorkspaceTreeNode[];
  descendantCount: number;
}

export function getPinnedWorkspaceSuggestions(
  suggestions: WorkspaceSuggestion[],
  limit = 5,
): WorkspaceSuggestion[] {
  const priority = suggestions.filter((item) => item.isCurrent || item.activeAgents > 0);
  const recent = suggestions.filter((item) => !item.isCurrent && item.activeAgents === 0 && item.isRecent);
  const remaining = Math.max(0, limit - priority.length);
  return [...priority, ...recent.slice(0, remaining)];
}

function findNearestAncestorPath(dirPath: string, pathSet: Set<string>): string | null {
  let cur = dirPath;
  while (true) {
    const idx = cur.lastIndexOf('/');
    if (idx < 0) return null;
    const parent = idx === 0 ? '/' : cur.slice(0, idx);
    if (parent === cur) return null;
    if (pathSet.has(parent)) return parent;
    if (parent === '/') return null;
    cur = parent;
  }
}

export function buildWorkspaceTree(suggestions: WorkspaceSuggestion[]): WorkspaceTreeNode[] {
  const byPath = new Map<string, WorkspaceSuggestion>();
  for (const item of suggestions) {
    const norm = normalizeDirPath(item.path);
    if (!norm || byPath.has(norm)) continue;
    byPath.set(norm, { ...item, path: norm });
  }

  const pathSet = new Set(byPath.keys());
  const childrenByParent = new Map<string | null, WorkspaceSuggestion[]>();

  for (const item of byPath.values()) {
    const parentPath = findNearestAncestorPath(item.path, pathSet);
    const list = childrenByParent.get(parentPath);
    if (list) {
      list.push(item);
    } else {
      childrenByParent.set(parentPath, [item]);
    }
  }

  const buildNodes = (parentPath: string | null, depth: number): WorkspaceTreeNode[] => {
    const rawChildren = childrenByParent.get(parentPath) ?? [];
    const prefix = parentPath === null ? '' : parentPath === '/' ? '/' : `${parentPath}/`;

    const built = rawChildren.map((item) => {
      const label =
        parentPath !== null && item.path.startsWith(prefix)
          ? item.path.slice(prefix.length) || item.name
          : item.name;
      const children = buildNodes(item.path, depth + 1);
      const descendantCount = children.reduce((sum, child) => sum + 1 + child.descendantCount, 0);
      return {
        item,
        label,
        depth,
        children,
        descendantCount,
      };
    });

    built.sort(
      (a, b) =>
        Number(b.children.length > 0) - Number(a.children.length > 0) || a.label.localeCompare(b.label),
    );
    return built;
  };

  return buildNodes(null, 0);
}

export function getDefaultExpandedTreePaths(nodes: WorkspaceTreeNode[], selectedPath?: string): Set<string> {
  const expanded = new Set<string>();
  const target = normalizeDirPath(selectedPath ?? '');

  const walk = (node: WorkspaceTreeNode): boolean => {
    if (node.depth === 0 && node.children.length > 0) {
      expanded.add(node.item.path);
    }
    let containsTarget = Boolean(target && node.item.path === target);
    for (const child of node.children) {
      if (walk(child)) {
        containsTarget = true;
        if (node.children.length > 0) {
          expanded.add(node.item.path);
        }
      }
    }
    return containsTarget;
  };

  for (const root of nodes) {
    walk(root);
  }
  return expanded;
}

export function collectWorkspaceBranchPaths(nodes: WorkspaceTreeNode[], minDepth = 1): string[] {
  const branches: string[] = [];
  const walk = (node: WorkspaceTreeNode) => {
    if (node.children.length > 0 && node.depth >= minDepth) {
      branches.push(node.item.path);
    }
    for (const child of node.children) {
      walk(child);
    }
  };
  for (const root of nodes) {
    walk(root);
  }
  return branches;
}

export function filterWorkspaceTree(
  nodes: WorkspaceTreeNode[],
  query: string,
): { nodes: WorkspaceTreeNode[]; autoExpandPaths: Set<string> } {
  const q = query.trim().toLowerCase();
  const autoExpandPaths = new Set<string>();
  if (!q) return { nodes, autoExpandPaths };

  const matchesNode = (node: WorkspaceTreeNode): boolean =>
    node.label.toLowerCase().includes(q) ||
    node.item.name.toLowerCase().includes(q) ||
    node.item.shortPath.toLowerCase().includes(q) ||
    node.item.path.toLowerCase().includes(q);

  const filterList = (list: WorkspaceTreeNode[]): WorkspaceTreeNode[] => {
    const out: WorkspaceTreeNode[] = [];
    for (const node of list) {
      const selfMatches = matchesNode(node);
      const filteredChildren = filterList(node.children);
      if (filteredChildren.length > 0) {
        autoExpandPaths.add(node.item.path);
      }
      if (selfMatches || filteredChildren.length > 0) {
        out.push({
          ...node,
          children: filteredChildren,
          descendantCount: filteredChildren.reduce((sum, child) => sum + 1 + child.descendantCount, 0),
        });
      }
    }
    return out;
  };

  return { nodes: filterList(nodes), autoExpandPaths };
}

export function loadRecentWorkspaces(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_WORKSPACES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((x): x is string => typeof x === 'string')
        .map(normalizeDirPath)
        .filter(Boolean)
        .slice(0, MAX_RECENT_WORKSPACES);
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

export function recordRecentWorkspace(dirPath: string): string[] {
  const norm = normalizeDirPath(dirPath);
  const existing = loadRecentWorkspaces();
  if (!norm) return existing;
  const next = [norm, ...existing.filter((p) => p !== norm)].slice(0, MAX_RECENT_WORKSPACES);
  try {
    window.localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function removeRecentWorkspace(dirPath: string): string[] {
  const norm = normalizeDirPath(dirPath);
  const existing = loadRecentWorkspaces();
  if (!norm) return existing;
  const next = existing.filter((p) => p !== norm);
  if (next.length !== existing.length) {
    try {
      window.localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export interface WorkspaceValidationContext {
  defaultCwd?: string;
  allowedRoot?: string;
  workspaces?: string[];
  agentCwds?: string[];
}

/**
 * Detects cached/persisted workspace paths that can no longer exist on the host
 * (e.g., directories moved into `oss/` or `research/`, deleted, or outside `allowedRoot`).
 */
export function isStaleWorkspacePath(dirPath: string, ctx: WorkspaceValidationContext): boolean {
  const target = normalizeDirPath(dirPath);
  if (!target) return false;

  const known = new Set<string>();
  const root = normalizeDirPath(ctx.defaultCwd ?? '');
  const allowed = normalizeDirPath(ctx.allowedRoot ?? '');
  if (root) known.add(root);
  for (const w of ctx.workspaces ?? []) {
    const n = normalizeDirPath(w);
    if (n) known.add(n);
  }
  for (const a of ctx.agentCwds ?? []) {
    const n = normalizeDirPath(a);
    if (n) known.add(n);
  }

  if (known.has(target)) return false;

  if (allowed) {
    const allowedPrefix = allowed === '/' ? '/' : `${allowed}/`;
    if (target !== allowed && !target.startsWith(allowedPrefix)) {
      return true;
    }
  }

  // `discoverWorkspaces` enumerates every existing top-level non-hidden directory directly under `defaultCwd`.
  // If a saved path sits directly under `defaultCwd` (or under a top-level folder missing from `workspaces`),
  // we know it was moved or removed.
  if (root && (ctx.workspaces?.length ?? 0) > 0) {
    const rootPrefix = root === '/' ? '/' : `${root}/`;
    if (target.startsWith(rootPrefix)) {
      const rel = target.slice(rootPrefix.length);
      const topSegment = rel.split('/')[0];
      if (topSegment && !topSegment.startsWith('.')) {
        const topPath = root === '/' ? `/${topSegment}` : `${root}/${topSegment}`;
        if (!known.has(topPath)) {
          return true;
        }
      }
    }
  }

  return false;
}

export function pruneStaleRecentWorkspaces(ctx: WorkspaceValidationContext): string[] {
  const existing = loadRecentWorkspaces();
  const next = existing.filter((p) => !isStaleWorkspacePath(p, ctx));
  if (next.length !== existing.length) {
    try {
      window.localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}
