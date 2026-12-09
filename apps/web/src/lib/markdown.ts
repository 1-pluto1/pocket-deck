import katex from 'katex';

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if ((trimmed.startsWith('/') && !trimmed.startsWith('//')) || trimmed.startsWith('#')) {
    return escapeHtml(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return escapeHtml(parsed.toString());
    }
  } catch {
    return null;
  }
  return null;
}

function extractSafeFileRef(rawUrl: string): { path: string; lineSuffix: string } | null {
  const trimmed = rawUrl.trim();
  if (!/^file:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'file:') return null;
    if (parsed.hostname && parsed.hostname !== 'localhost') return null;
    let decoded = parsed.pathname;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep raw pathname if percent-encoding is malformed
    }
    // Strip control chars cleanly
    // eslint-disable-next-line no-control-regex
    const cleanPath = decoded.replace(/[\x00-\x1f\x7f]/g, '').trim();
    if (!cleanPath || !cleanPath.startsWith('/')) return null;
    const hashMatch = /^#(L\d+(?:-L?\d+)?)$/i.exec(parsed.hash);
    const lineSuffix = hashMatch?.[1] ? `:${hashMatch[1].replace(/^L/i, '').replace(/-L/i, '-')}` : '';
    return { path: cleanPath, lineSuffix };
  } catch {
    return null;
  }
}

function renderInlineCode(code: string): string {
  const isToken = !/\s/.test(code) && code.length <= 48;
  const cls = isToken ? 'pd-inline-code pd-inline-token' : 'pd-inline-code';
  return `<code class="${cls}">${escapeHtml(code)}</code>`;
}

// CJK Unified Ideographs + CJK symbols & fullwidth punctuation
const CJK_CHAR_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

// Common currency/prose words that must not follow a leading currency figure
const CURRENCY_PROSE_WORD_RE =
  /(?:^|\s|[,/])(?:USD|CNY|RMB|EUR|GBP|JPY|HKD|CAD|AUD|dollars?|bucks?|cents?|to|and|or|per|for|of|in|at|on|from|with|off|each|only|plus|about|approx|total|cost|costs|price|spent|saved|paid|mo|yr|hr|day|week|month|year)\b/i;

function isEscapedAt(str: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && str[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findUnescapedToken(str: string, token: string, fromIndex = 0): number {
  let pos = fromIndex;
  while (pos < str.length) {
    const idx = str.indexOf(token, pos);
    if (idx === -1) return -1;
    if (!isEscapedAt(str, idx)) return idx;
    pos = idx + 1;
  }
  return -1;
}

function stripLatexTextGroups(expr: string): string {
  return expr
    .replace(
      /\\(?:text|mathrm|mathbf|mathit|mathsf|mathtt|operatorname|mbox|hbox|substack)\s*\{[^{}]*\}/g,
      ' ',
    )
    .replace(/[_^]\{[^{}]*\}/g, ' ');
}

function renderKatex(expr: string, displayMode: boolean): string {
  return katex.renderToString(expr.trim(), {
    displayMode,
    throwOnError: false,
    strict: 'ignore',
    trust: false,
    output: 'htmlAndMathml',
  });
}

function renderBlockMath(expr: string, inlineContainer = false): string {
  const rendered = renderKatex(expr, true);
  const tag = inlineContainer ? 'span' : 'div';
  return `<${tag} class="pd-math-block">${rendered}</${tag}>`;
}

function renderInlineMath(expr: string): string {
  return `<span class="pd-math-inline">${renderKatex(expr, false)}</span>`;
}

function isValidInlineDollarMath(inner: string, prevChar: string, afterClose: string): boolean {
  // Pandoc/GFM inline math rules: non-empty, single-line, no null placeholders, no edge whitespace
  if (!inner || inner.includes('\n') || inner.includes('\u0000')) return false;
  if (/^\s|\s$/.test(inner)) return false;

  const nextChar = afterClose[0] ?? '';

  // Closing `$` must NOT be followed by a digit (protects `$12 and $20`, `价格$12和$20`, `花费$12.40和$3.20`)
  if (nextChar && /\d/.test(nextChar)) return false;

  // Protect ASCII identifier sandwiches & shell variables (`Outer$Inner$Leaf`, `$PATH:$HOME`, `${a}/${b}`)
  if (prevChar && /[A-Za-z0-9]/.test(prevChar) && nextChar && /[A-Za-z0-9]/.test(nextChar)) {
    return false;
  }
  if (nextChar === '{') return false;
  if (nextChar && /[A-Za-z_]/.test(nextChar)) {
    if (!/^(?:th|st|nd|rd|s)(?![A-Za-z0-9_])/.test(afterClose)) {
      return false;
    }
    if (/[:,/;]$/.test(inner)) return false;
  }

  // Reject raw CJK characters/punctuation outside LaTeX text or script groups
  // (protects `预算$100，参数$\alpha$`, `环境变量$PATH和参数$\ell$`, `价格$12和$20`)
  const withoutLatexText = stripLatexTextGroups(inner);
  if (CJK_CHAR_RE.test(withoutLatexText)) return false;

  // Reject bare trailing separators with no math operator/command (e.g. `$PATH,$\ell$`, `$HOME/$\ell$`)
  if (/[:,/;]$/.test(inner) && !/[\\=<>^_+\-*]/.test(inner)) {
    return false;
  }

  // Strict currency-prose protection when candidate starts with a digit
  if (/^\d/.test(inner)) {
    // Standalone numbers like `$0$`, `$1$`, `$3.14$` are valid math
    if (/^\d+(?:\.\d+)?$/.test(inner)) return true;
    // Reject trailing currency/range punctuation (e.g. `$12.40,`, `$5-`, `$50/mo,`)
    if (/[,;:/-]$/.test(inner)) return false;

    const afterLeadingNum = withoutLatexText.replace(/^\d+(?:[.,]\d+)*/, '');
    if (CURRENCY_PROSE_WORD_RE.test(afterLeadingNum)) return false;

    // Leading number followed by space + multi-letter prose word without math operators/commands
    if (/^\s+[A-Za-z]{2,}/.test(afterLeadingNum) && !/[\\=<>^_+\-*/]/.test(withoutLatexText)) {
      return false;
    }
    // Leading number glued to 3+ letter currency/unit code without math operators/commands (e.g. `$10USD`)
    if (/^[A-Za-z]{3,}/.test(afterLeadingNum) && !/[\\=<>^_+\-*/]/.test(withoutLatexText)) {
      return false;
    }
  }

  return true;
}

function matchInlineMathAt(
  raw: string,
  index: number,
): { end: number; expr: string; display: boolean } | null {
  const ch = raw[index];
  if (ch === '$' && !isEscapedAt(raw, index)) {
    // Inline display math `$$ ... $$` (e.g. inside table cells, list items, or mid-paragraph)
    if (raw[index + 1] === '$') {
      const closeIdx = findUnescapedToken(raw, '$$', index + 2);
      if (closeIdx !== -1) {
        const inner = raw.slice(index + 2, closeIdx);
        if (inner.trim().length > 0 && !inner.includes('\u0000')) {
          return { end: closeIdx + 2, expr: inner, display: true };
        }
      }
      return null;
    }

    // Single-dollar inline math `$ ... $`
    if (index > 0 && raw[index - 1] === '$') return null;
    const closeIdx = findUnescapedToken(raw, '$', index + 1);
    if (closeIdx !== -1 && raw[closeIdx + 1] !== '$') {
      const inner = raw.slice(index + 1, closeIdx);
      const prevChar = index > 0 ? (raw[index - 1] ?? '') : '';
      const afterClose = raw.slice(closeIdx + 1);
      if (isValidInlineDollarMath(inner, prevChar, afterClose)) {
        return { end: closeIdx + 1, expr: inner, display: false };
      }
    }
    return null;
  }

  if (ch === '\\' && !isEscapedAt(raw, index)) {
    const next = raw[index + 1];
    if (next === '(') {
      const closeIdx = findUnescapedToken(raw, '\\)', index + 2);
      if (closeIdx !== -1) {
        const inner = raw.slice(index + 2, closeIdx);
        if (inner.trim().length > 0 && !inner.includes('\u0000')) {
          return { end: closeIdx + 2, expr: inner, display: false };
        }
      }
      return null;
    }
    if (next === '[') {
      const closeIdx = findUnescapedToken(raw, '\\]', index + 2);
      if (closeIdx !== -1) {
        const inner = raw.slice(index + 2, closeIdx);
        if (inner.trim().length > 0 && !inner.includes('\u0000')) {
          return { end: closeIdx + 2, expr: inner, display: true };
        }
      }
      return null;
    }
  }

  return null;
}

function extractInlineMath(raw: string): { text: string; mathSpans: string[] } {
  const mathSpans: string[] = [];
  let out = '';
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i]!;

    // Escaped dollar `\$` renders as literal `$` and never opens/closes math
    if (ch === '\\' && raw[i + 1] === '$' && !isEscapedAt(raw, i)) {
      out += '$';
      i += 2;
      continue;
    }

    if (ch === '$' || ch === '\\') {
      const match = matchInlineMathAt(raw, i);
      if (match) {
        const idx = mathSpans.length;
        mathSpans.push(match.display ? renderBlockMath(match.expr, true) : renderInlineMath(match.expr));
        out += `\u0000INLINE_MATH_${idx}\u0000`;
        i = match.end;
        continue;
      }
      // Advance past unmatched `$$` as a pair so the second `$` cannot act as an inline opener
      if (ch === '$' && raw[i + 1] === '$' && !isEscapedAt(raw, i)) {
        out += '$$';
        i += 2;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return { text: out, mathSpans };
}

function extractBlockMath(text: string): { text: string; mathBlocks: string[] } {
  const mathBlocks: string[] = [];
  const lines = text.split('\n');
  const outLines: string[] = [];
  let i = 0;

  const pushBlock = (expr: string) => {
    const idx = mathBlocks.length;
    mathBlocks.push(renderBlockMath(expr, false));
    outLines.push('');
    outLines.push(`\u0000MATH_BLOCK_${idx}\u0000`);
    outLines.push('');
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    // 1. Standalone or multi-line `$$ ... $$`
    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2);
      if (rest.length >= 2 && rest.endsWith('$$') && !isEscapedAt(rest, rest.length - 2)) {
        const inner = rest.slice(0, -2);
        if (inner.trim().length > 0 && !inner.includes('\u0000') && findUnescapedToken(inner, '$$') === -1) {
          pushBlock(inner);
          i += 1;
          continue;
        }
      }

      if (!rest.includes('\u0000') && findUnescapedToken(rest, '$$') === -1) {
        const collected: string[] = [];
        if (rest.trim().length > 0) collected.push(rest);
        let j = i + 1;
        let closed = false;
        while (j < lines.length) {
          const cur = lines[j] ?? '';
          const curTrim = cur.trim();
          if (/^\u0000CODE_BLOCK_\d+\u0000$/.test(curTrim)) break;
          if (curTrim.endsWith('$$') && !isEscapedAt(curTrim, curTrim.length - 2)) {
            const beforeClose = curTrim.slice(0, -2);
            if (beforeClose.trim().length > 0) collected.push(beforeClose);
            closed = true;
            break;
          }
          collected.push(cur);
          j += 1;
        }
        const expr = collected.join('\n').trim();
        if (closed && expr.length > 0) {
          pushBlock(expr);
          i = j + 1;
          continue;
        }
      }
    }

    // 2. Standalone or multi-line `\[ ... \]`
    if (trimmed.startsWith('\\[')) {
      const rest = trimmed.slice(2);
      if (rest.length >= 2 && rest.endsWith('\\]') && !isEscapedAt(rest, rest.length - 2)) {
        const inner = rest.slice(0, -2);
        if (inner.trim().length > 0 && !inner.includes('\u0000') && findUnescapedToken(inner, '\\]') === -1) {
          pushBlock(inner);
          i += 1;
          continue;
        }
      }

      if (!rest.includes('\u0000') && findUnescapedToken(rest, '\\]') === -1) {
        const collected: string[] = [];
        if (rest.trim().length > 0) collected.push(rest);
        let j = i + 1;
        let closed = false;
        while (j < lines.length) {
          const cur = lines[j] ?? '';
          const curTrim = cur.trim();
          if (/^\u0000CODE_BLOCK_\d+\u0000$/.test(curTrim)) break;
          if (curTrim.endsWith('\\]') && !isEscapedAt(curTrim, curTrim.length - 2)) {
            const beforeClose = curTrim.slice(0, -2);
            if (beforeClose.trim().length > 0) collected.push(beforeClose);
            closed = true;
            break;
          }
          collected.push(cur);
          j += 1;
        }
        const expr = collected.join('\n').trim();
        if (closed && expr.length > 0) {
          pushBlock(expr);
          i = j + 1;
          continue;
        }
      }
    }

    outLines.push(line);
    i += 1;
  }

  return { text: outLines.join('\n'), mathBlocks };
}

function renderFileRefChip(labelHtml: string, fileRef: { path: string; lineSuffix: string }): string {
  const copyTarget = escapeHtml(`${fileRef.path}${fileRef.lineSuffix}`);
  return `<button type="button" class="pd-file-ref" data-pd-file-path="${copyTarget}" title="${copyTarget}"><span class="pd-file-dot" aria-hidden="true"></span><span class="pd-file-label">${labelHtml}</span></button>`;
}

const PLAIN_TECH_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{1,80}$/;

/**
 * Detect compact artifact/ID lists separated by ` · ` (either file:// links,
 * inline backtick tokens, or 3+ plain technical filenames/IDs like
 * `一手结果：overnight_phase4_mcnemar_ALL4.json · P041_v17 · P046_v1`)
 * and render them as a tidy flex-wrap chip strip instead of jagged text.
 */
function formatChipListLine(raw: string): string | null {
  if (!raw.includes('·')) return null;

  let prefixRaw = '';
  let bodyRaw = raw.trim();
  const prefixMatch = /^([^·\n`[\]]{1,24}[：:])\s*(.+)$/.exec(bodyRaw);
  if (prefixMatch?.[1] && prefixMatch[2]) {
    prefixRaw = prefixMatch[1].trim();
    bodyRaw = prefixMatch[2].trim();
  }

  const parts = bodyRaw
    .split(/\s*·\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;

  const chipHtmls: string[] = [];
  let structuredCount = 0;
  let plainTechCount = 0;
  let hasUnderscoreOrDot = false;

  for (const part of parts) {
    // 1. Markdown file:// link: [label](file:///...) or [`label`](file:///...)
    const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (linkMatch?.[1] && linkMatch[2]) {
      const cleanLabel = linkMatch[1].replace(/^`([^`\n]+)`$/, '$1');
      const fileRef = extractSafeFileRef(linkMatch[2]);
      if (fileRef) {
        structuredCount += 1;
        chipHtmls.push(renderFileRefChip(escapeHtml(cleanLabel), fileRef));
        continue;
      }
      const safeUrl = sanitizeHref(linkMatch[2]);
      if (safeUrl) {
        structuredCount += 1;
        chipHtmls.push(
          `<a class="pd-file-ref" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleanLabel)}</a>`,
        );
        continue;
      }
      return null;
    }

    // 2. Inline code span: `token`
    const codeMatch = /^`([^`\n]+)`$/.exec(part);
    if (codeMatch?.[1]) {
      structuredCount += 1;
      chipHtmls.push(renderInlineCode(codeMatch[1]));
      continue;
    }

    // 3. Plain technical identifier/filename token (e.g. foo_bar.json, P041_v17)
    if (PLAIN_TECH_TOKEN_RE.test(part)) {
      plainTechCount += 1;
      if (part.includes('_') || part.includes('.')) {
        hasUnderscoreOrDot = true;
      }
      chipHtmls.push(renderInlineCode(part));
      continue;
    }

    return null;
  }

  // Accept either: all structured chips (2+), mixed structured + plain tech (2+),
  // or 3+ plain technical tokens with at least one filename/underscored ID.
  const isValid =
    structuredCount >= 2 ||
    (structuredCount >= 1 && structuredCount + plainTechCount >= 2 && hasUnderscoreOrDot) ||
    (plainTechCount >= 3 && hasUnderscoreOrDot);

  if (!isValid) return null;

  const prefixHtml = prefixRaw ? `<span class="pd-chip-prefix">${formatInline(prefixRaw)}</span>` : '';
  return `<span class="pd-chip-line">${prefixHtml}<span class="pd-chip-row">${chipHtmls.join('')}</span></span>`;
}

function formatInline(raw: string): string {
  const chipLine = formatChipListLine(raw);
  if (chipLine) return chipLine;

  const codeSpans: string[] = [];
  const linkPlaceholders: string[] = [];
  let working = raw.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(renderInlineCode(code));
    return `\u0000INLINE_CODE_${idx}\u0000`;
  });

  // Extract inline LaTeX math AFTER inline code spans and BEFORE HTML escaping / emphasis
  const extractedMath = extractInlineMath(working);
  working = extractedMath.text;
  const mathSpans = extractedMath.mathSpans;

  working = escapeHtml(working);

  // Links: [label](url) — protect generated tags from bold/italic regexes
  working = working.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const unescapedUrl = url.replace(/&amp;/g, '&');
    const fileRef = extractSafeFileRef(unescapedUrl);
    if (fileRef) {
      const idx = linkPlaceholders.length;
      linkPlaceholders.push(renderFileRefChip(label, fileRef));
      return `\u0000INLINE_LINK_${idx}\u0000`;
    }
    const safeUrl = sanitizeHref(unescapedUrl);
    if (!safeUrl) return label;
    const idx = linkPlaceholders.length;
    linkPlaceholders.push(`<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    return `\u0000INLINE_LINK_${idx}\u0000`;
  });

  // Bold, italic, strikethrough (preserve intraword underscores like __init__ / foo_bar_baz)
  working = working.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  working = working.replace(/\*\*((?:(?!\*\*)[^\n])+?)\*\*/g, '<strong>$1</strong>');
  working = working.replace(/(^|[^\w])__([^_\n]+?)__(?=[^\w]|$)/g, '$1<strong>$2</strong>');
  working = working.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  working = working.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  // Safe, strictly attribute-free inline HTML tags commonly emitted in Markdown tables & prose
  working = working.replace(/&lt;br\s*\/?&gt;/gi, '<br />');
  working = working.replace(
    /&lt;(sup|sub|kbd|mark)&gt;((?:(?!&lt;\/?\1&gt;)[^\n]){1,120})&lt;\/\1&gt;/gi,
    (_m, tag: string, inner: string) => `<${tag.toLowerCase()}>${inner}</${tag.toLowerCase()}>`,
  );
  working = working.replace(
    /&lt;(b|strong)&gt;((?:(?!&lt;\/?\1&gt;)[^\n]){1,240})&lt;\/\1&gt;/gi,
    '<strong>$2</strong>',
  );
  working = working.replace(/&lt;(i|em)&gt;((?:(?!&lt;\/?\1&gt;)[^\n]){1,240})&lt;\/\1&gt;/gi, '<em>$2</em>');
  working = working.replace(
    /&lt;(del|s)&gt;((?:(?!&lt;\/?\1&gt;)[^\n]){1,240})&lt;\/\1&gt;/gi,
    '<del>$2</del>',
  );
  working = working.replace(
    /&lt;code&gt;((?:(?!&lt;\/?code&gt;)[^\n]){1,240})&lt;\/code&gt;/gi,
    '<code class="pd-inline-code">$1</code>',
  );

  // Restore links before inline math/code so placeholders inside link labels expand cleanly
  working = working.replace(/\u0000INLINE_LINK_(\d+)\u0000/g, (_m, idxStr: string) => {
    return linkPlaceholders[Number(idxStr)] ?? '';
  });

  // Restore inline math
  working = working.replace(/\u0000INLINE_MATH_(\d+)\u0000/g, (_m, idxStr: string) => {
    return mathSpans[Number(idxStr)] ?? '';
  });

  // Restore inline code
  working = working.replace(/\u0000INLINE_CODE_(\d+)\u0000/g, (_m, idxStr: string) => {
    return codeSpans[Number(idxStr)] ?? '';
  });

  return working;
}

function renderCodeBlock(lang: string, code: string): string {
  const cleanLang = escapeHtml(lang.trim() || 'code');
  const escapedCode = escapeHtml(code.replace(/\n$/, ''));
  return [
    '<div class="pd-code-block">',
    `<div class="pd-code-header"><span>${cleanLang}</span><button type="button" class="pd-copy-btn" data-pd-copy="1">复制</button></div>`,
    `<pre><code>${escapedCode}</code></pre>`,
    '</div>',
  ].join('');
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (!inCode && (ch === '$' || ch === '\\')) {
      const mathMatch = matchInlineMathAt(trimmed, i);
      if (mathMatch) {
        const span = trimmed.slice(i, mathMatch.end);
        if (!/\s\|\s/.test(span)) {
          cur += span;
          i = mathMatch.end - 1;
          continue;
        }
      }
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(separatorLine: string): Array<'left' | 'center' | 'right' | null> {
  return splitTableRow(separatorLine).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

interface ParsedListMarker {
  kind: 'ol' | 'ul';
  indent: number;
  num: number | null;
  content: string;
}

function measureIndent(raw: string): number {
  let count = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === ' ') count += 1;
    else if (ch === '\t') count += 2;
    else break;
  }
  return count;
}

function matchListMarker(line: string): ParsedListMarker | null {
  const ol = /^([ \t]*)(\d+)\.\s+(.*)$/.exec(line);
  if (ol) {
    return {
      kind: 'ol',
      indent: measureIndent(ol[1] ?? ''),
      num: Number(ol[2]),
      content: ol[3] ?? '',
    };
  }
  const ul = /^([ \t]*)[-*+]\s+(.*)$/.exec(line);
  if (ul) {
    return {
      kind: 'ul',
      indent: measureIndent(ul[1] ?? ''),
      num: null,
      content: ul[2] ?? '',
    };
  }
  return null;
}

function dedentChildLines(rawLines: string[]): string[] {
  let minIndent = Infinity;
  for (const l of rawLines) {
    if (!l.trim()) continue;
    const ind = measureIndent(l);
    if (ind < minIndent) minIndent = ind;
  }
  if (!Number.isFinite(minIndent) || minIndent <= 0) return rawLines;
  return rawLines.map((l) => {
    if (!l.trim()) return '';
    let removed = 0;
    let idx = 0;
    while (idx < l.length && removed < minIndent) {
      if (l[idx] === ' ') {
        removed += 1;
        idx += 1;
      } else if (l[idx] === '\t') {
        removed += 2;
        idx += 1;
      } else {
        break;
      }
    }
    return l.slice(idx);
  });
}

function renderMarkdownBlocks(
  lines: string[],
  codeBlocks: string[],
  mathBlocks: string[],
  depth = 0,
): string {
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const prevI = i;
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const blockToken = trimmed.match(/^\u0000CODE_BLOCK_(\d+)\u0000$/);
    if (blockToken) {
      out.push(codeBlocks[Number(blockToken[1])] ?? '');
      i++;
      continue;
    }

    const mathBlockToken = trimmed.match(/^\u0000MATH_BLOCK_(\d+)\u0000$/);
    if (mathBlockToken) {
      out.push(mathBlocks[Number(mathBlockToken[1])] ?? '');
      i++;
      continue;
    }

    // Headings (H1–H6; clamp H5/H6 cleanly to H4 styling)
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1]?.length ?? 1);
      out.push(`<h${level}>${formatInline(headingMatch[2] ?? '')}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr class="my-3 border-[var(--border)]" />');
      i++;
      continue;
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
      const headers = splitTableRow(line);
      const alignments = parseTableAlignments(lines[i + 1] ?? '');
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim() !== '') {
        rows.push(splitTableRow(lines[i] ?? ''));
        i++;
      }
      const alignAttr = (idx: number) => {
        const a = alignments[idx];
        return a ? ` style="text-align:${a}"` : '';
      };
      const headHtml = `<thead><tr>${headers
        .map((h, idx) => `<th${alignAttr(idx)}>${formatInline(h)}</th>`)
        .join('')}</tr></thead>`;
      const bodyHtml = `<tbody>${rows
        .map(
          (row) =>
            `<tr>${headers
              .map(
                (_h, idx) =>
                  `<td${alignAttr(idx)}><div class="pd-cell">${formatInline(row[idx] ?? '')}</div></td>`,
              )
              .join('')}</tr>`,
        )
        .join('')}</tbody>`;
      out.push(
        `<div class="pd-table-card"><div class="pd-table-toolbar"><span class="pd-table-meta">表格 · ${headers.length} 列 × ${rows.length} 行</span><button type="button" class="pd-table-expand-btn" data-pd-table-expand="1">全屏查看</button></div><div class="pd-table-wrap"><table>${headHtml}${bodyHtml}</table></div></div>`,
      );
      continue;
    }

    // Blockquote
    if (line.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('>')) {
        quoteLines.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i++;
      }
      const qExtracted = extractBlockMath(quoteLines.join('\n'));
      if (qExtracted.mathBlocks.length === 0) {
        out.push(`<blockquote>${quoteLines.map((q) => formatInline(q)).join('<br />')}</blockquote>`);
      } else {
        const qParts: string[] = [];
        for (const ql of qExtracted.text.split('\n')) {
          const qTrim = ql.trim();
          const qMath = qTrim.match(/^\u0000MATH_BLOCK_(\d+)\u0000$/);
          if (qMath) {
            qParts.push(qExtracted.mathBlocks[Number(qMath[1])] ?? '');
          } else if (qTrim) {
            qParts.push(formatInline(ql));
          }
        }
        const quoteHtml = qParts.reduce((acc, part, idx) => {
          if (idx === 0) return part;
          const prevIsBlock = qParts[idx - 1]!.startsWith('<div class="pd-math-block">');
          const curIsBlock = part.startsWith('<div class="pd-math-block">');
          return prevIsBlock || curIsBlock ? `${acc}${part}` : `${acc}<br />${part}`;
        }, '');
        out.push(`<blockquote>${quoteHtml}</blockquote>`);
      }
      continue;
    }

    // Ordered & Unordered lists (supports loose lists, nested sub-lists, and explicit start numbering)
    const firstMarker = matchListMarker(line);
    if (firstMarker) {
      const listKind = firstMarker.kind;
      const baseIndent = firstMarker.indent;
      const items: Array<{ num: number | null; headLine: string; childLines: string[] }> = [];

      while (i < lines.length) {
        const marker = matchListMarker(lines[i] ?? '');
        if (!marker || marker.kind !== listKind || Math.abs(marker.indent - baseIndent) > 1) {
          break;
        }
        const item = { num: marker.num, headLine: marker.content, childLines: [] as string[] };
        i += 1;

        let pendingBlanks: string[] = [];
        while (i < lines.length) {
          const cur = lines[i] ?? '';
          const curTrim = cur.trim();
          if (!curTrim) {
            pendingBlanks.push('');
            i += 1;
            continue;
          }

          const nextMarker = matchListMarker(cur);
          if (nextMarker) {
            // Same-level sibling item continues this list
            if (nextMarker.kind === listKind && Math.abs(nextMarker.indent - baseIndent) <= 1) {
              break;
            }
            // Indented sub-list belongs inside this <li>
            if (nextMarker.indent > baseIndent && depth < 6) {
              if (pendingBlanks.length > 0) {
                item.childLines.push(...pendingBlanks);
                pendingBlanks = [];
              }
              item.childLines.push(cur);
              i += 1;
              continue;
            }
            break;
          }

          const curIndent = measureIndent(cur);
          const isTopLevelBreak =
            /^\u0000CODE_BLOCK_\d+\u0000$/.test(curTrim) ||
            /^\u0000MATH_BLOCK_\d+\u0000$/.test(curTrim) ||
            /^#{1,6}\s+/.test(curTrim) ||
            /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim);

          if (curIndent > baseIndent && !isTopLevelBreak && depth < 6) {
            if (pendingBlanks.length > 0) {
              item.childLines.push(...pendingBlanks);
              pendingBlanks = [];
            }
            item.childLines.push(cur);
            i += 1;
            continue;
          }

          break;
        }

        items.push(item);
      }

      const startNum =
        listKind === 'ol' && items[0]?.num !== null && items[0]?.num !== undefined ? items[0].num : 1;
      let expectedNum = startNum;

      const renderedItems = items.map((it) => {
        let liOpen = '<li>';
        if (listKind === 'ol') {
          if (it.num !== null && it.num > expectedNum) {
            liOpen = `<li value="${it.num}">`;
            expectedNum = it.num + 1;
          } else {
            expectedNum += 1;
          }
        }
        const headHtml = formatInline(it.headLine);
        if (it.childLines.length === 0) {
          return `${liOpen}${headHtml}</li>`;
        }
        const childHtml = renderMarkdownBlocks(
          dedentChildLines(it.childLines),
          codeBlocks,
          mathBlocks,
          depth + 1,
        );
        return childHtml ? `${liOpen}${headHtml}\n${childHtml}</li>` : `${liOpen}${headHtml}</li>`;
      });

      const openTag = listKind === 'ol' && startNum !== 1 ? `<ol start="${startNum}">` : `<${listKind}>`;
      out.push(`${openTag}${renderedItems.join('')}</${listKind}>`);
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^\u0000CODE_BLOCK_\d+\u0000$/.test(curTrim) ||
        /^\u0000MATH_BLOCK_\d+\u0000$/.test(curTrim) ||
        /^#{1,6}\s+/.test(cur) ||
        cur.startsWith('>') ||
        matchListMarker(cur) !== null ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? ''))
      ) {
        break;
      }
      paraLines.push(formatInline(cur));
      i++;
    }
    if (paraLines.length > 0) {
      out.push(`<p>${paraLines.join('<br />')}</p>`);
    } else if (i === prevI) {
      // Hard forward-progress safeguard so no input can ever hang the main thread
      out.push(`<p>${formatInline(line)}</p>`);
      i += 1;
    }
  }

  return out.join('\n');
}

export function renderMarkdownToHtml(markdown: string): string {
  if (!markdown) return '';
  const normalized = markdown.replace(/\u0000/g, '').replace(/\r\n?/g, '\n');

  // First extract fenced code blocks so inner text is never interpreted as markdown
  const codeBlocks: string[] = [];
  let text = normalized.replace(
    /```([a-zA-Z0-9_.+-]*)[ \t]*\n([\s\S]*?)```/g,
    (_m, lang: string, body: string) => {
      const idx = codeBlocks.length;
      codeBlocks.push(renderCodeBlock(lang, body));
      return `\n\u0000CODE_BLOCK_${idx}\u0000\n`;
    },
  );

  // Handle unclosed trailing fence during live streaming
  const unclosedMatch = text.match(/```([a-zA-Z0-9_.+-]*)[ \t]*\n([\s\S]*)$/);
  if (unclosedMatch) {
    const idx = codeBlocks.length;
    codeBlocks.push(renderCodeBlock(unclosedMatch[1] ?? '', unclosedMatch[2] ?? ''));
    text = text.slice(0, unclosedMatch.index) + `\n\u0000CODE_BLOCK_${idx}\u0000\n`;
  }

  // Extract display block math (`$$...$$` and `\[...\]`) before line parsing
  const extractedBlocks = extractBlockMath(text);
  text = extractedBlocks.text;
  const mathBlocks = extractedBlocks.mathBlocks;

  return renderMarkdownBlocks(text.split('\n'), codeBlocks, mathBlocks, 0);
}
