export type ModifierState = 'off' | 'oneshot' | 'locked';

export interface TerminalModifiers {
  ctrl: ModifierState;
  alt: ModifierState;
  shift: ModifierState;
}

export type SpecialTerminalKey =
  | 'Esc'
  | 'Tab'
  | 'Enter'
  | 'Backspace'
  | 'Space'
  | 'Up'
  | 'Down'
  | 'Left'
  | 'Right'
  | 'Home'
  | 'End'
  | 'Insert'
  | 'Delete'
  | 'PageUp'
  | 'PageDown'
  | 'F1'
  | 'F2'
  | 'F3'
  | 'F4'
  | 'F5'
  | 'F6'
  | 'F7'
  | 'F8'
  | 'F9'
  | 'F10'
  | 'F11'
  | 'F12';

export const DEFAULT_MODIFIERS: TerminalModifiers = {
  ctrl: 'off',
  alt: 'off',
  shift: 'off',
};

export function isModifierActive(state: ModifierState): boolean {
  return state !== 'off';
}

/**
 * Cycle modifier state: off -> oneshot -> locked -> off (double-tap locks, single tap arms once).
 */
export function cycleModifier(state: ModifierState): ModifierState {
  if (state === 'off') return 'oneshot';
  if (state === 'oneshot') return 'locked';
  return 'off';
}

/**
 * Consume oneshot modifiers after sending a key, keeping locked modifiers active.
 */
export function consumeOneshotModifiers(mods: TerminalModifiers): TerminalModifiers {
  if (mods.ctrl !== 'oneshot' && mods.alt !== 'oneshot' && mods.shift !== 'oneshot') {
    return mods;
  }
  return {
    ctrl: mods.ctrl === 'oneshot' ? 'off' : mods.ctrl,
    alt: mods.alt === 'oneshot' ? 'off' : mods.alt,
    shift: mods.shift === 'oneshot' ? 'off' : mods.shift,
  };
}

function xtermModifierCode(mods: TerminalModifiers): number {
  let code = 1;
  if (isModifierActive(mods.shift)) code += 1;
  if (isModifierActive(mods.alt)) code += 2;
  if (isModifierActive(mods.ctrl)) code += 4;
  return code;
}

/**
 * Encode a printable character key (with optional shifted variant) under active Ctrl/Alt/Shift modifiers
 * into the exact VT100/xterm byte sequence expected by Linux/macOS PTYs and AI CLI TUIs.
 */
export function encodePrintableKey(
  baseKey: string,
  mods: TerminalModifiers,
  shiftedKey?: string,
): string {
  const ctrl = isModifierActive(mods.ctrl);
  const alt = isModifierActive(mods.alt);
  const shift = isModifierActive(mods.shift);

  let char = baseKey;
  if (shift) {
    if (shiftedKey !== undefined) {
      char = shiftedKey;
    } else if (/^[a-z]$/.test(baseKey)) {
      char = baseKey.toUpperCase();
    }
  }

  let seq = char;

  if (ctrl) {
    const lower = baseKey.toLowerCase();
    if (lower.length === 1 && lower >= 'a' && lower <= 'z') {
      seq = String.fromCharCode(lower.charCodeAt(0) - 96);
    } else if (baseKey === ' ' || baseKey === '@' || baseKey === '2') {
      seq = '\x00';
    } else if (baseKey === '[') {
      seq = '\x1b';
    } else if (baseKey === '\\') {
      seq = '\x1c';
    } else if (baseKey === ']') {
      seq = '\x1d';
    } else if (baseKey === '^' || baseKey === '6') {
      seq = '\x1e';
    } else if (baseKey === '_' || baseKey === '-' || baseKey === '/') {
      seq = '\x1f';
    } else if (baseKey === '?') {
      seq = '\x7f';
    }
  }

  if (alt) {
    seq = `\x1b${seq}`;
  }

  return seq;
}

const CSI_FINAL_KEYS: Partial<Record<SpecialTerminalKey, string>> = {
  Up: 'A',
  Down: 'B',
  Right: 'C',
  Left: 'D',
  Home: 'H',
  End: 'F',
};

const TILDE_KEYS: Partial<Record<SpecialTerminalKey, number>> = {
  Insert: 2,
  Delete: 3,
  PageUp: 5,
  PageDown: 6,
  F5: 15,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 21,
  F11: 23,
  F12: 24,
};

const SS3_FKEYS: Partial<Record<SpecialTerminalKey, string>> = {
  F1: 'P',
  F2: 'Q',
  F3: 'R',
  F4: 'S',
};

/**
 * Encode special PC keys (Esc, Tab, Enter, Backspace, Arrows, Home/End, PgUp/PgDn, F1-F12)
 * with full xterm Ctrl/Alt/Shift modifier support.
 */
export function encodeSpecialKey(key: SpecialTerminalKey, mods: TerminalModifiers): string {
  const ctrl = isModifierActive(mods.ctrl);
  const alt = isModifierActive(mods.alt);
  const shift = isModifierActive(mods.shift);
  const modCode = xtermModifierCode(mods);

  switch (key) {
    case 'Esc':
      return '\x1b';
    case 'Tab':
      if (shift) return '\x1b[Z';
      return alt ? '\x1b\t' : '\t';
    case 'Enter':
      if (alt || shift) return '\x1b\r';
      return '\r';
    case 'Backspace':
      if (ctrl) return '\x17';
      return alt ? '\x1b\x7f' : '\x7f';
    case 'Space':
      if (ctrl) return '\x00';
      return alt ? '\x1b ' : ' ';
    default:
      break;
  }

  const csiFinal = CSI_FINAL_KEYS[key];
  if (csiFinal) {
    return modCode > 1 ? `\x1b[1;${modCode}${csiFinal}` : `\x1b[${csiFinal}`;
  }

  const ss3 = SS3_FKEYS[key];
  if (ss3) {
    return modCode > 1 ? `\x1b[1;${modCode}${ss3}` : `\x1bO${ss3}`;
  }

  const tilde = TILDE_KEYS[key];
  if (tilde !== undefined) {
    return modCode > 1 ? `\x1b[${tilde};${modCode}~` : `\x1b[${tilde}~`;
  }

  return '';
}
