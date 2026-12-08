import { describe, expect, it, vi } from 'vitest';
import {
  applyTerminalScrollStep,
  encodeAlternateScrollKey,
  resolveTerminalScrollMode,
  type TerminalScrollTarget,
} from '../lib/terminal-scroll';

function makeTerm(overrides?: Partial<TerminalScrollTarget>): TerminalScrollTarget {
  return {
    cols: 80,
    rows: 24,
    element: null,
    buffer: { active: { type: 'normal' } },
    modes: { mouseTrackingMode: 'none', applicationCursorKeysMode: false },
    scrollLines: vi.fn(),
    ...overrides,
  };
}

describe('terminal-scroll mobile helpers', () => {
  it('resolves scroll mode based on mouse tracking and active buffer type', () => {
    expect(resolveTerminalScrollMode(makeTerm())).toBe('viewport');
    expect(resolveTerminalScrollMode(makeTerm({ buffer: { active: { type: 'alternate' } } }))).toBe(
      'alternate-keys',
    );
    expect(
      resolveTerminalScrollMode(
        makeTerm({
          buffer: { active: { type: 'alternate' } },
          modes: { mouseTrackingMode: 'vt200', applicationCursorKeysMode: true },
        }),
      ),
    ).toBe('mouse');
  });

  it('scrolls xterm viewport directly in normal buffer mode', () => {
    const term = makeTerm();
    const sendInput = vi.fn();
    applyTerminalScrollStep(term, 'up', 3, 100, 200, sendInput);
    applyTerminalScrollStep(term, 'down', 2, 100, 200, sendInput);

    expect(term.scrollLines).toHaveBeenNthCalledWith(1, -3);
    expect(term.scrollLines).toHaveBeenNthCalledWith(2, 2);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('dispatches WheelEvents on .xterm-screen when mouse tracking is active', () => {
    const root = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    root.appendChild(screen);

    const deltas: number[] = [];
    root.addEventListener('wheel', (e) => {
      deltas.push(e.deltaY);
    });

    const term = makeTerm({
      element: root,
      modes: { mouseTrackingMode: 'any', applicationCursorKeysMode: false },
    });
    const sendInput = vi.fn();

    applyTerminalScrollStep(term, 'up', 2, 50, 80, sendInput);
    applyTerminalScrollStep(term, 'down', 1, 50, 80, sendInput);

    expect(deltas).toEqual([-1, -1, 1]);
    expect(term.scrollLines).not.toHaveBeenCalled();
  });

  it('sends cursor keys in alternate buffer without mouse tracking', () => {
    expect(encodeAlternateScrollKey('up', false)).toBe('\x1b[A');
    expect(encodeAlternateScrollKey('down', false)).toBe('\x1b[B');
    expect(encodeAlternateScrollKey('up', true)).toBe('\x1bOA');
    expect(encodeAlternateScrollKey('down', true)).toBe('\x1bOB');

    const term = makeTerm({
      buffer: { active: { type: 'alternate' } },
      modes: { mouseTrackingMode: 'none', applicationCursorKeysMode: true },
    });
    const sendInput = vi.fn();
    applyTerminalScrollStep(term, 'up', 2, 0, 0, sendInput);
    expect(sendInput).toHaveBeenCalledWith('\x1bOA\x1bOA');
  });
});
