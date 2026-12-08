export interface ParsedDiffRow {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx';
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

export interface PreviewFile {
  rel: string;
  mimeType: string;
  isBinary: boolean;
  sizeBytes: number;
  content?: string;
  rawUrl: string;
  focusLine?: number;
  focusEndLine?: number;
  focusSeq?: number;
}

export const CODE_FONT_KEY = 'pocketdeck.codeFontSize.v2';
export const CODE_WRAP_KEY = 'pocketdeck.codeWrap.v3';
export const INITIAL_LINE_LIMIT = 400;
export const PROSE_DOC_RE = /\.(md|markdown|txt|rst|adoc|org|tex)$/i;

export function loadCodeFontSize(): number {
  try {
    const raw = Number(window.localStorage.getItem(CODE_FONT_KEY));
    if (Number.isFinite(raw) && raw >= 11 && raw <= 17) return raw;
  } catch {
    // ignore
  }
  return typeof window !== 'undefined' && window.innerWidth < 430 ? 12 : 13;
}

export function saveCodeFontSize(size: number): void {
  try {
    window.localStorage.setItem(CODE_FONT_KEY, String(size));
  } catch {
    // ignore
  }
}

export function loadCodeWrap(): boolean {
  try {
    return window.localStorage.getItem(CODE_WRAP_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveCodeWrap(wrap: boolean): void {
  try {
    window.localStorage.setItem(CODE_WRAP_KEY, wrap ? '1' : '0');
  } catch {
    // ignore
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseUnifiedDiff(diff: string): ParsedDiffRow[] {
  const rows: ParsedDiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;

  for (const line of diff.split('\n')) {
    if (
      line.startsWith('diff ') ||
      line.startsWith('index ') ||
      line.startsWith('+++') ||
      line.startsWith('---')
    ) {
      rows.push({ kind: 'meta', oldNo: null, newNo: null, text: line });
      continue;
    }
    if (line.startsWith('@@')) {
      const m = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      if (m) {
        oldLine = Number.parseInt(m[1]!, 10);
        newLine = Number.parseInt(m[2]!, 10);
      }
      rows.push({ kind: 'hunk', oldNo: null, newNo: null, text: line });
      continue;
    }
    if (line.startsWith('+')) {
      rows.push({ kind: 'add', oldNo: null, newNo: newLine || null, text: line });
      if (newLine > 0) newLine += 1;
      continue;
    }
    if (line.startsWith('-')) {
      rows.push({ kind: 'del', oldNo: oldLine || null, newNo: null, text: line });
      if (oldLine > 0) oldLine += 1;
      continue;
    }
    rows.push({
      kind: 'ctx',
      oldNo: oldLine > 0 ? oldLine : null,
      newNo: newLine > 0 ? newLine : null,
      text: line,
    });
    if (oldLine > 0) oldLine += 1;
    if (newLine > 0) newLine += 1;
  }

  return rows;
}
