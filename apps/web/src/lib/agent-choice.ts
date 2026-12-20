import type { HerdrAgentStatus } from '@pocket-deck/shared';
import type { TimelineItem, ToolCallBlock } from './chat-reducer';
import { cleanRawToolName, sanitizeDisplayText } from './timeline-groups';

export interface AgentChoiceOption {
  id: string;
  index: number;
  number?: number;
  label: string;
  description?: string;
  recommended?: boolean;
  selected?: boolean;
  checked?: boolean;
  isOther?: boolean;
  tone?: 'confirm' | 'danger' | 'neutral';
  explicitKey?: string;
  keys: string[];
}

export interface AgentChoicePrompt {
  signature: string;
  source: 'transcript' | 'screen';
  kind: 'question' | 'approval' | 'confirm' | 'interactive';
  title: string;
  header?: string;
  contextLines: string[];
  options: AgentChoiceOption[];
  multiSelect: boolean;
  cursorIndex: number | null;
  rawScreen?: string;
}

const QUESTION_TOOL_NAMES = new Set([
  'ask_question',
  'askuserquestion',
  'ask_user_question',
  'request_user_input',
]);

const CURSOR_CHARS = '❯›▸▶●◉◆→»';
const CURSOR_RE = new RegExp(`^([${CURSOR_CHARS}>])\\s*(.*)$`);
const STRICT_CURSOR_RE = new RegExp(`^([${CURSOR_CHARS}>])\\s+(.+)$`);
const RADIO_ACTIVE_RE = /^\s*([◉●])\s+(.+)$/;
const RADIO_INACTIVE_RE = /^\s*([○◯◦])\s+(.+)$/;
const NUMBERED_OPTION_RE = new RegExp(
  `^\\s*([${CURSOR_CHARS}>•*])?\\s*(?:\\[([ xX✓✔])\\]\\s*)?(\\d{1,2})[.)]\\s+(.+)$`,
);
const CHECKBOX_OPTION_RE = new RegExp(`^\\s*([${CURSOR_CHARS}>])?\\s*\\[([ xX✓✔])\\]\\s+(.+)$`);
const YN_PROMPT_RE =
  /^(.+?)\s*(?:\[(y\/n|Y\/n|y\/N|y\/n\/a|Y\/n\/a)\]|\((y\/n|Y\/n|y\/N|yes\/no|y\/n\/a)\))\s*[?:：]?\s*$/i;

const FOOTER_HINT_RE =
  /(?:esc\s+to\s+(?:cancel|deny|abort|exit)|enter\s+to\s+(?:confirm|select|submit)|confirm\s+or\s+esc|↑\s*\/\s*↓|up\/down|arrow\s+keys|tab\s+to\s+|space\s+to\s+(?:toggle|select)|ctrl\+c\s+to|press\s+enter|use\s+arrows|navigate\s*·|to\s+navigate)/i;

const OTHER_OPTION_RE =
  /^(?:other\b|type\s+(?:something|here|your|a\s+custom)|custom\b|enter\s+custom|自定义|其他(?:输入|选项)?)/i;

const CONFIRM_LABEL_RE =
  /^(?:yes\b|allow\b|approve\b|accept\b|proceed\b|confirm\b|continue\b|always\s+allow|trust\b|是\b|允许|同意|确认|继续|信任)/i;

const DANGER_LABEL_RE =
  /^(?:no\b|deny\b|reject\b|cancel\b|abort\b|exit\b|decline\b|don'?t\b|never\b|否\b|拒绝|取消|退出|不信任|中止)/i;

function classifyTone(label: string): 'confirm' | 'danger' | 'neutral' {
  const clean = label.trim();
  if (CONFIRM_LABEL_RE.test(clean)) return 'confirm';
  if (DANGER_LABEL_RE.test(clean)) return 'danger';
  return 'neutral';
}

function stripRecommendedPrefix(raw: string): { label: string; recommended: boolean } {
  const trimmed = raw.trim();
  const prefixMatch = trimmed.match(/^\((?:recommended|推荐)\)\s*(.+)$/i);
  if (prefixMatch?.[1]) {
    return { label: prefixMatch[1].trim(), recommended: true };
  }
  const suffixMatch = trimmed.match(/^(.+?)\s*\((?:recommended|推荐)\)$/i);
  if (suffixMatch?.[1]) {
    return { label: suffixMatch[1].trim(), recommended: true };
  }
  return { label: trimmed, recommended: false };
}

function extractInlineKeyHint(raw: string): { text: string; key?: string } {
  const m = raw.match(/^(.+?)\s*\((y|n|p|a|esc)\)\s*$/i);
  if (m?.[1] && m[2]) {
    return { text: m[1].trim(), key: m[2].toLowerCase() };
  }
  return { text: raw.trim() };
}

export function buildSingleSelectKeys(
  targetIndex: number,
  cursorIndex: number | null,
  opts?: { number?: number; explicitKey?: string },
): string[] {
  if (cursorIndex !== null) {
    const delta = targetIndex - cursorIndex;
    if (delta === 0) return ['enter'];
    const dir = delta > 0 ? 'down' : 'up';
    return [...Array<string>(Math.abs(delta)).fill(dir), 'enter'];
  }
  if (opts?.explicitKey) {
    return [opts.explicitKey];
  }
  if (opts?.number !== undefined && opts.number >= 1 && opts.number <= 9) {
    return [String(opts.number)];
  }
  if (targetIndex <= 0) return ['enter'];
  return [...Array<string>(targetIndex).fill('down'), 'enter'];
}

export function buildCursorFocusKeys(targetIndex: number, cursorIndex: number | null): string[] {
  const start = cursorIndex ?? 0;
  const delta = targetIndex - start;
  if (delta === 0) return [];
  const dir = delta > 0 ? 'down' : 'up';
  return Array<string>(Math.abs(delta)).fill(dir);
}

export function buildMultiSelectKeys(
  desiredIndices: number[],
  options: AgentChoiceOption[],
  cursorIndex: number | null,
): string[] {
  const desired = new Set(desiredIndices);
  const toToggle: number[] = [];
  for (const opt of options) {
    const currentlyChecked = Boolean(opt.checked);
    const shouldCheck = desired.has(opt.index);
    if (currentlyChecked !== shouldCheck) {
      toToggle.push(opt.index);
    }
  }
  toToggle.sort((a, b) => a - b);

  const keys: string[] = [];
  let pos = cursorIndex ?? 0;
  for (const idx of toToggle) {
    const delta = idx - pos;
    if (delta > 0) {
      keys.push(...Array<string>(delta).fill('down'));
    } else if (delta < 0) {
      keys.push(...Array<string>(-delta).fill('up'));
    }
    keys.push('space');
    pos = idx;
  }
  keys.push('enter');
  return keys;
}

function cleanBoxLine(line: string): string {
  // Strip outer box-drawing borders while keeping internal indentation for option parsing
  let s = line.replace(/\r/g, '');
  s = s.replace(/^\s*[│┃║]\s?/, '');
  s = s.replace(/\s*[│┃║]\s*$/, '');
  return s.trimEnd();
}

function isDecorativeLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^[╭╮╰╯┌┐└┘├┤┬┴┼─═━┄┅┈┉·•*_=~-]+$/.test(t)) return true;
  return false;
}

function isFooterHintLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  return FOOTER_HINT_RE.test(t);
}

function isLikelyStatusBarLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (
    /^(?:bypass permissions|accept edits|plan mode|shift\+tab|context:|tokens?:|\? for shortcuts)/i.test(t)
  ) {
    return true;
  }
  if (/[❯›>]\s*$/.test(t) && t.length <= 3) return true;
  return false;
}

function extractTitleAndContext(
  lines: string[],
  firstOptionLineIdx: number,
): { title: string; contextLines: string[] } {
  const above: string[] = [];
  for (let i = firstOptionLineIdx - 1; i >= 0 && above.length < 10; i -= 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (isDecorativeLine(trimmed)) {
      if (above.length > 0) break;
      continue;
    }
    if (isFooterHintLine(trimmed) || isLikelyStatusBarLine(trimmed)) continue;
    above.push(trimmed);
  }
  above.reverse();

  if (above.length === 0) {
    return { title: '请选择下一步操作', contextLines: [] };
  }

  // Prefer the last question-like line as the title, keeping preceding lines as context
  let titleIdx = above.length - 1;
  for (let i = above.length - 1; i >= 0; i -= 1) {
    const candidate = above[i]!;
    if (
      /[?？:：]$/.test(candidate) ||
      /^(?:do you|would you|allow|select|choose|which|should|请|是否|允许|选择)/i.test(candidate)
    ) {
      titleIdx = i;
      break;
    }
  }

  const title = above[titleIdx]!;
  const contextLines = above.filter((_, i) => i !== titleIdx).slice(-5);

  return { title, contextLines };
}

function buildSignature(
  source: AgentChoicePrompt['source'],
  kind: AgentChoicePrompt['kind'],
  title: string,
  options: AgentChoiceOption[],
): string {
  const optSig = options.map((o) => `${o.number ?? o.index}:${o.label}`).join('||');
  return `${source}|${kind}|${title.trim()}|${optSig}`;
}

/**
 * Parse interactive choices / approvals from a live terminal screen snapshot.
 */
export function parseTerminalChoicePrompt(screenText: string): AgentChoicePrompt | null {
  const sanitized = sanitizeDisplayText(screenText);
  if (!sanitized.trim()) return null;

  const rawLines = sanitized.split('\n').map(cleanBoxLine);

  // Trim trailing decorative / status / footer lines to locate the active prompt near the bottom
  let end = rawLines.length - 1;
  while (
    end >= 0 &&
    (isDecorativeLine(rawLines[end]!) ||
      isFooterHintLine(rawLines[end]!) ||
      isLikelyStatusBarLine(rawLines[end]!))
  ) {
    end -= 1;
  }
  if (end < 0) return null;

  const lines = rawLines.slice(0, end + 1);

  // 1. Try numbered option lists (1. ..., 2. ..., 3. ...) — take the bottom-most contiguous group
  interface NumberedHit {
    lineIdx: number;
    cursor: boolean;
    checkbox?: boolean;
    num: number;
    text: string;
    indent: number;
  }

  const numberedHits: NumberedHit[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isFooterHintLine(line)) continue;
    const m = line.match(NUMBERED_OPTION_RE);
    if (!m) continue;
    const num = Number(m[3]);
    if (!Number.isFinite(num) || num < 1 || num > 12) continue;
    const indent = line.length - line.trimStart().length;
    numberedHits.push({
      lineIdx: i,
      cursor: Boolean(m[1]),
      checkbox: m[2] !== undefined ? m[2] !== ' ' : undefined,
      num,
      text: m[4]!.trim(),
      indent,
    });
  }

  // Group into consecutive sequences starting from 1 (allowing up to 2 description lines between options)
  const numberedGroups: NumberedHit[][] = [];
  let curGroup: NumberedHit[] = [];
  for (const hit of numberedHits) {
    if (hit.num === 1) {
      if (curGroup.length >= 2) numberedGroups.push(curGroup);
      curGroup = [hit];
    } else if (
      curGroup.length > 0 &&
      hit.num === curGroup[curGroup.length - 1]!.num + 1 &&
      hit.lineIdx - curGroup[curGroup.length - 1]!.lineIdx <= 3
    ) {
      curGroup.push(hit);
    } else {
      if (curGroup.length >= 2) numberedGroups.push(curGroup);
      curGroup = [];
    }
  }
  if (curGroup.length >= 2) numberedGroups.push(curGroup);

  const bestNumbered = numberedGroups[numberedGroups.length - 1];
  if (bestNumbered && bestNumbered.length >= 2) {
    // Ensure this group is within the lower half of the visible screen
    const lastHitLine = bestNumbered[bestNumbered.length - 1]!.lineIdx;
    const trailingContentLines = lines
      .slice(lastHitLine + 1)
      .filter((l) => !isDecorativeLine(l) && !isFooterHintLine(l) && !isLikelyStatusBarLine(l));

    if (trailingContentLines.length <= 10) {
      const cursorIdxFound = bestNumbered.findIndex((h) => h.cursor);
      const cursorIndex = cursorIdxFound >= 0 ? cursorIdxFound : null;
      const multiSelect = bestNumbered.some((h) => h.checkbox !== undefined);

      const options: AgentChoiceOption[] = bestNumbered.map((hit, idx) => {
        // Optional description line right beneath the option
        const nextOptLine = bestNumbered[idx + 1]?.lineIdx ?? Math.min(lines.length, hit.lineIdx + 2);
        const descParts: string[] = [];
        for (let li = hit.lineIdx + 1; li < nextOptLine; li += 1) {
          const dLine = (lines[li] ?? '').trim();
          if (!dLine || isDecorativeLine(dLine) || isFooterHintLine(dLine)) continue;
          descParts.push(dLine);
        }

        const { text: withoutKey, key: explicitKey } = extractInlineKeyHint(hit.text);
        const { label, recommended } = stripRecommendedPrefix(withoutKey);
        const isOther = OTHER_OPTION_RE.test(label);
        return {
          id: `opt_${hit.num}_${idx}`,
          index: idx,
          number: hit.num,
          label,
          description: descParts.length > 0 ? descParts.join(' ') : undefined,
          recommended,
          selected: hit.cursor,
          checked: hit.checkbox,
          isOther,
          tone: isOther ? 'neutral' : classifyTone(label),
          explicitKey,
          keys: buildSingleSelectKeys(idx, cursorIndex, {
            number: hit.num,
            explicitKey,
          }),
        };
      });

      const { title, contextLines } = extractTitleAndContext(lines, bestNumbered[0]!.lineIdx);
      const hasConfirmTone = options.some((o) => o.tone === 'confirm' || o.tone === 'danger');
      const kind: AgentChoicePrompt['kind'] = hasConfirmTone ? 'approval' : 'question';

      return {
        signature: buildSignature('screen', kind, title, options),
        source: 'screen',
        kind,
        title,
        contextLines,
        options,
        multiSelect,
        cursorIndex,
        rawScreen: sanitized.trim(),
      };
    }
  }

  // 2. Try checkbox lists without numbers ([ ] Option A / [x] Option B)
  const checkboxHits: Array<{ lineIdx: number; cursor: boolean; checked: boolean; text: string }> = [];
  for (let i = Math.max(0, lines.length - 16); i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isFooterHintLine(line)) continue;
    const m = line.match(CHECKBOX_OPTION_RE);
    if (!m) continue;
    checkboxHits.push({
      lineIdx: i,
      cursor: Boolean(m[1]),
      checked: m[2] !== ' ',
      text: m[3]!.trim(),
    });
  }

  if (checkboxHits.length >= 2) {
    const cursorIdxFound = checkboxHits.findIndex((h) => h.cursor);
    const cursorIndex = Math.max(cursorIdxFound, 0);
    const options: AgentChoiceOption[] = checkboxHits.map((hit, idx) => {
      const { label, recommended } = stripRecommendedPrefix(hit.text);
      const isOther = OTHER_OPTION_RE.test(label);
      return {
        id: `cb_${idx}`,
        index: idx,
        number: idx + 1,
        label,
        recommended,
        selected: hit.cursor,
        checked: hit.checked,
        isOther,
        tone: 'neutral',
        keys: buildSingleSelectKeys(idx, cursorIndex),
      };
    });
    const { title, contextLines } = extractTitleAndContext(lines, checkboxHits[0]!.lineIdx);
    return {
      signature: buildSignature('screen', 'question', title, options),
      source: 'screen',
      kind: 'question',
      title,
      contextLines,
      options,
      multiSelect: true,
      cursorIndex,
      rawScreen: sanitized.trim(),
    };
  }

  // 2.5 Try radio-button option lists (◉/● Selected vs ○/◯ Unselected)
  const radioHits: Array<{ lineIdx: number; selected: boolean; text: string }> = [];
  for (let i = Math.max(0, lines.length - 36); i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isFooterHintLine(line) || isLikelyStatusBarLine(line)) continue;
    const activeM = line.match(RADIO_ACTIVE_RE);
    if (activeM?.[2]) {
      radioHits.push({ lineIdx: i, selected: true, text: activeM[2].trim() });
      continue;
    }
    const inactiveM = line.match(RADIO_INACTIVE_RE);
    if (inactiveM?.[2]) {
      radioHits.push({ lineIdx: i, selected: false, text: inactiveM[2].trim() });
    }
  }
  if (radioHits.length >= 2 && radioHits.some((r) => r.selected)) {
    const cursorIndex = radioHits.findIndex((r) => r.selected);
    const options: AgentChoiceOption[] = radioHits.map((hit, idx) => {
      const { text: withoutKey, key: explicitKey } = extractInlineKeyHint(hit.text);
      const { label, recommended } = stripRecommendedPrefix(withoutKey);
      const isOther = OTHER_OPTION_RE.test(label);
      return {
        id: `radio_${idx}`,
        index: idx,
        number: idx + 1,
        label,
        recommended,
        selected: hit.selected,
        isOther,
        tone: isOther ? 'neutral' : classifyTone(label),
        explicitKey,
        keys: buildSingleSelectKeys(idx, cursorIndex, { explicitKey }),
      };
    });
    const { title, contextLines } = extractTitleAndContext(lines, radioHits[0]!.lineIdx);
    return {
      signature: buildSignature('screen', 'question', title, options),
      source: 'screen',
      kind: 'question',
      title,
      contextLines,
      options,
      multiSelect: false,
      cursorIndex,
      rawScreen: sanitized.trim(),
    };
  }

  // 3. Try unnumbered arrow-cursor menus (❯ / > / ▸ / ▶ Model A / Model B) across the full visible screen
  let cursorLineIdx = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 36); i -= 1) {
    const trimmed = lines[i]!.trim();
    if (isFooterHintLine(trimmed) || isLikelyStatusBarLine(trimmed)) continue;
    if (STRICT_CURSOR_RE.test(trimmed)) {
      // Skip bare markdown blockquotes or shell prompt prefixes like "> Try asking..."
      const m = trimmed.match(STRICT_CURSOR_RE);
      const body = m?.[2]?.trim() ?? '';
      if (!body || body.length > 120) continue;
      if (m?.[1] === '>' && /^(?:try\s+|ask\s+|type\s+a\s+message|enter\s+a\s+prompt)/i.test(body)) {
        continue;
      }
      cursorLineIdx = i;
      break;
    }
  }

  if (cursorLineIdx >= 0) {
    const cursorLine = lines[cursorLineIdx]!;
    const cursorTrim = cursorLine.trim();
    const cursorMatch = cursorTrim.match(STRICT_CURSOR_RE);
    const cursorLabel = cursorMatch?.[2]?.trim() ?? '';
    const cursorIndent = cursorLine.length - cursorLine.trimStart().length;
    const textCol = cursorLine.indexOf(cursorLabel);

    if (cursorLabel && cursorLabel.length <= 120) {
      const menuRows: Array<{ lineIdx: number; cursor: boolean; text: string; description?: string }> = [
        { lineIdx: cursorLineIdx, cursor: true, text: cursorLabel },
      ];

      const isAlignedOption = (line: string): boolean => {
        const t = line.trim();
        if (!t || isDecorativeLine(t) || isFooterHintLine(t) || isLikelyStatusBarLine(t)) return false;
        if (t.length > 110 || CURSOR_RE.test(t)) return false;
        const indent = line.length - line.trimStart().length;
        if (indent < cursorIndent) return false;
        return Math.abs(indent - textCol) <= 2 || indent === cursorIndent;
      };

      const isIndentedSubtitle = (line: string): boolean => {
        const t = line.trim();
        if (!t || isDecorativeLine(t) || isFooterHintLine(t) || isLikelyStatusBarLine(t)) return false;
        const indent = line.length - line.trimStart().length;
        return indent >= textCol + 2 && t.length <= 140;
      };

      // Look upward for sibling unnumbered options (stop at blank lines / headers)
      for (let i = cursorLineIdx - 1; i >= Math.max(0, cursorLineIdx - 22); i -= 1) {
        const line = lines[i]!;
        const t = line.trim();
        if (!t) break;
        if (isDecorativeLine(t) || isFooterHintLine(t) || isLikelyStatusBarLine(t)) break;
        if (/[?？:：]$/.test(t)) break;
        if (isIndentedSubtitle(line)) continue;
        if (isAlignedOption(line)) {
          const nextLine = lines[i + 1];
          const desc = nextLine && isIndentedSubtitle(nextLine) ? nextLine.trim() : undefined;
          menuRows.unshift({ lineIdx: i, cursor: false, text: t, description: desc });
          continue;
        }
        break;
      }

      // Attach optional subtitle directly below the cursor row
      if (lines[cursorLineIdx + 1] && isIndentedSubtitle(lines[cursorLineIdx + 1]!)) {
        const cursorRow = menuRows.find((r) => r.cursor);
        if (cursorRow) cursorRow.description = lines[cursorLineIdx + 1]!.trim();
      }

      // Look downward for sibling unnumbered options (skipping 1-line indented subtitles)
      for (let i = cursorLineIdx + 1; i < Math.min(lines.length, cursorLineIdx + 24); i += 1) {
        const line = lines[i]!;
        const t = line.trim();
        if (!t) {
          const peek = lines[i + 1];
          if (peek && isAlignedOption(peek)) continue;
          break;
        }
        if (isDecorativeLine(t) || isFooterHintLine(t) || isLikelyStatusBarLine(t)) break;
        if (isIndentedSubtitle(line)) continue;
        if (isAlignedOption(line)) {
          const nextLine = lines[i + 1];
          const desc = nextLine && isIndentedSubtitle(nextLine) ? nextLine.trim() : undefined;
          menuRows.push({ lineIdx: i, cursor: false, text: t, description: desc });
          continue;
        }
        break;
      }

      if (menuRows.length >= 2) {
        const cursorIndex = menuRows.findIndex((r) => r.cursor);
        const options: AgentChoiceOption[] = menuRows.map((row, idx) => {
          const { text: withoutKey, key: explicitKey } = extractInlineKeyHint(row.text);
          const { label, recommended } = stripRecommendedPrefix(withoutKey);
          const isOther = OTHER_OPTION_RE.test(label);
          return {
            id: `arrow_${idx}`,
            index: idx,
            number: idx + 1,
            label,
            description: row.description,
            recommended,
            selected: row.cursor,
            isOther,
            tone: isOther ? 'neutral' : classifyTone(label),
            explicitKey,
            keys: buildSingleSelectKeys(idx, cursorIndex, { explicitKey }),
          };
        });
        const { title, contextLines } = extractTitleAndContext(lines, menuRows[0]!.lineIdx);
        const hasConfirmTone = options.some((o) => o.tone === 'confirm' || o.tone === 'danger');
        const kind: AgentChoicePrompt['kind'] = hasConfirmTone ? 'approval' : 'question';

        return {
          signature: buildSignature('screen', kind, title, options),
          source: 'screen',
          kind,
          title,
          contextLines,
          options,
          multiSelect: false,
          cursorIndex,
          rawScreen: sanitized.trim(),
        };
      }
    }
  }

  // 4. Try explicit Y/N or Y/N/A confirmation prompt near the bottom
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i -= 1) {
    const line = lines[i]!.trim();
    if (!line || isDecorativeLine(line) || isFooterHintLine(line)) continue;
    const m = line.match(YN_PROMPT_RE);
    if (m?.[1] && (m[2] || m[3])) {
      const hint = m[2] || m[3] || '';
      const hasAlways = /\/a$/i.test(hint);
      const defaultYes = hint.startsWith('Y');
      const defaultNo = hint.endsWith('N');
      const title = m[1].trim();
      const { contextLines } = extractTitleAndContext(lines, i);
      const options: AgentChoiceOption[] = [
        {
          id: 'yn_yes',
          index: 0,
          number: 1,
          label: '确认继续 (Y)',
          recommended: defaultYes,
          tone: 'confirm',
          explicitKey: 'y',
          keys: ['y', 'enter'],
        },
        ...(hasAlways
          ? [
              {
                id: 'yn_always',
                index: 1,
                number: 2,
                label: '始终允许 (A)',
                tone: 'confirm' as const,
                explicitKey: 'a',
                keys: ['a', 'enter'],
              },
            ]
          : []),
        {
          id: 'yn_no',
          index: hasAlways ? 2 : 1,
          number: hasAlways ? 3 : 2,
          label: '取消 / 拒绝 (N)',
          recommended: defaultNo,
          tone: 'danger',
          explicitKey: 'n',
          keys: ['n', 'enter'],
        },
      ];
      return {
        signature: buildSignature('screen', 'confirm', title, options),
        source: 'screen',
        kind: 'confirm',
        title,
        contextLines,
        options,
        multiSelect: false,
        cursorIndex: null,
        rawScreen: sanitized.trim(),
      };
    }
  }

  return null;
}

function findPendingQuestionTool(items: TimelineItem[]): ToolCallBlock | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item) continue;
    if (item.kind === 'user') break;
    if (item.kind !== 'turn') continue;
    for (let j = item.steps.length - 1; j >= 0; j -= 1) {
      const step = item.steps[j];
      if (!step) continue;
      // If assistant already produced prose after a tool, don't treat an earlier question tool as pending
      if (step.kind === 'text' && step.text.trim()) break;
      if (step.kind !== 'tool') continue;
      if (step.tool.status !== 'running') continue;
      const cleaned = cleanRawToolName(step.tool.toolName).toLowerCase();
      if (QUESTION_TOOL_NAMES.has(cleaned)) {
        return step.tool;
      }
    }
    break;
  }
  return null;
}

interface RawQuestionDef {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: Array<{ label: string; description?: string; recommended?: boolean }>;
}

function parseQuestionToolInput(rawInput: string): RawQuestionDef[] {
  const trimmed = rawInput.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const rawList = Array.isArray(parsed.questions)
      ? parsed.questions
      : typeof parsed.question === 'string' && Array.isArray(parsed.options)
        ? [parsed]
        : [];

    const result: RawQuestionDef[] = [];
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const qText =
        (typeof rec.question === 'string' && rec.question.trim()) ||
        (typeof rec.prompt === 'string' && rec.prompt.trim()) ||
        (typeof rec.title === 'string' && rec.title.trim()) ||
        '';
      if (!qText || !Array.isArray(rec.options) || rec.options.length === 0) continue;

      const options: RawQuestionDef['options'] = [];
      for (const rawOpt of rec.options) {
        if (typeof rawOpt === 'string' && rawOpt.trim()) {
          const { label, recommended } = stripRecommendedPrefix(rawOpt);
          options.push({ label, recommended });
        } else if (rawOpt && typeof rawOpt === 'object') {
          const oRec = rawOpt as Record<string, unknown>;
          const rawLabel =
            (typeof oRec.label === 'string' && oRec.label.trim()) ||
            (typeof oRec.title === 'string' && oRec.title.trim()) ||
            (typeof oRec.value === 'string' && oRec.value.trim()) ||
            '';
          if (!rawLabel) continue;
          const { label, recommended } = stripRecommendedPrefix(rawLabel);
          const description =
            typeof oRec.description === 'string' && oRec.description.trim()
              ? oRec.description.trim()
              : undefined;
          options.push({ label, description, recommended });
        }
      }

      if (options.length === 0) continue;
      result.push({
        question: qText,
        header: typeof rec.header === 'string' && rec.header.trim() ? rec.header.trim() : undefined,
        multiSelect: Boolean(rec.is_multi_select ?? rec.multiSelect ?? rec.multi_select),
        options,
      });
    }
    return result;
  } catch {
    return [];
  }
}

export function hasPendingQuestionTool(items: TimelineItem[]): boolean {
  return findPendingQuestionTool(items) !== null;
}

/**
 * Detect whether the active Herdr agent is currently waiting for a user choice
 * or approval, combining structured transcript tool calls (`ask_question` /
 * `AskUserQuestion`) with live terminal screen parsing when `blocked`.
 */
export function detectAgentChoicePrompt(args: {
  items: TimelineItem[];
  screenText: string;
  agentStatus?: HerdrAgentStatus;
  forceParseScreen?: boolean;
  interactiveTitle?: string;
}): AgentChoicePrompt | null {
  const { items, screenText, agentStatus, forceParseScreen = false, interactiveTitle } = args;
  const isBlocked = agentStatus === 'blocked';

  // 1. Check for an active structured question tool call in the transcript
  const pendingTool = findPendingQuestionTool(items);
  const screenParsed = screenText.trim() ? parseTerminalChoicePrompt(screenText) : null;

  const isActiveWait =
    isBlocked || agentStatus === 'working' || agentStatus === undefined || Boolean(screenParsed);

  if (pendingTool && isActiveWait) {
    const questions = parseQuestionToolInput(pendingTool.input);
    if (questions.length > 0) {
      // Pick the question matching the live screen if multiple questions exist
      let activeQuestion = questions[0]!;
      const cleanScreen = sanitizeDisplayText(screenText);
      if (questions.length > 1 && cleanScreen) {
        const matched = questions.find((q) => {
          const probe = q.question.slice(0, Math.min(28, q.question.length));
          return probe.length >= 4 && cleanScreen.includes(probe);
        });
        if (matched) activeQuestion = matched;
      }

      const cursorIndex = screenParsed?.cursorIndex ?? 0;
      const options: AgentChoiceOption[] = activeQuestion.options.map((opt, idx) => {
        const screenOpt = screenParsed?.options[idx];
        const isOther = OTHER_OPTION_RE.test(opt.label);
        return {
          id: `q_${pendingTool.toolId}_${idx}`,
          index: idx,
          number: idx + 1,
          label: opt.label,
          description: opt.description,
          recommended: opt.recommended,
          selected: screenOpt ? screenOpt.selected : idx === cursorIndex,
          checked: screenOpt?.checked,
          isOther,
          tone: isOther ? 'neutral' : classifyTone(opt.label),
          keys: buildSingleSelectKeys(idx, cursorIndex, { number: idx + 1 }),
        };
      });

      // Include CLI-injected "Other" option if not already listed
      if (!options.some((o) => o.isOther)) {
        const otherIdx = options.length;
        options.push({
          id: `q_${pendingTool.toolId}_other`,
          index: otherIdx,
          number: otherIdx + 1,
          label: '其他（自定义输入）',
          isOther: true,
          tone: 'neutral',
          keys: buildSingleSelectKeys(otherIdx, cursorIndex, { number: otherIdx + 1 }),
        });
      }

      return {
        signature: buildSignature('transcript', 'question', activeQuestion.question, options),
        source: 'transcript',
        kind: 'question',
        title: activeQuestion.question,
        header: activeQuestion.header,
        contextLines:
          questions.length > 1
            ? [`第 ${questions.indexOf(activeQuestion) + 1} / ${questions.length} 个问题`]
            : [],
        options,
        multiSelect: activeQuestion.multiSelect || Boolean(screenParsed?.multiSelect),
        cursorIndex,
        rawScreen: cleanScreen.trim() || undefined,
      };
    }
  }

  // 2. When blocked (or expecting an interactive slash-command menu), parse the live terminal screen
  if (!isBlocked) {
    if (!forceParseScreen) return null;
    if (screenParsed) return screenParsed;
    const cleanScreen = sanitizeDisplayText(screenText).trim();
    if (!cleanScreen) return null;
    const title = interactiveTitle ? `${interactiveTitle} 交互菜单` : '终端交互菜单';
    return {
      signature: `screen|interactive|${title}`,
      source: 'screen',
      kind: 'interactive',
      title,
      header: interactiveTitle || '交互设置',
      contextLines: [],
      options: [],
      multiSelect: false,
      cursorIndex: null,
      rawScreen: cleanScreen,
    };
  }

  if (screenParsed) {
    return screenParsed;
  }

  // 3. Fallback blocked prompt so the user still gets a clean clickable modal
  const cleanScreen = sanitizeDisplayText(screenText).trim();
  const excerptLines = cleanScreen
    ? cleanScreen
        .split('\n')
        .map(cleanBoxLine)
        .map((l) => l.trim())
        .filter((l) => l && !isDecorativeLine(l) && !isFooterHintLine(l))
        .slice(-5)
    : [];

  const fallbackOptions: AgentChoiceOption[] = [
    {
      id: 'fb_confirm',
      index: 0,
      label: '确认继续 (Enter)',
      recommended: true,
      tone: 'confirm',
      keys: ['enter'],
    },
    {
      id: 'fb_opt1',
      index: 1,
      number: 1,
      label: '选择第 1 项',
      tone: 'neutral',
      keys: ['1'],
    },
    {
      id: 'fb_opt2',
      index: 2,
      number: 2,
      label: '选择第 2 项',
      tone: 'neutral',
      keys: ['2'],
    },
    {
      id: 'fb_cancel',
      index: 3,
      label: '拒绝 / 取消 (Esc)',
      tone: 'danger',
      keys: ['esc'],
    },
  ];

  const title = excerptLines[excerptLines.length - 1] || 'Agent 等待你的确认';
  const contextLines = excerptLines.length > 1 ? excerptLines.slice(0, -1) : [];

  return {
    signature: buildSignature('screen', 'approval', title, fallbackOptions),
    source: 'screen',
    kind: 'approval',
    title,
    contextLines,
    options: fallbackOptions,
    multiSelect: false,
    cursorIndex: null,
    rawScreen: cleanScreen || undefined,
  };
}
