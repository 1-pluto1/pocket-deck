import { describe, expect, it } from 'vitest';
import {
  buildCursorFocusKeys,
  buildMultiSelectKeys,
  buildSingleSelectKeys,
  detectAgentChoicePrompt,
  hasPendingQuestionTool,
  parseTerminalChoicePrompt,
} from '../lib/agent-choice';
import type { TimelineItem } from '../lib/chat-reducer';

describe('agent-choice parser and key builder', () => {
  it('parses Claude Code numbered approval menu with cursor and computes arrow+enter keys', () => {
    const screen = [
      '╭──────────────────────────────────────────────╮',
      '│ Bash command                                 │',
      '│   pnpm test                                  │',
      '│ Do you want to proceed?                      │',
      '│ ❯ 1. Yes                                     │',
      "│   2. Yes, and don't ask again for pnpm test  │",
      '│   3. No                                      │',
      '╰──────────────────────────────────────────────╯',
      'Esc to cancel · Tab to amend',
    ].join('\n');

    const prompt = parseTerminalChoicePrompt(screen);
    expect(prompt).not.toBeNull();
    expect(prompt!.kind).toBe('approval');
    expect(prompt!.title).toBe('Do you want to proceed?');
    expect(prompt!.contextLines).toContain('Bash command');
    expect(prompt!.contextLines).toContain('pnpm test');
    expect(prompt!.cursorIndex).toBe(0);
    expect(prompt!.options).toHaveLength(3);
    expect(prompt!.options[0]).toMatchObject({
      number: 1,
      label: 'Yes',
      selected: true,
      tone: 'confirm',
      keys: ['enter'],
    });
    expect(prompt!.options[1]).toMatchObject({
      number: 2,
      keys: ['down', 'enter'],
    });
    expect(prompt!.options[2]).toMatchObject({
      number: 3,
      label: 'No',
      tone: 'danger',
      keys: ['down', 'down', 'enter'],
    });
  });

  it('parses Codex approval menu with shifted cursor and inline hotkey hints', () => {
    const screen = [
      'Would you like to run the following command?',
      '$ git push origin main',
      '  1. Yes, proceed (y)',
      '› 2. Always allow git push (p)',
      '  3. No, tell Codex what to do differently (esc)',
    ].join('\n');

    const prompt = parseTerminalChoicePrompt(screen);
    expect(prompt).not.toBeNull();
    expect(prompt!.cursorIndex).toBe(1);
    expect(prompt!.options[0]?.keys).toEqual(['up', 'enter']);
    expect(prompt!.options[1]?.keys).toEqual(['enter']);
    expect(prompt!.options[2]?.keys).toEqual(['down', 'enter']);
    expect(prompt!.options[0]?.label).toBe('Yes, proceed');
    expect(prompt!.options[2]?.tone).toBe('danger');
  });

  it('parses unnumbered arrow-cursor menus cleanly', () => {
    const screen = [
      'Allow file write to src/index.ts?',
      '  Allow once',
      '❯ Always allow for this session',
      '  Deny',
      '↑/↓ to navigate · Enter to confirm',
    ].join('\n');

    const prompt = parseTerminalChoicePrompt(screen);
    expect(prompt).not.toBeNull();
    expect(prompt!.cursorIndex).toBe(1);
    expect(prompt!.options.map((o) => o.label)).toEqual([
      'Allow once',
      'Always allow for this session',
      'Deny',
    ]);
    expect(prompt!.options[0]?.keys).toEqual(['up', 'enter']);
    expect(prompt!.options[1]?.keys).toEqual(['enter']);
    expect(prompt!.options[2]?.keys).toEqual(['down', 'enter']);
  });

  it('parses checkbox multi-select prompts and computes minimal diff toggle keys', () => {
    const screen = [
      'Select features to enable:',
      '❯ [ ] 1. Dark mode (Recommended)',
      '  [x] 2. Notifications',
      '  [ ] 3. Auto sync',
    ].join('\n');

    const prompt = parseTerminalChoicePrompt(screen);
    expect(prompt).not.toBeNull();
    expect(prompt!.multiSelect).toBe(true);
    expect(prompt!.options[0]?.recommended).toBe(true);
    expect(prompt!.options[0]?.checked).toBe(false);
    expect(prompt!.options[1]?.checked).toBe(true);
    expect(prompt!.options[2]?.checked).toBe(false);

    // Desire indices [0, 2] -> toggle 0 (on), toggle 1 (off), toggle 2 (on), then enter
    const keys = buildMultiSelectKeys([0, 2], prompt!.options, prompt!.cursorIndex);
    expect(keys).toEqual(['space', 'down', 'space', 'down', 'space', 'enter']);
  });

  it('parses explicit Y/N confirmation prompts', () => {
    const screen = 'Apply patch to packages/daemon/src/server.ts? [Y/n]';
    const prompt = parseTerminalChoicePrompt(screen);
    expect(prompt).not.toBeNull();
    expect(prompt!.kind).toBe('confirm');
    expect(prompt!.title).toBe('Apply patch to packages/daemon/src/server.ts?');
    expect(prompt!.options[0]).toMatchObject({
      recommended: true,
      tone: 'confirm',
      keys: ['y', 'enter'],
    });
    expect(prompt!.options[1]).toMatchObject({
      recommended: false,
      tone: 'danger',
      keys: ['n', 'enter'],
    });
  });

  it('detects structured AGY ask_question and Claude AskUserQuestion tool calls and suppresses stale ones', () => {
    const activeItems: TimelineItem[] = [
      {
        kind: 'turn',
        turnId: 't1',
        startSeq: 1,
        timestamp: '2026-12-08T08:00:00Z',
        engine: 'agy',
        mode: 'default',
        status: 'streaming',
        steps: [
          {
            kind: 'tool',
            id: 'tool_q1',
            tool: {
              toolId: 'call_1',
              toolName: 'default_api:ask_question',
              status: 'running',
              input: JSON.stringify({
                questions: [
                  {
                    question: 'Choose a build target',
                    options: ['(Recommended) Web PWA', 'Android APK'],
                    is_multi_select: false,
                  },
                ],
              }),
            },
          },
        ],
      },
    ];

    expect(hasPendingQuestionTool(activeItems)).toBe(true);

    const prompt = detectAgentChoicePrompt({
      items: activeItems,
      screenText: '',
      agentStatus: 'blocked',
    });
    expect(prompt).not.toBeNull();
    expect(prompt!.source).toBe('transcript');
    expect(prompt!.title).toBe('Choose a build target');
    expect(prompt!.options[0]).toMatchObject({
      label: 'Web PWA',
      recommended: true,
      keys: ['enter'],
    });
    expect(prompt!.options[1]).toMatchObject({
      label: 'Android APK',
      recommended: false,
      keys: ['down', 'enter'],
    });
    // Automatically appends custom Other option
    expect(prompt!.options[2]?.isOther).toBe(true);

    // Idle status with no screen menu must NOT trigger a stale popup
    const staleIdle = detectAgentChoicePrompt({
      items: activeItems,
      screenText: '',
      agentStatus: 'idle',
    });
    expect(staleIdle).toBeNull();

    // If assistant already output prose after the tool call, do not treat as pending
    const withTrailingProse: TimelineItem[] = [
      {
        ...(activeItems[0] as Extract<TimelineItem, { kind: 'turn' }>),
        steps: [
          ...(activeItems[0] as Extract<TimelineItem, { kind: 'turn' }>).steps,
          { kind: 'text', id: 'txt_1', text: 'Done!' },
        ],
      },
    ];
    expect(hasPendingQuestionTool(withTrailingProse)).toBe(false);
  });

  it('produces blocked fallback choices when blocked screen has no recognizable list', () => {
    const prompt = detectAgentChoicePrompt({
      items: [],
      screenText: 'Waiting for user confirmation on remote deployment...',
      agentStatus: 'blocked',
    });
    expect(prompt).not.toBeNull();
    expect(prompt!.kind).toBe('approval');
    expect(prompt!.options.length).toBeGreaterThanOrEqual(3);
    expect(prompt!.options.some((o) => o.keys.includes('enter'))).toBe(true);
    expect(prompt!.options.some((o) => o.keys.includes('esc'))).toBe(true);

    // Same screen when idle must return null
    const idlePrompt = detectAgentChoicePrompt({
      items: [],
      screenText: '1. Item A\n2. Item B',
      agentStatus: 'idle',
    });
    expect(idlePrompt).toBeNull();
  });

  it('parses AGY-style > cursor model pickers with descriptions, radio lists, and ANSI-only interactive fallback', () => {
    const agyModelScreen = [
      'Select Model',
      'Search models...',
      '',
      '  > Gemini 4 Neon (XHigh)',
      '      Flagship reasoning model',
      '    Gemini 4 Hydrogen (XHigh)',
      '      Fast coding specialist',
      '    Claude Opus 5.5 (High)',
      '      Deep engineering model',
      '    Claude Sonnet 4.6',
      '    GPT-5.4',
      '',
      '↑/↓ move · ←/→ effort · enter select · esc cancel',
    ].join('\n');

    const parsed = detectAgentChoicePrompt({
      items: [],
      screenText: agyModelScreen,
      agentStatus: 'idle',
      forceParseScreen: true,
      interactiveTitle: '/model',
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.cursorIndex).toBe(0);
    expect(parsed!.options.map((o) => o.label)).toEqual([
      'Gemini 4 Neon (XHigh)',
      'Gemini 4 Hydrogen (XHigh)',
      'Claude Opus 5.5 (High)',
      'Claude Sonnet 4.6',
      'GPT-5.4',
    ]);
    expect(parsed!.options[0]?.description).toBe('Flagship reasoning model');
    expect(parsed!.options[2]?.keys).toEqual(['down', 'down', 'enter']);

    // Radio list (◉ / ○)
    const radioScreen = [
      'Model Selection',
      '  ○ Gemini 4 Neon (XHigh)',
      '  ◉ Claude Opus 5.5 (High)',
      '  ○ GPT-5.4',
    ].join('\n');
    const radioParsed = parseTerminalChoicePrompt(radioScreen);
    expect(radioParsed).not.toBeNull();
    expect(radioParsed!.cursorIndex).toBe(1);
    expect(radioParsed!.options[0]?.keys).toEqual(['up', 'enter']);
    expect(radioParsed!.options[2]?.keys).toEqual(['down', 'enter']);

    // ANSI-only highlighted list (no ASCII cursor glyph) still returns interactive modal when forceParseScreen=true
    const ansiStrippedScreen = [
      'Model Selection',
      'Gemini 4 Neon (XHigh)',
      'Gemini 4 Hydrogen (XHigh)',
      'Claude Opus 5.5 (High)',
    ].join('\n');
    const fallback = detectAgentChoicePrompt({
      items: [],
      screenText: ansiStrippedScreen,
      agentStatus: 'idle',
      forceParseScreen: true,
      interactiveTitle: '/model',
    });
    expect(fallback).not.toBeNull();
    expect(fallback!.kind).toBe('interactive');
    expect(fallback!.rawScreen).toContain('Gemini 4 Neon (XHigh)');
  });

  it('computes single-select and cursor-focus keys cleanly', () => {
    expect(buildSingleSelectKeys(0, 0)).toEqual(['enter']);
    expect(buildSingleSelectKeys(2, 0)).toEqual(['down', 'down', 'enter']);
    expect(buildSingleSelectKeys(0, 2)).toEqual(['up', 'up', 'enter']);
    expect(buildSingleSelectKeys(1, null, { number: 2 })).toEqual(['2']);
    expect(buildSingleSelectKeys(2, null, { explicitKey: 'esc' })).toEqual(['esc']);
    expect(buildCursorFocusKeys(2, 0)).toEqual(['down', 'down']);
    expect(buildCursorFocusKeys(0, 2)).toEqual(['up', 'up']);
    expect(buildCursorFocusKeys(1, 1)).toEqual([]);
  });

  it('parses [y/n/a] 3-way approval bars for opencode/pi/zcode', () => {
    const parsed = parseTerminalChoicePrompt('Run `rm build/tmp.txt`? [y/n/a]');
    expect(parsed).not.toBeNull();
    expect(parsed!.options.map((o) => o.explicitKey)).toEqual(['y', 'a', 'n']);
  });
});
