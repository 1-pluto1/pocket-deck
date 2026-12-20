import { describe, expect, it } from 'vitest';
import { detectAgentChoicePrompt } from '../lib/agent-choice';
import {
  extractSlashQuery,
  filterSlashCommands,
  getModelPresetsForEngine,
  getSlashCommandsForEngine,
  isInteractiveSlashPrompt,
} from '../lib/slash-commands';

describe('slash commands catalog, filtering, and interactive menu trigger', () => {
  it('extracts slash query only while typing the command token without spaces', () => {
    expect(extractSlashQuery('/')).toBe('');
    expect(extractSlashQuery('/set')).toBe('set');
    expect(extractSlashQuery('/Model')).toBe('model');
    expect(extractSlashQuery('/plan fix bug')).toBeNull();
    expect(extractSlashQuery('hello /settings')).toBeNull();
    expect(extractSlashQuery('')).toBeNull();
  });

  it('returns engine-tailored commands and filters by command, label, or description', () => {
    const agyAll = getSlashCommandsForEngine('agy');
    expect(agyAll.some((c) => c.command === '/settings')).toBe(true);
    expect(agyAll.some((c) => c.command === '/model')).toBe(true);
    expect(agyAll.some((c) => c.command === '/swarm')).toBe(true);

    const claudeAll = getSlashCommandsForEngine('claude');
    expect(claudeAll.some((c) => c.command === '/config')).toBe(true);
    expect(claudeAll.some((c) => c.command === '/permissions')).toBe(true);

    const codexAll = getSlashCommandsForEngine('codex');
    expect(codexAll.some((c) => c.command === '/approvals')).toBe(true);

    expect(getSlashCommandsForEngine('shell')).toEqual([]);

    const byChinese = filterSlashCommands('agy', '/设置');
    expect(byChinese.some((c) => c.command === '/settings')).toBe(true);

    const byPrefix = filterSlashCommands('claude', '/mo');
    expect(byPrefix[0]?.command).toBe('/model');
    expect(filterSlashCommands('claude', '/mod').map((c) => c.command)).toEqual(['/model']);
  });

  it('exposes direct model presets per engine and distinguishes bare interactive menus from direct commands', () => {
    const agyModels = getModelPresetsForEngine('agy');
    expect(agyModels.map((m) => m.id)).toContain('gemini-4-neon-xhigh');
    expect(agyModels.map((m) => m.id)).toContain('gemini-4-hydrogen-xhigh');
    expect(agyModels.map((m) => m.id)).toContain('gemini-4-carbon-high');
    expect(agyModels.map((m) => m.id)).toContain('claude-opus-5-5-high');
    expect(agyModels.map((m) => m.id)).toContain('claude-sonnet-5-5-high');

    expect(getModelPresetsForEngine('claude').map((m) => m.id)).toContain('sonnet');
    expect(getModelPresetsForEngine('codex').map((m) => m.id)).toContain('gpt-5.4');
    expect(getModelPresetsForEngine('opencode').map((m) => m.id)).toContain('opencode/big-pickle');
    expect(getModelPresetsForEngine('pi').map((m) => m.id)).toContain('anthropic/claude-sonnet-4-5');
    expect(getModelPresetsForEngine('omp').map((m) => m.id)).toContain('openai/gpt-5.3-codex');
    expect(getModelPresetsForEngine('zcode').map((m) => m.id)).toContain('glm-5');
    expect(getModelPresetsForEngine('shell')).toEqual([]);
    expect(getModelPresetsForEngine('unknown')).toEqual([]);

    expect(getSlashCommandsForEngine('codex').some((c) => c.command === '/permissions')).toBe(true);
    expect(getSlashCommandsForEngine('opencode').some((c) => c.command === '/undo')).toBe(true);
    expect(getSlashCommandsForEngine('pi').some((c) => c.command === '/tree')).toBe(true);
    expect(getSlashCommandsForEngine('omp').some((c) => c.command === '/thinking')).toBe(true);
    expect(getSlashCommandsForEngine('zcode').some((c) => c.command === '/expert')).toBe(true);

    expect(isInteractiveSlashPrompt('/settings')).toBe(true);
    expect(isInteractiveSlashPrompt('/config')).toBe(true);
    expect(isInteractiveSlashPrompt('/permissions')).toBe(true);
    // /model is now handled natively by the direct model picker, and /model <slug> runs directly
    expect(isInteractiveSlashPrompt('/model')).toBe(false);
    expect(isInteractiveSlashPrompt('/model gemini-4-neon-xhigh')).toBe(false);
    expect(isInteractiveSlashPrompt('/compact')).toBe(false);
    expect(isInteractiveSlashPrompt('hello world')).toBe(false);

    const settingsScreen = ['Settings', '❯ 1. Model Selection', '  2. Theme', '  3. Permissions'].join('\n');

    // Without forceParseScreen, idle status does not spuriously popup
    expect(
      detectAgentChoicePrompt({
        items: [],
        screenText: settingsScreen,
        agentStatus: 'idle',
      }),
    ).toBeNull();

    // With forceParseScreen (right after sending /settings), live menu pops up cleanly
    const parsed = detectAgentChoicePrompt({
      items: [],
      screenText: settingsScreen,
      agentStatus: 'idle',
      forceParseScreen: true,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.options.map((o) => o.label)).toEqual(['Model Selection', 'Theme', 'Permissions']);
  });
});
