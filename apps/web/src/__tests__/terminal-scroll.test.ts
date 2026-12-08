import { describe, expect, it, vi } from 'vitest';
import {
  applyTerminalScrollStep,
  computePxPerScrollStep,
  computeTouchVelocity,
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

  it('calibrates step sensitivity per mode and computes jitter-resistant sliding-window touch velocity', () => {
    // Mouse mode uses a wider pixel threshold (~1.9x row height) because remote TUIs scroll ~3 lines per wheel tick
    const mouseStep = computePxPerScrollStep('mouse', 15);
    const viewportStep = computePxPerScrollStep('viewport', 15);
    expect(mouseStep).toBeGreaterThan(viewportStep);
    expect(mouseStep).toBeGreaterThanOrEqual(22);

    // Smooth flick with a trailing 0px finger-lift frame still retains accurate sliding-window velocity
    const samples = [
      { y: 100, ts: 1000 },
      { y: 130, ts: 1020 },
      { y: 165, ts: 1045 },
      { y: 165, ts: 1060 }, // lift jitter frame
    ];
    const vel = computeTouchVelocity(samples, 1068);
    expect(vel).toBeGreaterThan(0.9);
    expect(vel).toBeLessThan(1.3);

    // Pausing > 80ms before lifting kills fling velocity cleanly
    expect(computeTouchVelocity(samples, 1200)).toBe(0);
  });
});
