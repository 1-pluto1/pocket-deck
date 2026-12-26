import type { ChatSession, HerdrAgentInfo } from '@pocket-deck/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCursorFocusKeys,
  buildMultiSelectKeys,
  buildSingleSelectKeys,
  detectAgentChoicePrompt,
  hasPendingQuestionTool,
  parseTerminalChoicePrompt,
} from '../lib/agent-choice';
import {
  classifyHerdrAgentGroup,
  classifyHerdrStatus,
  classifySessionStatus,
  computeViewedTimestamp,
  countHerdrAgentGroups,
  countUnreadDoneAgents,
  groupHerdrAgents,
  groupHerdrAgentsByProject,
  groupManagedSessions,
  isAgentReviewedDone,
  isAgentUnreadDone,
  isGroupCollapsedByDefault,
  sortHerdrAgentsByPriority,
} from '../lib/agent-groups';
import type { TimelineItem } from '../lib/chat-reducer';
import {
  buildWrappedCommandSuggestion,
  getPermissionPresets,
  resolvePermissionEngine,
} from '../lib/cli-permissions';
import { isClearContextCommand, resolveHerdrTranscriptLoadPlan } from '../lib/herdr-clear';
import {
  loadQueuedHerdrMsgs,
  type ReconcilableQueuedMessage,
  reconcileQueuedMessages,
  saveQueuedHerdrMsgs,
} from '../lib/herdr-queue';
import {
  extractSlashQuery,
  filterSlashCommands,
  getModelPresetsForEngine,
  getQuickToolCommands,
  getSlashCommandsForEngine,
  isInteractiveSlashPrompt,
} from '../lib/slash-commands';
import {
  buildTurnBlocks,
  cleanRawToolName,
  describeToolCall,
  formatToolVerb,
  formatUsageCompact,
  formatUsageTooltip,
  groupAssistantSteps,
  sanitizeDisplayText,
  summarizeActivityBlock,
} from '../lib/timeline-groups';

function makeAgent(overrides: Partial<HerdrAgentInfo> & { paneId: string }): HerdrAgentInfo {
  return {
    agent: 'codex',
    workspaceId: 'ws-1',
    workspaceLabel: 'Main',
    tabId: 'tab-1',
    cwd: '/workspace/repo',
    agentStatus: 'idle',
    focused: false,
    ...overrides,
  };
}

function makeSession(overrides: Partial<ChatSession> & { id: string }): ChatSession {
  return {
    title: overrides.id,
    engine: 'claude',
    mode: 'default',
    cwd: '/workspace/repo',
    status: 'idle',
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z',
    lastSeq: 0,
    ...overrides,
  };
}

function makeTurn(steps: Extract<TimelineItem, { kind: 'turn' }>['steps']): TimelineItem {
  return {
    kind: 'turn',
    turnId: 'turn-1',
    startSeq: 1,
    timestamp: '2026-12-20T00:00:00Z',
    engine: 'codex',
    mode: 'default',
    status: 'streaming',
    steps,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('slash-commands: Claude Code 2.1.x & Codex 0.179.0 catalog and full branches', () => {
  it('exposes upgraded Claude and Codex model presets and covers all engine aliases', () => {
    const claudeModels = getModelPresetsForEngine('claude').map((m) => m.id);
    expect(claudeModels).toEqual([
      'sonnet',
      'opus',
      'haiku',
      'fable',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
      'default',
    ]);

    const codexModels = getModelPresetsForEngine('codex').map((m) => m.id);
    expect(codexModels).toEqual(['gpt-5.4', 'gpt-5.3-codex', 'gpt-6-astra', 'gpt-6.1-sol', 'o3', 'o4-mini']);

    expect(getModelPresetsForEngine('antigravity').length).toBeGreaterThan(0);
    expect(getModelPresetsForEngine('antigravity_cli').length).toBeGreaterThan(0);
    expect(getModelPresetsForEngine('oh-my-pi').length).toBeGreaterThan(0);
    expect(getModelPresetsForEngine(undefined)).toEqual([]);
    expect(getModelPresetsForEngine('  ')).toEqual([]);
  });

  it('exposes upgraded Claude and Codex slash commands, quick tools, and interactive triggers', () => {
    const claudeCmds = getSlashCommandsForEngine('claude').map((c) => c.command);
    for (const expected of [
      '/model',
      '/effort',
      '/compact',
      '/clear',
      '/plan',
      '/permissions',
      '/cost',
      '/context',
      '/fast',
      '/resume',
      '/fork',
      '/review',
      '/mcp',
      '/agents',
      '/status',
      '/diff',
      '/doctor',
    ]) {
      expect(claudeCmds).toContain(expected);
    }

    const codexCmds = getSlashCommandsForEngine('codex').map((c) => c.command);
    for (const expected of [
      '/model',
      '/approvals',
      '/permissions',
      '/new',
      '/compact',
      '/plan',
      '/review',
      '/diff',
      '/status',
      '/resume',
      '/fork',
      '/agent',
      '/mcp',
      '/fast',
    ]) {
      expect(codexCmds).toContain(expected);
    }

    expect(getSlashCommandsForEngine('antigravity').some((c) => c.command === '/swarm')).toBe(true);
    expect(getSlashCommandsForEngine('oh-my-pi').some((c) => c.command === '/tree')).toBe(true);
    expect(getSlashCommandsForEngine(undefined).some((c) => c.command === '/model')).toBe(true);
    expect(getSlashCommandsForEngine('custom-engine').some((c) => c.command === '/help')).toBe(true);

    expect(getQuickToolCommands('claude').map((c) => c.command)).toContain('/effort');
    expect(getQuickToolCommands('claude').map((c) => c.command)).toContain('/context');
    expect(getQuickToolCommands('codex').map((c) => c.command)).toContain('/resume');
    expect(getQuickToolCommands('codex').map((c) => c.command)).toContain('/fast');
    expect(getQuickToolCommands('agy').map((c) => c.command)).toContain('/plan');
    expect(getQuickToolCommands('antigravity_cli').map((c) => c.command)).toContain('/goal');
    expect(getQuickToolCommands('opencode').map((c) => c.command)).toContain('/undo');
    expect(getQuickToolCommands('pi').map((c) => c.command)).toContain('/tree');
    expect(getQuickToolCommands('omp').map((c) => c.command)).toContain('/fork');
    expect(getQuickToolCommands('zcode').map((c) => c.command)).toContain('/expert');
    expect(getQuickToolCommands('shell')).toEqual([]);
    expect(getQuickToolCommands(undefined).map((c) => c.command)).toEqual(['/status', '/help']);

    expect(isInteractiveSlashPrompt('/effort')).toBe(true);
    expect(isInteractiveSlashPrompt('/effort high')).toBe(false);
    expect(isInteractiveSlashPrompt('/agent')).toBe(true);
    expect(isInteractiveSlashPrompt('/agents')).toBe(true);
    expect(isInteractiveSlashPrompt('/approvals')).toBe(true);
    expect(isInteractiveSlashPrompt('/fork')).toBe(true);
    expect(isInteractiveSlashPrompt('/resume')).toBe(true);
    expect(isInteractiveSlashPrompt('')).toBe(false);
  });

  it('filters slash commands cleanly and sorts prefix matches ahead of description/label matches', () => {
    expect(extractSlashQuery('/a\nb')).toBeNull();
    expect(filterSlashCommands('claude', 'hello')).toEqual([]);
    expect(filterSlashCommands('claude', '/')).toEqual(getSlashCommandsForEngine('claude'));

    // '会话' matches /resume label (non-prefix) and 'r' matches /review (prefix) and /clear (non-prefix)
    const rMatches = filterSlashCommands('claude', '/r');
    expect(rMatches.map((c) => c.command).slice(0, 2)).toEqual(['/review', '/resume']);
    expect(rMatches.some((c) => c.command === '/clear')).toBe(true);

    // Description match only
    const descMatches = filterSlashCommands('codex', '/default.rules');
    expect(descMatches.map((c) => c.command)).toEqual(['/permissions']);

    // Reverse sort comparison branch (non-prefix before prefix in source order)
    const fMatches = filterSlashCommands('claude', '/f');
    expect(fMatches[0]?.command).toBe('/fast');
    expect(fMatches.some((c) => c.command === '/effort')).toBe(true);
  });
});

describe('agent-choice: Claude Code & Codex interactive prompt detection and full branches', () => {
  it('parses Claude Code permission prompt, plan approval, and Unicode ballot checkboxes', () => {
    const permScreen = [
      'Do you want to proceed?',
      '❯ 1. Allow once',
      '  2. Allow for this session',
      '  3. Always allow',
      "  4. Don't allow",
      'Esc to go back',
    ].join('\n');
    const perm = parseTerminalChoicePrompt(permScreen);
    expect(perm?.kind).toBe('approval');
    expect(perm?.options.map((o) => o.tone)).toEqual(['confirm', 'confirm', 'confirm', 'danger']);

    const planScreen = [
      'Would you like to proceed?',
      '  1. Yes, auto-accept edits',
      '  2. Yes, manually approve edits',
      '  3. Keep planning',
      '  4. Type here to tell Claude what to change',
      'Press enter to confirm or esc to cancel',
    ].join('\n');
    const plan = parseTerminalChoicePrompt(planScreen);
    expect(plan?.kind).toBe('approval');
    expect(plan?.cursorIndex).toBeNull();
    expect(plan?.options[0]?.keys).toEqual(['1']);
    expect(plan?.options[2]?.tone).toBe('neutral');
    expect(plan?.options[3]?.isOther).toBe(true);

    const ballotScreen = ['Select checks to run:', '❯ ☐ Unit tests', '  ☑ Typecheck', '  ☒ Lint'].join('\n');
    const ballot = parseTerminalChoicePrompt(ballotScreen);
    expect(ballot?.multiSelect).toBe(true);
    expect(ballot?.options.map((o) => o.checked)).toEqual([false, true, true]);
  });

  it('parses Codex approval prompts, wrapped descriptions, /model, /approvals, and Apply patch', () => {
    const codexExec = [
      'Would you like to run the following command?',
      '$ pnpm test',
      '› 1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with",
      '     pnpm test (p)',
      '  3. No, and tell Codex what to do differently (esc)',
      'Press enter to confirm or esc to cancel',
    ].join('\n');
    const execPrompt = parseTerminalChoicePrompt(codexExec);
    expect(execPrompt?.kind).toBe('approval');
    expect(execPrompt?.title).toBe('Would you like to run the following command?');
    expect(execPrompt?.options[1]?.description).toBe('pnpm test (p)');
    expect(execPrompt?.options[2]?.tone).toBe('danger');
    expect(execPrompt?.options[2]?.explicitKey).toBe('esc');

    const codexModel = [
      'Select Model and Effort',
      'Access legacy models by running codex -m <name>',
      '› 1. gpt-5.4',
      '     Latest frontier coding model',
      '  2. (Recommended) gpt-6-astra',
      '  3. gpt-5.3-codex (推荐)',
      'Press enter to confirm or esc to cancel',
      'context: 42% left',
    ].join('\n');
    const modelPrompt = parseTerminalChoicePrompt(codexModel);
    expect(modelPrompt?.kind).toBe('question');
    expect(modelPrompt?.title).toBe('Select Model and Effort');
    expect(modelPrompt?.options[1]).toMatchObject({ label: 'gpt-6-astra', recommended: true });
    expect(modelPrompt?.options[2]).toMatchObject({ label: 'gpt-5.3-codex', recommended: true });

    const codexApprovals = [
      'Update Permissions',
      '  1. Read Only',
      '› 2. Auto',
      '  3. Full Access',
      'Press enter to confirm or esc to cancel',
    ].join('\n');
    const approvalsPrompt = parseTerminalChoicePrompt(codexApprovals);
    expect(approvalsPrompt?.title).toBe('Update Permissions');
    expect(approvalsPrompt?.options).toHaveLength(3);

    const patchYn = 'Apply patch? (y/n)';
    const patchPrompt = parseTerminalChoicePrompt(patchYn);
    expect(patchPrompt?.kind).toBe('confirm');
    expect(patchPrompt?.title).toBe('Apply patch?');
  });

  it('covers numbered, checkbox, radio, arrow-cursor, Y/N, and empty screen edge cases', () => {
    expect(parseTerminalChoicePrompt('')).toBeNull();
    expect(parseTerminalChoicePrompt('╭───╮\n╰───╯\nEsc to cancel')).toBeNull();

    // Two numbered groups + invalid num + gap > 3 + footer inside list + non-consecutive after valid group
    const multiNumbered = [
      '1. Old A',
      '2. Old B',
      '4. After valid',
      '1. Only one',
      '99. Ignored',
      '1. Gap A',
      'l1',
      'l2',
      'l3',
      '2. Gap B',
      '1. Group A',
      '2. Group B',
      '1. Final A',
      'Esc to cancel',
      '2. Final B',
    ].join('\n');
    const picked = parseTerminalChoicePrompt(multiNumbered);
    expect(picked?.options.map((o) => o.label)).toEqual(['Final A', 'Final B']);
    expect(parseTerminalChoicePrompt('1. Only A\n2. Only B')?.title).toBe('请选择下一步操作');

    // Numbered group too far from bottom (>10 trailing lines) falls through to null
    const farNumbered = [
      '1. Far A',
      '2. Far B',
      ...Array.from({ length: 11 }, (_, i) => `output line ${i}`),
    ].join('\n');
    expect(parseTerminalChoicePrompt(farNumbered)).toBeNull();

    // Plain checkbox list with footer line and Other option
    const cbScreen = [
      'Pick flags:',
      '  [ ] Alpha',
      '  Space to toggle',
      '  [✓] Beta',
      '  [ ] Other custom',
      'Space to toggle',
    ].join('\n');
    const cb = parseTerminalChoicePrompt(cbScreen);
    expect(cb?.multiSelect).toBe(true);
    expect(cb?.cursorIndex).toBe(0);
    expect(cb?.options[1]?.checked).toBe(true);
    expect(cb?.options[2]?.isOther).toBe(true);

    // Radio list with no selected item falls through
    expect(parseTerminalChoicePrompt('Choose:\n  ○ One\n  ○ Two')).toBeNull();

    // Radio list with footer/status lines between options and Other option
    const radioScreen = [
      'Choose mode:',
      '  ● Allow all (y)',
      '  bypass permissions',
      '  ○ Other option',
      'bypass permissions',
    ].join('\n');
    const radio = parseTerminalChoicePrompt(radioScreen);
    expect(radio?.options[0]?.explicitKey).toBe('y');
    expect(radio?.options[1]?.isOther).toBe(true);

    // Unnumbered arrow-cursor menu skipping composer placeholder, long line, footer/status, subtitles, and Other
    const arrowScreen = [
      'Header question?',
      '    Option A',
      '      Subtitle A',
      '  ❯ Other',
      '      Subtitle B',
      '',
      '    Option C',
      '      Subtitle C',
      '    ' + 'z'.repeat(115),
      '  bypass permissions',
      `> ${'x'.repeat(125)}`,
      '> Try asking something',
    ].join('\n');
    const arrow = parseTerminalChoicePrompt(arrowScreen);
    expect(arrow?.options.map((o) => o.label)).toEqual(['Option A', 'Other', 'Option C']);
    expect(arrow?.options[0]?.description).toBe('Subtitle A');
    expect(arrow?.options[1]?.description).toBe('Subtitle B');
    expect(arrow?.options[1]?.isOther).toBe(true);
    expect(arrow?.options[2]?.description).toBe('Subtitle C');

    // Arrow scan stops upward on decorative line and covers same-indent sibling + non-footer trailing line
    const arrowBounded = [
      '────────────────────',
      '    Above A',
      '  ❯ Current B',
      '',
      'Unaligned trailing prose',
    ].join('\n');
    const bounded = parseTerminalChoicePrompt(arrowBounded);
    expect(bounded?.options.map((o) => o.label)).toEqual(['Above A', 'Current B']);

    const arrowSameIndent = ['  Above', '  ❯   Current', '   NotAligned'].join('\n');
    expect(parseTerminalChoicePrompt(arrowSameIndent)?.options.map((o) => o.label)).toEqual([
      'Above',
      'Current',
    ]);

    // Arrow scan peeking across blank line hits isAlignedOption returning false for status line
    const arrowPeekStatus = ['    Alpha', '  ❯ Beta', '', '    bypass permissions', 'note'].join('\n');
    expect(parseTerminalChoicePrompt(arrowPeekStatus)?.options.map((o) => o.label)).toEqual([
      'Alpha',
      'Beta',
    ]);

    // Arrow scan skips embedded status line near bottom and hits decorative/footer upward break
    const arrowStatusAbove = [
      '  Esc to cancel',
      '  Option One',
      '❯ Option Two',
      '  plan mode',
      'non-footer bottom line',
    ].join('\n');
    expect(parseTerminalChoicePrompt(arrowStatusAbove)?.options.map((o) => o.label)).toEqual([
      'Option One',
      'Option Two',
    ]);

    // Arrow upward hits non-aligned line and subtitle ignores decorative/footer
    const arrowNonAlignedAbove = ['not aligned prose', '    First', '  ❯ Second', '      ────'].join('\n');
    expect(parseTerminalChoicePrompt(arrowNonAlignedAbove)?.options.map((o) => o.label)).toEqual([
      'First',
      'Second',
    ]);

    // Decorative separator above context breaks context walk cleanly
    const ctxDecor = ['old noise', '──────', 'Context line', 'Do you approve?', '1. Yes', '2. No'].join('\n');
    const ctxPrompt = parseTerminalChoicePrompt(ctxDecor);
    expect(ctxPrompt?.contextLines).toEqual(['Context line']);

    // Y/N with lowercase default No [y/N]
    const ynDefaultNo = parseTerminalChoicePrompt('Delete cache? [y/N]');
    expect(ynDefaultNo?.options[0]?.recommended).toBe(false);
    expect(ynDefaultNo?.options[1]?.recommended).toBe(true);

    // Y/N scan skips decorative, blank, and footer lines
    const ynSkip = ['Prompt? [Y/n]', '', '────', 'Esc to cancel', 'trailing note'].join('\n');
    expect(parseTerminalChoicePrompt(ynSkip)?.kind).toBe('confirm');

    // Non-question title fallback when no line ends with ? or keyword
    const plainTitle = ['Summary info', '1. One', '2. Two'].join('\n');
    expect(parseTerminalChoicePrompt(plainTitle)?.title).toBe('Summary info');

    // Bare cursor status line at bottom
    expect(parseTerminalChoicePrompt('❯\n1. Alpha\n2. Beta')?.options).toHaveLength(2);
    // Arrow menu stopping upward on blank line & decorative line, and downward on decorative line
    expect(
      parseTerminalChoicePrompt('header\n\n  Alpha\n❯ Beta\n  Gamma\n? for shortcuts')?.options,
    ).toHaveLength(3);
  });

  it('covers key builders for null cursorIndex, >9 number, and multi-select toggle-off', () => {
    expect(buildSingleSelectKeys(0, null)).toEqual(['enter']);
    expect(buildSingleSelectKeys(2, null)).toEqual(['down', 'down', 'enter']);
    expect(buildSingleSelectKeys(0, null, { number: 12 })).toEqual(['enter']);
    expect(buildCursorFocusKeys(2, null)).toEqual(['down', 'down']);

    const opts = [
      { id: '0', index: 0, label: 'A', checked: true, keys: ['1'] },
      { id: '1', index: 1, label: 'B', checked: false, keys: ['2'] },
      { id: '2', index: 2, label: 'C', checked: true, keys: ['3'] },
    ];
    expect(buildMultiSelectKeys([1], opts, 2)).toEqual([
      'up',
      'up',
      'space',
      'down',
      'space',
      'down',
      'space',
      'enter',
    ]);
    expect(buildMultiSelectKeys([0, 2], opts, null)).toEqual(['enter']);
  });

  it('detects Codex request_user_input and Claude AskUserQuestion edge cases + fallbacks', () => {
    // Non-matching / stale / malformed items (system item AFTER user hits `if (item.kind !== 'turn') continue`)
    expect(
      hasPendingQuestionTool([
        { kind: 'user', seq: 1, timestamp: '2026-12-20T00:00:00Z', text: 'hi' },
        { kind: 'system', seq: 2, timestamp: '2026-12-20T00:00:00Z', level: 'info', text: 'note' },
      ]),
    ).toBe(false);

    const invalidToolTurn = makeTurn([
      {
        kind: 'tool',
        id: 't1',
        tool: { toolId: 'c1', toolName: 'request_user_input', input: '{bad json', status: 'running' },
      },
    ]);
    expect(
      detectAgentChoicePrompt({
        items: [invalidToolTurn],
        screenText: '1. Yes\n2. No',
        agentStatus: 'blocked',
      })?.kind,
    ).toBe('approval');

    const emptyToolTurn = makeTurn([
      {
        kind: 'tool',
        id: 't1',
        tool: { toolId: 'c1', toolName: 'request_user_input', input: '   ', status: 'running' },
      },
    ]);
    expect(
      detectAgentChoicePrompt({ items: [emptyToolTurn], screenText: '', agentStatus: 'blocked' })?.kind,
    ).toBe('approval');

    const malformedEntriesTurn = makeTurn([
      {
        kind: 'tool',
        id: 't1',
        tool: {
          toolId: 'c1',
          toolName: 'AskUserQuestion',
          status: 'running',
          input: JSON.stringify({
            questions: [
              null,
              { question: '', options: ['A'] },
              { prompt: 'No valid opts', options: [123, { description: 'missing label' }] },
              {
                title: 'First Q',
                header: 'H1',
                multi_select: true,
                options: [{ title: 'Opt A', description: 'Desc A' }, { value: 'Other' }],
              },
              {
                prompt: 'Second matched question here',
                options: [{ label: 'Pick 1' }, 'Pick 2'],
              },
            ],
          }),
        },
      },
      { kind: 'text', id: 'txt_ws', text: '   ' },
    ]);

    const multiPrompt = detectAgentChoicePrompt({
      items: [malformedEntriesTurn],
      screenText: 'Second matched question here\n❯ [x] 1. Pick 1\n  [ ] 2. Pick 2',
      agentStatus: 'working',
    });
    expect(multiPrompt?.source).toBe('transcript');
    expect(multiPrompt?.title).toBe('Second matched question here');
    expect(multiPrompt?.contextLines).toEqual(['第 2 / 2 个问题']);
    expect(multiPrompt?.multiSelect).toBe(true);
    expect(multiPrompt?.options[0]?.checked).toBe(true);

    // Single-object shape (not wrapped in questions[]) + existing Other option
    const singleObjTurn = makeTurn([
      {
        kind: 'tool',
        id: 't1',
        tool: {
          toolId: 'c2',
          toolName: 'request_user_input',
          status: 'running',
          input: JSON.stringify({
            question: 'Choose strategy',
            options: [{ label: 'Fast' }, { label: 'Other' }],
          }),
        },
      },
    ]);
    const singlePrompt = detectAgentChoicePrompt({
      items: [singleObjTurn],
      screenText: '',
      agentStatus: undefined,
    });
    expect(singlePrompt?.options).toHaveLength(2);
    expect(singlePrompt?.options[1]?.isOther).toBe(true);

    // Unrelated JSON object shape falls through to blocked approval fallback
    const noQuestionsTurn = makeTurn([
      {
        kind: 'tool',
        id: 't1',
        tool: { toolId: 'c3', toolName: 'ask_question', status: 'running', input: '{}' },
      },
    ]);
    expect(
      detectAgentChoicePrompt({ items: [noQuestionsTurn], screenText: '', agentStatus: 'blocked' })?.kind,
    ).toBe('approval');

    // Non-question running tool + completed tool skipped
    const nonQuestionTurn = makeTurn([
      {
        kind: 'tool',
        id: 't0',
        tool: { toolId: 'c0', toolName: 'AskUserQuestion', status: 'done', input: '{}' },
      },
      {
        kind: 'tool',
        id: 't1',
        tool: { toolId: 'c1', toolName: 'Bash', status: 'running', input: '{}' },
      },
    ]);
    expect(hasPendingQuestionTool([nonQuestionTurn])).toBe(false);

    // forceParseScreen empty / without interactiveTitle
    expect(
      detectAgentChoicePrompt({ items: [], screenText: '   ', agentStatus: 'idle', forceParseScreen: true }),
    ).toBeNull();
    const genericInteractive = detectAgentChoicePrompt({
      items: [],
      screenText: 'Plain menu text',
      agentStatus: 'idle',
      forceParseScreen: true,
    });
    expect(genericInteractive).toMatchObject({
      kind: 'interactive',
      title: '终端交互菜单',
      header: '交互设置',
    });

    // blocked fallback with empty screen and with multi-line excerpt
    const emptyBlocked = detectAgentChoicePrompt({ items: [], screenText: '', agentStatus: 'blocked' });
    expect(emptyBlocked?.title).toBe('Agent 等待你的确认');
    expect(emptyBlocked?.contextLines).toEqual([]);
    expect(emptyBlocked?.rawScreen).toBeUndefined();

    const multiLineBlocked = detectAgentChoicePrompt({
      items: [],
      screenText: 'Line 1\nLine 2\nConfirm action',
      agentStatus: 'blocked',
    });
    expect(multiLineBlocked?.title).toBe('Confirm action');
    expect(multiLineBlocked?.contextLines).toEqual(['Line 1', 'Line 2']);

    // Multi-question unmatched screen stays on first question; already has Other option omitted duplication
    const unmatchedQ = detectAgentChoicePrompt({
      items: [malformedEntriesTurn],
      screenText: 'unrelated screen',
      agentStatus: 'working',
    });
    expect(unmatchedQ?.title).toBe('First Q');
  });
});

describe('agent-groups: full classification, review, project grouping, and sorting branches', () => {
  it('covers collapse defaults, viewed timestamps, review/unread checks, and status classifiers', () => {
    expect(isGroupCollapsedByDefault('herdr:idle')).toBe(true);
    expect(isGroupCollapsedByDefault('herdr:blocked')).toBe(false);

    expect(computeViewedTimestamp(undefined, 1000)).toBe(1000);
    expect(computeViewedTimestamp(makeAgent({ paneId: 'p1' }), 1000)).toBe(1000);
    expect(computeViewedTimestamp(makeAgent({ paneId: 'p1', lastActivityAt: 'bad-date' }), 1000)).toBe(1000);
    const futureIso = '2026-12-25T00:00:00Z';
    expect(computeViewedTimestamp(makeAgent({ paneId: 'p1', lastActivityAt: futureIso }), 1000)).toBe(
      Date.parse(futureIso),
    );

    const doneNoTs = makeAgent({ paneId: 'p1', agentStatus: 'done' });
    const doneBadTs = makeAgent({ paneId: 'p2', agentStatus: 'done', lastActivityAt: 'invalid' });
    const doneTs = makeAgent({
      paneId: 'p3',
      agentStatus: 'done',
      lastActivityAt: '2026-12-20T00:00:00Z',
    });
    expect(isAgentReviewedDone(makeAgent({ paneId: 'p0', agentStatus: 'working' }), 100)).toBe(false);
    expect(isAgentReviewedDone(doneNoTs, undefined)).toBe(false);
    expect(isAgentReviewedDone(doneNoTs, 100)).toBe(true);
    expect(isAgentReviewedDone(doneBadTs, 100)).toBe(true);
    expect(isAgentReviewedDone(doneTs, Date.parse('2026-12-20T00:00:00Z'))).toBe(true);
    expect(isAgentReviewedDone(doneTs, Date.parse('2026-12-19T00:00:00Z'))).toBe(false);

    expect(classifyHerdrAgentGroup(doneNoTs, 100)).toBe('idle');
    expect(classifyHerdrAgentGroup(doneNoTs, undefined)).toBe('done');
    expect(classifyHerdrStatus('blocked')).toBe('blocked');
    expect(classifyHerdrStatus('working')).toBe('working');
    expect(classifyHerdrStatus('done')).toBe('done');
    expect(classifyHerdrStatus('unknown')).toBe('idle');
    expect(classifySessionStatus('running')).toBe('working');
    expect(classifySessionStatus('error')).toBe('error');
    expect(classifySessionStatus('idle')).toBe('done');

    const nowMs = Date.parse('2026-12-20T12:00:00Z');
    expect(isAgentUnreadDone(makeAgent({ paneId: 'p0', agentStatus: 'idle' }), undefined, nowMs)).toBe(false);
    expect(isAgentUnreadDone(doneNoTs, undefined, nowMs)).toBe(false);
    expect(isAgentUnreadDone(doneBadTs, undefined, nowMs)).toBe(false);
    expect(isAgentUnreadDone(doneTs, undefined, nowMs)).toBe(true);
    expect(isAgentUnreadDone(doneTs, undefined, nowMs + 48 * 3600 * 1000)).toBe(false);
    expect(isAgentUnreadDone(doneTs, Date.parse('2026-12-19T12:00:00Z'), nowMs)).toBe(true);
    expect(isAgentUnreadDone(doneTs, Date.parse('2026-12-20T12:00:00Z'), nowMs)).toBe(false);
    expect(countUnreadDoneAgents([doneTs, doneNoTs], {}, nowMs)).toBe(1);
  });

  it('groups, counts, and sorts Herdr agents and managed sessions across tie-breakers', () => {
    const homeAlpha = ['', 'home', 'dev', 'alpha'].join('/');
    const usersBeta = ['', 'Users', 'dev', 'beta'].join('/');
    const a1 = makeAgent({ paneId: 'p1', agentStatus: 'idle', cwd: `${homeAlpha}///`, focused: false });
    const a2 = makeAgent({ paneId: 'p2', agentStatus: 'idle', cwd: homeAlpha, focused: true });
    const a3 = makeAgent({
      paneId: 'p3',
      agentStatus: 'working',
      cwd: usersBeta,
      lastActivityAt: '2026-12-20T01:00:00Z',
    });
    const a4 = makeAgent({
      paneId: 'p4',
      agentStatus: 'blocked',
      cwd: '/',
      workspaceId: 'ws-root',
      workspaceLabel: 'RootWS',
      lastActivityAt: '2026-12-20T02:00:00Z',
    });
    const a5 = makeAgent({
      paneId: 'p5',
      agentStatus: 'done',
      cwd: '',
      workspaceId: '',
      workspaceLabel: '',
      lastActivityAt: '2026-12-20T03:00:00Z',
    });
    const a6 = makeAgent({ paneId: 'p6', agentStatus: 'working', cwd: '/workspace/gamma' });
    const a7 = makeAgent({ paneId: 'p7', agentStatus: 'working', cwd: '/workspace/gamma' });

    expect(groupHerdrAgents([a1, a2, a3, a4, a5, a6, a7], 'working').map((b) => b.meta.id)).toEqual([
      'working',
    ]);
    expect(sortHerdrAgentsByPriority([a1, a2, a4]).map((a) => a.paneId)).toEqual(['p4', 'p2', 'p1']);
    expect(sortHerdrAgentsByPriority([a2, a1]).map((a) => a.paneId)).toEqual(['p2', 'p1']);
    expect(countHerdrAgentGroups([a1, a2, a4])).toHaveLength(2);

    const projects = groupHerdrAgentsByProject([a1, a2, a3, a4, a5, a6, a7]);
    expect(projects[0]?.hasBlocked).toBe(true);
    expect(projects[0]?.label).toBe('workspace');
    expect(projects[1]?.hasWorking).toBe(true);
    expect(projects.find((p) => p.projectKey === homeAlpha)?.shortPath).toBe('~/alpha');
    expect(projects.find((p) => p.projectKey === usersBeta)?.shortPath).toBe('~/beta');
    expect(projects.find((p) => p.projectKey === 'default')?.label).toBe('workspace');
    expect(groupHerdrAgentsByProject([a1, a4], 'blocked')).toHaveLength(1);

    // Same-project urgency ordering
    const mixed = groupHerdrAgentsByProject([
      makeAgent({ paneId: 'x1', agentStatus: 'idle', cwd: '/workspace/m' }),
      makeAgent({ paneId: 'x2', agentStatus: 'blocked', cwd: '/workspace/m' }),
    ]);
    expect(mixed[0]?.items.map((a) => a.paneId)).toEqual(['x2', 'x1']);

    // Managed session grouping and timestamp tie-breakers
    const s1 = makeSession({ id: 's1', status: 'error', updatedAt: 'invalid' });
    const s2 = makeSession({ id: 's2', status: 'error', updatedAt: '2026-12-20T05:00:00Z' });
    const s3 = makeSession({ id: 's3', status: 'error', updatedAt: '2026-12-20T06:00:00Z' });
    const s4 = makeSession({ id: 's4', status: 'error', updatedAt: '2026-12-20T06:00:00Z' });
    const s5 = makeSession({ id: 's5', status: 'running', updatedAt: 'invalid' });
    const s6 = makeSession({ id: 's6', status: 'idle' });
    const grouped = groupManagedSessions([s1, s2, s3, s4, s5, s6]);
    expect(grouped.map((g) => g.meta.id)).toEqual(['error', 'working', 'done']);
    expect(grouped[0]?.items.map((s) => s.id)).toEqual(['s3', 's4', 's2', 's1']);
    expect(groupManagedSessions([s1, s5, s6], 'working')).toHaveLength(1);
    // Reverse finite vs non-finite pair
    expect(groupManagedSessions([s2, s1]).flatMap((g) => g.items.map((s) => s.id))).toEqual(['s2', 's1']);
  });
});

describe('cli-permissions, herdr-clear, and herdr-queue edge branches', () => {
  it('resolves engines, presets, and wrapped command suggestions for AGY, Claude, and Codex', () => {
    expect(resolvePermissionEngine('AGY')).toBe('agy');
    expect(resolvePermissionEngine('antigravity')).toBe('agy');
    expect(resolvePermissionEngine('antigravity_cli')).toBe('agy');
    expect(resolvePermissionEngine('Claude')).toBe('claude');
    expect(resolvePermissionEngine('codex')).toBe('codex');
    expect(resolvePermissionEngine('opencode')).toBeNull();
    expect(resolvePermissionEngine(undefined)).toBeNull();

    expect(getPermissionPresets('agy', 'allow').length).toBeGreaterThan(0);
    expect(getPermissionPresets('agy', 'deny').length).toBeGreaterThan(0);
    expect(getPermissionPresets('claude', 'allow').map((p) => p.rule)).toEqual(
      expect.arrayContaining(['Write', 'Glob', 'Grep']),
    );
    expect(getPermissionPresets('claude', 'deny').map((p) => p.rule)).toContain('Bash(git push --force*)');
    expect(getPermissionPresets('codex', 'allow').map((p) => p.rule)).toEqual(
      expect.arrayContaining(['git log', 'make']),
    );
    expect(getPermissionPresets('codex', 'deny').map((p) => p.rule)).toContain('git push --force');

    expect(buildWrappedCommandSuggestion('claude', '')).toBeNull();
    expect(buildWrappedCommandSuggestion('codex', 'git status')).toBeNull();
    expect(buildWrappedCommandSuggestion('agy', 'make')).toBe('command(make)');
    expect(buildWrappedCommandSuggestion('claude', 'NotebookEdit')).toBeNull();
    expect(buildWrappedCommandSuggestion('claude', 'Agent')).toBeNull();
    expect(buildWrappedCommandSuggestion('claude', 'Task')).toBeNull();
    expect(buildWrappedCommandSuggestion('claude', 'TodoWrite')).toBeNull();
    expect(buildWrappedCommandSuggestion('claude', 'Skill')).toBeNull();
    expect(buildWrappedCommandSuggestion('claude', 'Bash')).toBeNull();
    expect(buildWrappedCommandSuggestion('claude', 'npm test')).toBe('Bash(npm test)');
  });

  it('handles herdr-clear normal same-target, forceFull, and guarded plans', () => {
    expect(isClearContextCommand('/clear')).toBe(true);
    expect(isClearContextCommand('/new')).toBe(true);
    expect(isClearContextCommand('/new topic')).toBe(false);

    expect(
      resolveHerdrTranscriptLoadPlan({
        paneId: 'w1:p1',
        nativeSessionId: 's1',
        loadedKey: 'w1:p1:s1',
        currentLastSeq: 12,
        forceFull: false,
      }),
    ).toEqual({ kind: 'normal', loadKey: 'w1:p1:s1', sinceSeq: 12, clearGuard: false });

    expect(
      resolveHerdrTranscriptLoadPlan({
        paneId: 'w1:p1',
        nativeSessionId: undefined,
        loadedKey: 'w1:p1:s1',
        currentLastSeq: 12,
        forceFull: true,
      }),
    ).toEqual({ kind: 'normal', loadKey: 'w1:p1:', sinceSeq: 0, clearGuard: false });

    expect(
      resolveHerdrTranscriptLoadPlan({
        paneId: 'w1:p1',
        nativeSessionId: 's2',
        loadedKey: 'w1:p1:s1',
        currentLastSeq: 20,
        forceFull: false,
        guard: { oldSessionId: 's1', baselineSeq: 10, clearedAtMs: 0 },
      }),
    ).toEqual({ kind: 'normal', loadKey: 'w1:p1:s2', sinceSeq: 0, clearGuard: true });

    expect(
      resolveHerdrTranscriptLoadPlan({
        paneId: 'w1:p1',
        nativeSessionId: 's1',
        loadedKey: 'w1:p1:s1',
        currentLastSeq: 20,
        forceFull: false,
        guard: { oldSessionId: 's1', baselineSeq: 10, clearedAtMs: 0 },
      }),
    ).toEqual({ kind: 'guarded_old_session', loadKey: 'w1:p1:s1', sinceSeq: 20 });
  });

  it('handles herdr-queue when localStorage is empty, unavailable, or loaded timestamps are invalid', () => {
    localStorage.clear();
    expect(loadQueuedHerdrMsgs()).toEqual({});
    vi.stubGlobal('localStorage', undefined);
    expect(loadQueuedHerdrMsgs()).toEqual({});
    expect(() => saveQueuedHerdrMsgs({ p1: [{ createdAt: 1 }] })).not.toThrow();

    const queued: ReconcilableQueuedMessage[] = [
      { text: 'hello', baseUserSeq: 1, status: 'queued', createdAt: 1000 },
    ];
    const items: TimelineItem[] = [
      { kind: 'system', seq: 1, timestamp: 'not-a-date-alpha', level: 'info', text: 'a' },
      { kind: 'system', seq: 2, timestamp: 'not-a-date-beta', level: 'info', text: 'b' },
    ];
    expect(reconcileQueuedMessages(queued, items)).toBe(queued);
  });
});

describe('timeline-groups: Claude Code & Codex tools, diffs, blocks, and usage telemetry', () => {
  it('sanitizes ANSI sequences and truncation tags cleanly', () => {
    expect(sanitizeDisplayText('')).toBe('');
    const dirty =
      '\x1b]0;title\x07\x1b]8;;https://example.com\x1b\\\x1bP123\x1b\\\x1b[31mhi\x1b[0m\x1b(B\x1b=\x1b\r\n\x00ok\n<truncated 42 bytes>\ntruncated 100 bytes>';
    const clean = sanitizeDisplayText(dirty);
    expect(clean).toContain('hi');
    expect(clean).toContain('ok');
    expect(clean).toContain('…（已省略 42 字节）…');
    expect(clean).toContain('…（已省略 100 字节）…');
  });

  it('cleans Codex mcp__ and functions. prefixes and maps Claude + Codex tool verbs', () => {
    expect(cleanRawToolName('default_api:read_file')).toBe('read_file');
    expect(cleanRawToolName('functions.exec_command')).toBe('exec_command');
    expect(cleanRawToolName('mcp__context7__resolve_library_id')).toBe('resolve_library_id');
    expect(cleanRawToolName('mcp_agy-fast_fast_apply_edits')).toBe('apply_edits');
    expect(cleanRawToolName('mcp_custom_lookup')).toBe('lookup');
    expect(cleanRawToolName('mcp_only_')).toBe('mcp_only_');

    expect(formatToolVerb('Read')).toBe('读取');
    expect(formatToolVerb('Edit')).toBe('修改');
    expect(formatToolVerb('NotebookEdit')).toBe('修改');
    expect(formatToolVerb('Write')).toBe('写入');
    expect(formatToolVerb('Bash')).toBe('终端');
    expect(formatToolVerb('exec_command')).toBe('终端');
    expect(formatToolVerb('shell_command')).toBe('终端');
    expect(formatToolVerb('write_stdin')).toBe('终端');
    expect(formatToolVerb('Glob')).toBe('搜索');
    expect(formatToolVerb('Grep')).toBe('搜索');
    expect(formatToolVerb('WebFetch')).toBe('搜索');
    expect(formatToolVerb('WebSearch')).toBe('搜索');
    expect(formatToolVerb('web_search')).toBe('搜索');
    expect(formatToolVerb('TodoWrite')).toBe('进度');
    expect(formatToolVerb('update_plan')).toBe('进度');
    expect(formatToolVerb('AskUserQuestion')).toBe('进度');
    expect(formatToolVerb('request_user_input')).toBe('进度');
    expect(formatToolVerb('Agent')).toBe('协作');
    expect(formatToolVerb('Task')).toBe('协作');
    expect(formatToolVerb('spawn_agent')).toBe('协作');
    expect(formatToolVerb('send_input')).toBe('协作');
    expect(formatToolVerb('wait_agent')).toBe('协作');
    expect(formatToolVerb('close_agent')).toBe('协作');
    expect(formatToolVerb('mcp__srv__custom_tool')).toBe('custom_tool');
  });

  it('describes every tool input format including Codex apply_patch and Claude NotebookEdit', () => {
    const emptyKnown = describeToolCall({ toolId: '1', toolName: 'Read', input: '{}', status: 'done' });
    expect(emptyKnown.target).toBe('Read');
    const emptyUnknown = describeToolCall({ toolId: '2', toolName: 'mystery', input: '', status: 'done' });
    expect(emptyUnknown.target).toBe('');

    // Codex raw apply_patch with >16 added lines (tests truncation + multiple files + @@)
    const manyAdds = Array.from({ length: 18 }, (_, i) => `+line ${i}`).join('\n');
    const rawPatch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@ -1,2 +1,2 @@',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '-old',
      manyAdds,
      '*** Add File: src/b.ts',
      '+new',
      '*** End Patch',
    ].join('\n');
    const patchDesc = describeToolCall({
      toolId: 'p1',
      toolName: 'apply_patch',
      input: rawPatch,
      status: 'done',
    });
    expect(patchDesc.target).toBe('src/a.ts'.split('/').pop() + ' 等 2 个文件');
    expect(patchDesc.diffStats).toEqual({ added: 19, removed: 1 });
    expect(patchDesc.diffHunks?.[0]?.truncated).toBe(true);

    // Codex apply_patch wrapped in JSON (patch + input keys) with zero hunk lines
    const jsonPatchEmpty = describeToolCall({
      toolId: 'p2',
      toolName: 'apply_patch',
      input: JSON.stringify({
        patch: '*** Begin Patch\n*** Delete File: /\n*** Delete File: old.ts\n*** End Patch',
      }),
      status: 'done',
    });
    expect(jsonPatchEmpty.target).toBe('old.ts');
    expect(jsonPatchEmpty.diffStats).toBeUndefined();
    expect(jsonPatchEmpty.diffHunks).toBeUndefined();

    const jsonPatchInput = describeToolCall({
      toolId: 'p3',
      toolName: 'apply_patch',
      input: JSON.stringify({ input: '*** Begin Patch\n+orphan\n*** End Patch' }),
      status: 'done',
    });
    expect(jsonPatchInput.target).toBe('apply_patch');

    // Non-patch JSON `patch` field falls through
    const nonPatchJson = describeToolCall({
      toolId: 'p4',
      toolName: 'apply_patch',
      input: JSON.stringify({ patch: 'plain note' }),
      status: 'done',
    });
    expect(nonPatchJson.target).toBe('patch: plain note');

    // Multi-file apply_edits (create + hunks + duplicate path + empty stats + non-string fields)
    const batchDesc = describeToolCall({
      toolId: 'b1',
      toolName: 'apply_edits',
      input: JSON.stringify({
        edits: [
          { path: '/repo/a.ts', create: 'export const x = 1;' },
          { path: '/repo/a.ts', hunks: [{ target: '1', replacement: '2' }] },
          { path: '/repo/b.ts', hunks: [{ target: 1, replacement: 2 }] },
        ],
      }),
      status: 'done',
    });
    expect(batchDesc.target).toBe('a.ts 等 2 个文件');
    expect(batchDesc.diffStats).toEqual({ added: 2, removed: 1 });

    const batchNoDiff = describeToolCall({
      toolId: 'b2',
      toolName: 'apply_edits',
      input: JSON.stringify({ edits: [{ path: '', hunks: [] }, { hunks: [] }] }),
      status: 'done',
    });
    expect(batchNoDiff.target).toBe('');
    expect(batchNoDiff.diffStats).toBeUndefined();
    expect(batchNoDiff.diffHunks).toBeUndefined();

    // Pure deletion exercises addedSlice empty-string filter branch
    expect(
      describeToolCall({
        toolId: 'e_del',
        toolName: 'edit_file',
        input: JSON.stringify({ Path: '/repo/d.ts', Target: 'remove me', Replacement: '' }),
        status: 'done',
      }).diffStats,
    ).toEqual({ added: 0, removed: 1 });

    // Single-file edits across key aliases
    expect(
      describeToolCall({
        toolId: 'e1',
        toolName: 'edit_file',
        input: JSON.stringify({ Path: '/repo/x.ts', Target: 'a\nb', Replacement: 'a\nc' }),
        status: 'done',
      }).diffStats,
    ).toEqual({ added: 1, removed: 1 });
    expect(
      describeToolCall({
        toolId: 'e2',
        toolName: 'Edit',
        input: JSON.stringify({ file_path: '/repo/y.ts', old_string: 'same', new_string: 'same' }),
        status: 'done',
      }).diffStats,
    ).toBeUndefined();
    expect(
      describeToolCall({
        toolId: 'e3',
        toolName: 'replace_file_content',
        input: JSON.stringify({ TargetContent: 'old', ReplacementContent: 'new' }),
        status: 'done',
      }).target,
    ).toBe('replace_file_content');

    // MultiEdit / Edits / ReplacementChunks
    expect(
      describeToolCall({
        toolId: 'm1',
        toolName: 'MultiEdit',
        input: JSON.stringify({
          filePath: '/repo/m.ts',
          edits: [
            { old_string: 'a', new_string: 'b' },
            { Target: 'c', Replacement: 'd' },
            { TargetContent: 'e', ReplacementContent: 'f' },
            {},
          ],
        }),
        status: 'done',
      }).diffStats,
    ).toEqual({ added: 3, removed: 3 });
    expect(
      describeToolCall({
        toolId: 'm2',
        toolName: 'edit_file',
        input: JSON.stringify({ Edits: [{ Target: 'x', Replacement: 'x' }] }),
        status: 'done',
      }).diffStats,
    ).toBeUndefined();
    expect(
      describeToolCall({
        toolId: 'm3',
        toolName: 'multi_replace_file_content',
        input: JSON.stringify({
          TargetFile: '/repo/z.ts',
          ReplacementChunks: [{ TargetContent: '1', ReplacementContent: '2' }],
        }),
        status: 'done',
      }).target,
    ).toBe('z.ts');

    // Write (both Content and content) & NotebookEdit
    expect(
      describeToolCall({
        toolId: 'w0',
        toolName: 'write_file',
        input: JSON.stringify({ Path: '/repo/cap.ts', Content: 'export const ok = true;' }),
        status: 'done',
      }).diffStats,
    ).toEqual({ added: 1, removed: 0 });
    expect(
      describeToolCall({
        toolId: 'w1',
        toolName: 'Write',
        input: JSON.stringify({ path: '/repo/new.ts', content: '' }),
        status: 'done',
      }).diffStats,
    ).toBeUndefined();
    expect(
      describeToolCall({
        toolId: 'w2',
        toolName: 'NotebookEdit',
        input: JSON.stringify({ notebook_path: '/repo/nb.ipynb', new_source: 'print(1)' }),
        status: 'done',
      }),
    ).toMatchObject({ verb: '修改', target: 'nb.ipynb', diffStats: { added: 1, removed: 0 } });

    // Shell commands + CommandLine + run_checks
    expect(
      describeToolCall({
        toolId: 's0',
        toolName: 'run_command',
        input: JSON.stringify({ CommandLine: 'pnpm test' }),
        status: 'done',
      }).target,
    ).toBe('pnpm test');
    expect(
      describeToolCall({
        toolId: 's1',
        toolName: 'exec_command',
        input: JSON.stringify({ cmd: 'git status' }),
        status: 'done',
      }).target,
    ).toBe('git status');
    expect(
      describeToolCall({
        toolId: 's2',
        toolName: 'shell_command',
        input: JSON.stringify({ command: 'ls -la ' + 'a'.repeat(60) }),
        status: 'done',
      }).target.endsWith('…'),
    ).toBe(true);
    expect(
      describeToolCall({
        toolId: 's3',
        toolName: 'run_checks',
        input: JSON.stringify({ commands: [{ command: 'pnpm lint' }, { command: '' }, {}] }),
        status: 'done',
      }).command,
    ).toBe('pnpm lint');

    // Read ranges & multi-path slices/outlines
    expect(
      describeToolCall({
        toolId: 'r1',
        toolName: 'read_file',
        input: JSON.stringify({ Path: '/repo/a.ts', StartLine: 10, EndLine: 20 }),
        status: 'done',
      }).target,
    ).toBe('a.ts:10-20');
    expect(
      describeToolCall({
        toolId: 'r2',
        toolName: 'Read',
        input: JSON.stringify({ file_path: '/repo/b.ts', offset: 5, limit: 10 }),
        status: 'done',
      }).target,
    ).toBe('b.ts:5-15');
    expect(
      describeToolCall({
        toolId: 'r3',
        toolName: 'read_file',
        input: JSON.stringify({ Path: '/repo/c.ts', StartLine: 8 }),
        status: 'done',
      }).target,
    ).toBe('c.ts:8+');
    expect(
      describeToolCall({
        toolId: 'r4',
        toolName: 'quick_outline',
        input: JSON.stringify({ paths: ['/repo/one.ts'] }),
        status: 'done',
      }).target,
    ).toBe('one.ts');
    expect(
      describeToolCall({
        toolId: 'r5',
        toolName: 'read_slices',
        input: JSON.stringify({ slices: [{ path: '/repo/a.ts' }, { path: '/repo/b.ts' }] }),
        status: 'done',
      }).target,
    ).toBe('a.ts 等 2 个文件');
    expect(
      describeToolCall({
        toolId: 'r6',
        toolName: 'read_slices',
        input: JSON.stringify({ outlines: ['/repo/o1.ts', '/repo/o2.ts'] }),
        status: 'done',
      }).target,
    ).toBe('o1.ts 等 2 个文件');

    // Search
    expect(
      describeToolCall({
        toolId: 'q1',
        toolName: 'batch_search',
        input: JSON.stringify({ queries: [{ pattern: 'foo' }, { pattern: 'bar' }, { pattern: 'baz' }] }),
        status: 'done',
      }).target,
    ).toBe('foo, bar 等 3 项');
    expect(
      describeToolCall({
        toolId: 'q2',
        toolName: 'batch_search',
        input: JSON.stringify({ queries: [{ pattern: 'only' }, {}] }),
        status: 'done',
      }).target,
    ).toBe('only');
    expect(
      describeToolCall({
        toolId: 'q3',
        toolName: 'web_search',
        input: JSON.stringify({ query: 'codex cli' }),
        status: 'done',
      }).target,
    ).toBe('codex cli');
    expect(
      describeToolCall({
        toolId: 'q4',
        toolName: 'Grep',
        input: JSON.stringify({ pattern: 'TODO' }),
        status: 'done',
      }).target,
    ).toBe('TODO');
    expect(
      describeToolCall({
        toolId: 'q5',
        toolName: 'WebFetch',
        input: JSON.stringify({ url: 'https://example.com' }),
        status: 'done',
      }).target,
    ).toBe('https://example.com');
    expect(
      describeToolCall({
        toolId: 'q6',
        toolName: 'search_web',
        input: JSON.stringify({ Query: 'claude code' }),
        status: 'done',
      }).target,
    ).toBe('claude code');

    // Plan / TodoWrite / update_plan / AskUserQuestion / request_user_input
    expect(
      describeToolCall({
        toolId: 'pl1',
        toolName: 'update_steps',
        input: JSON.stringify({ steps: [{ title: 'Plan A', status: 'in_progress' }] }),
        status: 'done',
      }).target,
    ).toBe('Plan A');
    expect(
      describeToolCall({
        toolId: 'pl2',
        toolName: 'update_plan',
        input: JSON.stringify({ plan: [{ step: 'Run tests', status: 'pending' }] }),
        status: 'done',
      }).target,
    ).toBe('Run tests');
    expect(
      describeToolCall({
        toolId: 'pl3',
        toolName: 'TodoWrite',
        input: JSON.stringify({ todos: [{ content: 'Fix bug', status: 'in_progress' }] }),
        status: 'done',
      }).target,
    ).toBe('Fix bug');
    expect(
      describeToolCall({
        toolId: 'pl4',
        toolName: 'update_plan',
        input: JSON.stringify({ plan: [{}] }),
        status: 'done',
      }).target,
    ).toBe('');
    expect(
      describeToolCall({
        toolId: 'aq1',
        toolName: 'AskUserQuestion',
        input: JSON.stringify({ questions: [{ question: 'Which branch?' }] }),
        status: 'done',
      }).target,
    ).toBe('Which branch?');
    expect(
      describeToolCall({
        toolId: 'aq2',
        toolName: 'request_user_input',
        input: JSON.stringify({ questions: [{ question: '  ' }] }),
        status: 'done',
      }).target,
    ).toBe('');
    expect(
      describeToolCall({
        toolId: 'aq3',
        toolName: 'request_user_input',
        input: JSON.stringify({ questions: [{}] }),
        status: 'done',
      }).target,
    ).toBe('');

    // Fallback labels + write_stdin + spawn_agent + generic object + raw plain text
    expect(
      describeToolCall({
        toolId: 'ag_role',
        toolName: 'invoke_subagent',
        input: JSON.stringify({ Role: 'scout' }),
        status: 'done',
      }).target,
    ).toBe('scout');
    expect(
      describeToolCall({
        toolId: 'ag_desc',
        toolName: 'Agent',
        input: JSON.stringify({ description: 'Audit diffs' }),
        status: 'done',
      }).target,
    ).toBe('Audit diffs');
    expect(
      describeToolCall({
        toolId: 'ag_sum',
        toolName: 'batch_search',
        input: JSON.stringify({ toolSummary: 'Search symbols' }),
        status: 'done',
      }).target,
    ).toBe('Search symbols');
    expect(
      describeToolCall({
        toolId: 'ag1',
        toolName: 'spawn_agent',
        input: JSON.stringify({ task_name: 'reviewer' }),
        status: 'done',
      }).target,
    ).toBe('reviewer');
    expect(
      describeToolCall({
        toolId: 'ag2',
        toolName: 'send_input',
        input: JSON.stringify({ message: 'continue work' }),
        status: 'done',
      }).target,
    ).toBe('continue work');
    expect(
      describeToolCall({
        toolId: 'ag3',
        toolName: 'write_stdin',
        input: JSON.stringify({ session_id: 1, chars: 'y\n' }),
        status: 'done',
      }).target,
    ).toBe('y');
    expect(
      describeToolCall({
        toolId: 'ag4',
        toolName: 'custom',
        input: JSON.stringify({ nested: { a: 1 } }),
        status: 'done',
      }),
    ).toEqual({ verb: 'custom', rawName: 'custom', target: '', cleanParams: undefined });
    expect(
      describeToolCall({
        toolId: 'ag5',
        toolName: 'custom',
        input: 'raw plain command',
        status: 'done',
      }).target,
    ).toBe('raw plain command');
  });

  it('builds turn blocks, summarizes activity blocks, groups steps, and formats usage metrics', () => {
    const blocks = buildTurnBlocks([
      { kind: 'thinking', id: 'th0', text: '   ' },
      { kind: 'thinking', id: 'th1', text: 'reason' },
      { kind: 'tool', id: 'tl1', tool: { toolId: '1', toolName: 'Read', input: '{}', status: 'done' } },
      { kind: 'note', id: 'n1', level: 'info', text: 'note' },
      { kind: 'tool', id: 'tl2', tool: { toolId: '2', toolName: 'Read', input: '{}', status: 'done' } },
      { kind: 'text', id: 'tx0', text: '   ' },
      { kind: 'text', id: 'tx1', text: 'hello' },
    ]);
    expect(blocks.map((b) => b.kind)).toEqual(['activity', 'note', 'activity', 'text']);

    expect(summarizeActivityBlock([{ kind: 'thinking', id: 'th1', text: 'x' }])).toMatchObject({
      headline: '思考',
      toolCount: 0,
      thinkingCount: 1,
    });
    expect(
      summarizeActivityBlock([
        { kind: 'tool', id: '1', tool: { toolId: '1', toolName: 'Read', input: '{}', status: 'running' } },
      ]),
    ).toMatchObject({ headline: '读取', hasRunning: true, toolCount: 1 });
    expect(
      summarizeActivityBlock([
        { kind: 'tool', id: '1', tool: { toolId: '1', toolName: 'unknown', input: '', status: 'error' } },
        {
          kind: 'tool',
          id: '2',
          tool: { toolId: '2', toolName: 'Edit', input: JSON.stringify({ path: 'a.ts' }), status: 'done' },
        },
        {
          kind: 'tool',
          id: '3',
          tool: { toolId: '3', toolName: 'Read', input: JSON.stringify({ path: 'b.ts' }), status: 'done' },
        },
        {
          kind: 'tool',
          id: '4',
          tool: { toolId: '4', toolName: 'Read', input: JSON.stringify({ path: 'b.ts' }), status: 'done' },
        },
      ]),
    ).toMatchObject({ hasError: true, targetsPreview: 'a.ts, b.ts' });

    const grouped = groupAssistantSteps([
      { kind: 'tool', id: '1', tool: { toolId: '1', toolName: 'Read', input: '{}', status: 'done' } },
      { kind: 'text', id: 't', tool: undefined, text: 'hi' } as never,
      { kind: 'tool', id: '2', tool: { toolId: '2', toolName: 'Read', input: '{}', status: 'done' } },
      { kind: 'tool', id: '3', tool: { toolId: '3', toolName: 'Edit', input: '{}', status: 'done' } },
    ]);
    expect(grouped.map((g) => g.kind)).toEqual(['step', 'step', 'tool_run']);

    expect(formatUsageCompact(undefined, 450)).toBe('450ms');
    expect(formatUsageCompact({ model: 'gpt-6-astra', decodeTps: 8.4, costUsd: 0.0042 }, 2500)).toBe(
      'gpt-6-astra · 8.4 tok/s · 2.5s · $0.0042',
    );
    expect(formatUsageCompact({ effectiveTps: 120, costUsd: 0.12 }, undefined)).toBe('120 tok/s · $0.12');
    expect(formatUsageCompact({ inputTokens: 1_500_000 })).toBe('1.5M/0 tok');
    expect(formatUsageCompact({ outputTokens: 2500 })).toBe('0/2.5k tok');

    expect(formatUsageTooltip(undefined)).toBe('');
    expect(
      formatUsageTooltip({
        inputTokens: 1200,
        cacheReadTokens: 300,
        ttftMs: 420,
        decodeTps: 90,
        costUsd: 0.0025,
      }),
    ).toBe('1.2k/0 tok · cache 300 · TTFT 420ms · decode 90 tok/s · $0.0025');
    expect(
      formatUsageTooltip({
        outputTokens: 500,
        effectiveTps: 50,
        costUsd: 0.25,
      }),
    ).toBe('0/500 tok · step 50 tok/s · $0.25');
  });
});
