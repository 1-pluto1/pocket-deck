import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODIFIERS,
  consumeOneshotModifiers,
  cycleModifier,
  encodePrintableKey,
  encodeSpecialKey,
} from '../lib/terminal-keys';

describe('terminal-keys encoder and sticky modifiers', () => {
  it('cycles modifier states off -> oneshot -> locked -> off and only consumes oneshot', () => {
    expect(cycleModifier('off')).toBe('oneshot');
    expect(cycleModifier('oneshot')).toBe('locked');
    expect(cycleModifier('locked')).toBe('off');

    const consumed = consumeOneshotModifiers({
      ctrl: 'oneshot',
      alt: 'locked',
      shift: 'oneshot',
    });
    expect(consumed).toEqual({
      ctrl: 'off',
      alt: 'locked',
      shift: 'off',
    });
  });

  it('encodes printable keys with Shift, Ctrl, and Alt combinations accurately', () => {
    expect(encodePrintableKey('a', DEFAULT_MODIFIERS)).toBe('a');
    expect(encodePrintableKey('a', { ...DEFAULT_MODIFIERS, shift: 'oneshot' })).toBe('A');
    expect(encodePrintableKey('1', { ...DEFAULT_MODIFIERS, shift: 'oneshot' }, '!')).toBe('!');
    expect(encodePrintableKey('c', { ...DEFAULT_MODIFIERS, ctrl: 'oneshot' })).toBe('\x03');
    expect(encodePrintableKey('d', { ...DEFAULT_MODIFIERS, ctrl: 'oneshot' })).toBe('\x04');
    expect(encodePrintableKey('b', { ...DEFAULT_MODIFIERS, ctrl: 'oneshot' })).toBe('\x02');
    expect(encodePrintableKey('r', { ...DEFAULT_MODIFIERS, ctrl: 'oneshot' })).toBe('\x12');
    expect(encodePrintableKey('[', { ...DEFAULT_MODIFIERS, ctrl: 'oneshot' })).toBe('\x1b');
    expect(encodePrintableKey('f', { ...DEFAULT_MODIFIERS, alt: 'oneshot' })).toBe('\x1bf');
    expect(encodePrintableKey('c', { ctrl: 'oneshot', alt: 'oneshot', shift: 'off' })).toBe('\x1b\x03');
  });

  it('encodes special PC keys, arrows with modifiers, nav keys, and F1-F12', () => {
    expect(encodeSpecialKey('Esc', DEFAULT_MODIFIERS)).toBe('\x1b');
    expect(encodeSpecialKey('Tab', DEFAULT_MODIFIERS)).toBe('\t');
    expect(encodeSpecialKey('Tab', { ...DEFAULT_MODIFIERS, shift: 'oneshot' })).toBe('\x1b[Z');
    expect(encodeSpecialKey('Enter', DEFAULT_MODIFIERS)).toBe('\r');
    expect(encodeSpecialKey('Enter', { ...DEFAULT_MODIFIERS, alt: 'oneshot' })).toBe('\x1b\r');
    expect(encodeSpecialKey('Backspace', DEFAULT_MODIFIERS)).toBe('\x7f');
    expect(encodeSpecialKey('Backspace', { ...DEFAULT_MODIFIERS, alt: 'oneshot' })).toBe('\x1b\x7f');
    expect(encodeSpecialKey('Backspace', { ...DEFAULT_MODIFIERS, ctrl: 'oneshot' })).toBe('\x17');

    expect(encodeSpecialKey('Up', DEFAULT_MODIFIERS)).toBe('\x1b[A');
    expect(encodeSpecialKey('Down', DEFAULT_MODIFIERS)).toBe('\x1b[B');
    expect(encodeSpecialKey('Right', DEFAULT_MODIFIERS)).toBe('\x1b[C');
    expect(encodeSpecialKey('Left', DEFAULT_MODIFIERS)).toBe('\x1b[D');
    expect(encodeSpecialKey('Left', { ...DEFAULT_MODIFIERS, ctrl: 'oneshot' })).toBe('\x1b[1;5D');
    expect(encodeSpecialKey('Right', { ...DEFAULT_MODIFIERS, alt: 'oneshot' })).toBe('\x1b[1;3C');
    expect(encodeSpecialKey('Up', { ...DEFAULT_MODIFIERS, shift: 'oneshot' })).toBe('\x1b[1;2A');

    expect(encodeSpecialKey('Home', DEFAULT_MODIFIERS)).toBe('\x1b[H');
    expect(encodeSpecialKey('End', DEFAULT_MODIFIERS)).toBe('\x1b[F');
    expect(encodeSpecialKey('Insert', DEFAULT_MODIFIERS)).toBe('\x1b[2~');
    expect(encodeSpecialKey('Delete', DEFAULT_MODIFIERS)).toBe('\x1b[3~');
    expect(encodeSpecialKey('PageUp', DEFAULT_MODIFIERS)).toBe('\x1b[5~');
    expect(encodeSpecialKey('PageDown', DEFAULT_MODIFIERS)).toBe('\x1b[6~');

    expect(encodeSpecialKey('F1', DEFAULT_MODIFIERS)).toBe('\x1bOP');
    expect(encodeSpecialKey('F4', DEFAULT_MODIFIERS)).toBe('\x1bOS');
    expect(encodeSpecialKey('F5', DEFAULT_MODIFIERS)).toBe('\x1b[15~');
    expect(encodeSpecialKey('F12', DEFAULT_MODIFIERS)).toBe('\x1b[24~');
  });
});
