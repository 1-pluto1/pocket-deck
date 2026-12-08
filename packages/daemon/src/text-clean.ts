/**
 * Shared text sanitization helpers to prevent garbled UTF-8 tails, raw ANSI
 * terminal escape leaks, and AGY compact-transcript truncation artifacts.
 */

/**
 * Trim any incomplete trailing multi-byte UTF-8 sequence caused by fixed-byte
 * reads (`fs.readSync`) so `.toString('utf8')` never emits a trailing U+FFFD.
 */
export function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  const len = buf.length;
  if (len === 0) return buf;

  // Walk back at most 3 continuation bytes (10xxxxxx) to locate the lead byte.
  let leadIdx = len - 1;
  let contCount = 0;
  while (leadIdx > 0 && contCount < 3 && (buf[leadIdx]! & 0xc0) === 0x80) {
    leadIdx -= 1;
    contCount += 1;
  }

  const lead = buf[leadIdx]!;
  // ASCII byte: completely valid tail
  if ((lead & 0x80) === 0) return buf;

  let expectedLen = 1;
  if ((lead & 0xe0) === 0xc0) expectedLen = 2;
  else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
  else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
  else return buf; // Stray continuation bytes — not a clean split boundary

  const actualLen = len - leadIdx;
  return actualLen < expectedLen ? buf.subarray(0, leadIdx) : buf;
}

/**
 * Strip ANSI / VT100 escape sequences (CSI, OSC, DCS/PM/APC, 2-byte ESC),
 * resolve `\r` progress-bar overwrites, and remove stray C0/DEL control bytes.
 */
export function stripTerminalEscapes(raw: string): string {
  if (!raw) return '';
  const stripped = raw
    // OSC sequences: ESC ] ... BEL or ST
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // DCS, SOS, PM, APC strings: ESC P/X/^/_ ... ST or BEL
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07|$)/g, '')
    // CSI sequences (colors, cursor movement, DEC private modes like ?2026h)
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    // Character set & 2-byte ESC sequences (e.g. ESC ( B, ESC =, ESC >)
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[()#%*+][0-9A-Za-z]|\x1b[@-Z\\-_]/g, '')
    // Any remaining stray ESC byte
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b/g, '')
    .replace(/\r\n/g, '\n');

  // Collapse carriage-return overwrites (e.g., spinner / progress bars) per line
  const resolvedLines = stripped.split('\n').map((line) => {
    if (!line.includes('\r')) return line;
    const segments = line.split('\r');
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      if (segments[i]!.length > 0) return segments[i]!;
    }
    return '';
  });

  // Strip stray C0/DEL control bytes while keeping \n and \t
  return (
    resolvedLines
      .join('\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
  );
}

const AGY_TRUNCATION_MARKER_RE =
  /(?:\r?\n)?(?:<\s*truncated\s+(\d+)\s+bytes\s*>?|truncated\s+(\d+)\s+bytes\s*>)(?:\r?\n)?/gi;

/**
 * Clean AGY compact-transcript truncation tags (`<truncated N bytes>` or sliced
 * `truncated N bytes>` fragments) either into a readable localized note or
 * stripped completely for single-line previews.
 */
export function cleanTruncationMarkers(
  text: string,
  mode: 'pretty' | 'strip' = 'pretty',
): string {
  if (!text) return '';
  if (!/truncated\s+\d+\s+bytes/i.test(text)) return text;
  if (mode === 'strip') {
    return text.replace(AGY_TRUNCATION_MARKER_RE, ' ');
  }
  return text.replace(AGY_TRUNCATION_MARKER_RE, (_m, a: string | undefined, b: string | undefined) => {
    const bytes = a || b || '';
    return `\n…（已省略 ${bytes} 字节）…\n`;
  });
}

export function hasAgyTruncationMarker(text: string | undefined): boolean {
  return Boolean(text && /<?\s*truncated\s+\d+\s+bytes\s*>?/i.test(text));
}
