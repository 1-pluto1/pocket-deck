import { ChevronDown, ClipboardPaste, CornerDownLeft, Delete, Eraser, Keyboard } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  consumeOneshotModifiers,
  cycleModifier,
  DEFAULT_MODIFIERS,
  encodePrintableKey,
  encodeSpecialKey,
  isModifierActive,
  type ModifierState,
  type SpecialTerminalKey,
  type TerminalModifiers,
} from '../lib/terminal-keys';

export type KeyboardPanelTab = 'pc' | 'fn' | 'agent';

interface TerminalKeyboardProps {
  onSendData: (data: string) => void;
  onPaste: () => void;
  onClear: () => void;
  onSwitchToSystemIme: () => void;
  onCollapse: () => void;
}

interface KeyCapDef {
  base: string;
  shift?: string;
  label?: string;
}

const NUMBER_ROW: KeyCapDef[] = [
  { base: '1', shift: '!' },
  { base: '2', shift: '@' },
  { base: '3', shift: '#' },
  { base: '4', shift: '$' },
  { base: '5', shift: '%' },
  { base: '6', shift: '^' },
  { base: '7', shift: '&' },
  { base: '8', shift: '*' },
  { base: '9', shift: '(' },
  { base: '0', shift: ')' },
];

const QWERTY_ROW = ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'];
const ASDF_ROW = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'];
const ZXCV_ROW = ['z', 'x', 'c', 'v', 'b', 'n', 'm'];

const FKEYS_ROW_1: SpecialTerminalKey[] = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
const FKEYS_ROW_2: SpecialTerminalKey[] = ['F7', 'F8', 'F9', 'F10', 'F11', 'F12'];

const SYMBOLS_ROW_1 = ['`', '~', '|', '\\', '/', '(', ')', '[', ']', '{', '}'];
const SYMBOLS_ROW_2 = ['!', '@', '#', '$', '%', '^', '&', '*', '-', '_', '=', '+'];
const SYMBOLS_ROW_3 = ["'", '"', ':', ';', '<', '>', ',', '.', '?'];

interface MacroKey {
  label: string;
  sub?: string;
  data: string;
  tone?: 'accent' | 'warn' | 'danger' | 'neutral';
}

const AGENT_MACROS: MacroKey[] = [
  { label: '中断', sub: 'Esc', data: '\x1b', tone: 'warn' },
  { label: '强停', sub: 'Ctrl+C', data: '\x03', tone: 'danger' },
  { label: '切模式', sub: 'S+Tab', data: '\x1b[Z', tone: 'accent' },
  { label: '换行', sub: 'Alt+⏎', data: '\x1b\r', tone: 'neutral' },
  { label: '确认', sub: 'Enter', data: '\r', tone: 'accent' },
  { label: '选 1', data: '1' },
  { label: '选 2', data: '2' },
  { label: '选 3', data: '3' },
  { label: 'y', data: 'y' },
  { label: 'n', data: 'n' },
  { label: '/plan', data: '/plan\r', tone: 'accent' },
  { label: '/compact', data: '/compact\r', tone: 'accent' },
  { label: '/clear', data: '/clear\r' },
  { label: '/help', data: '/help\r' },
  { label: '/exit', data: '/exit\r', tone: 'warn' },
];

const SHELL_MACROS: MacroKey[] = [
  { label: '清屏', sub: 'C-l', data: '\x0c' },
  { label: '退出/EOF', sub: 'C-d', data: '\x04', tone: 'warn' },
  { label: '挂起', sub: 'C-z', data: '\x1a' },
  { label: '搜历史', sub: 'C-r', data: '\x12', tone: 'accent' },
  { label: '行首', sub: 'C-a', data: '\x01' },
  { label: '行尾', sub: 'C-e', data: '\x05' },
  { label: '删行', sub: 'C-u', data: '\x15' },
  { label: '删词', sub: 'C-w', data: '\x17' },
];

const TMUX_VIM_MACROS: MacroKey[] = [
  { label: 'tmux 前缀', sub: 'C-b', data: '\x02', tone: 'accent' },
  { label: '脱离', sub: 'C-b d', data: '\x02d' },
  { label: '翻页/复制', sub: 'C-b [', data: '\x02[' },
  { label: '新窗口', sub: 'C-b c', data: '\x02c' },
  { label: '下窗口', sub: 'C-b n', data: '\x02n' },
  { label: '切窗格', sub: 'C-b o', data: '\x02o' },
  { label: 'Vim 保存', sub: ':wq', data: '\x1b:wq\r', tone: 'accent' },
  { label: 'Vim 强退', sub: ':q!', data: '\x1b:q!\r', tone: 'danger' },
];

function modifierStyle(state: ModifierState): React.CSSProperties {
  if (state === 'locked') {
    return {
      backgroundColor: 'var(--accent)',
      color: 'var(--entry)',
      borderColor: 'var(--accent)',
    };
  }
  if (state === 'oneshot') {
    return {
      backgroundColor: 'var(--accent-soft)',
      color: 'var(--accent)',
      borderColor: 'var(--accent)',
    };
  }
  return {
    backgroundColor: 'var(--code-bg)',
    color: 'var(--content)',
    borderColor: 'var(--border)',
  };
}

function macroToneStyle(tone?: MacroKey['tone']): React.CSSProperties {
  if (tone === 'accent') {
    return {
      backgroundColor: 'var(--accent-soft)',
      color: 'var(--accent)',
      borderColor: 'color-mix(in srgb, var(--accent) 30%, var(--border))',
    };
  }
  if (tone === 'warn') {
    return {
      backgroundColor: 'var(--warn-soft)',
      color: 'var(--warn)',
      borderColor: 'color-mix(in srgb, var(--warn) 30%, var(--border))',
    };
  }
  if (tone === 'danger') {
    return {
      backgroundColor: 'var(--danger-soft)',
      color: 'var(--danger)',
      borderColor: 'color-mix(in srgb, var(--danger) 30%, var(--border))',
    };
  }
  return {
    backgroundColor: 'var(--entry)',
    color: 'var(--primary)',
    borderColor: 'var(--border)',
  };
}

export function TerminalKeyboard({
  onSendData,
  onPaste,
  onClear,
  onSwitchToSystemIme,
  onCollapse,
}: TerminalKeyboardProps) {
  const [tab, setTab] = useState<KeyboardPanelTab>('pc');
  const [mods, setMods] = useState<TerminalModifiers>(DEFAULT_MODIFIERS);
  const repeatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const modsRef = useRef(mods);
  modsRef.current = mods;

  const stopRepeat = useCallback(() => {
    if (repeatTimerRef.current) {
      clearTimeout(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
    if (repeatIntervalRef.current) {
      clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, []);

  useEffect(() => stopRepeat, [stopRepeat]);

  const triggerPrintable = (base: string, shifted?: string) => {
    const seq = encodePrintableKey(base, modsRef.current, shifted);
    onSendData(seq);
    setMods((prev) => consumeOneshotModifiers(prev));
  };

  const triggerSpecial = (key: SpecialTerminalKey, consume = true) => {
    const seq = encodeSpecialKey(key, modsRef.current);
    onSendData(seq);
    if (consume) {
      setMods((prev) => consumeOneshotModifiers(prev));
    }
  };

  const startRepeatableSpecial = (key: SpecialTerminalKey) => {
    stopRepeat();
    triggerSpecial(key, false);
    repeatTimerRef.current = setTimeout(() => {
      repeatIntervalRef.current = setInterval(() => {
        triggerSpecial(key, false);
      }, 65);
    }, 340);
  };

  const endRepeatableSpecial = () => {
    stopRepeat();
    setMods((prev) => consumeOneshotModifiers(prev));
  };

  const toggleMod = (which: keyof TerminalModifiers) => {
    setMods((prev) => ({
      ...prev,
      [which]: cycleModifier(prev[which]),
    }));
  };

  const shiftActive = isModifierActive(mods.shift);
  const ctrlActive = isModifierActive(mods.ctrl);
  const altActive = isModifierActive(mods.alt);

  const keyBtnClass =
    'select-none flex h-[34px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--entry)] font-mono text-[13px] font-medium text-[var(--primary)] shadow-[0_1px_0_var(--border)] active:translate-y-[1px] active:bg-[var(--accent-soft)] active:text-[var(--accent)]';

  const fnKeyClass =
    'select-none flex h-[30px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--code-bg)] font-mono text-[11px] font-medium text-[var(--content)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]';

  return (
    <div className="pd-bar select-none border-t px-1.5 pt-1.5 pb-1.5 sm:px-2.5">
      {/* Top Mode & Utility Strip */}
      <div className="mb-1.5 flex items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'pc', label: 'PC 键盘' },
              { id: 'fn', label: 'F键/符号' },
              { id: 'agent', label: 'Agent/终端' },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setTab(item.id)}
                className="h-7 rounded-full px-2.5 text-[11px] font-medium transition active:opacity-75"
                style={
                  active
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { backgroundColor: 'var(--code-bg)', color: 'var(--secondary)' }
                }
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSwitchToSystemIme}
            className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--code-bg)] px-2 text-[11px] font-medium text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
            title="隐藏虚拟键盘并呼出手机系统输入法"
          >
            <Keyboard className="h-3 w-3" />
            <span>中文</span>
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onPaste}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--code-bg)] text-[var(--secondary)] active:text-[var(--accent)]"
            title="粘贴"
            aria-label="粘贴"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClear}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--code-bg)] text-[var(--secondary)] active:text-[var(--accent)]"
            title="清屏"
            aria-label="清屏"
          >
            <Eraser className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onCollapse}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--code-bg)] text-[var(--secondary)] active:text-[var(--primary)]"
            title="收起键盘"
            aria-label="收起键盘"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Active modifier indicator banner when Ctrl or Alt is armed/locked */}
      {(ctrlActive || altActive) && (
        <div className="mb-1 flex items-center justify-between rounded-lg bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[10.5px] text-[var(--accent)]">
          <span>
            组合键已激活：
            {[
              mods.ctrl !== 'off' ? `Ctrl${mods.ctrl === 'locked' ? '(锁)' : ''}` : '',
              mods.alt !== 'off' ? `Alt${mods.alt === 'locked' ? '(锁)' : ''}` : '',
              mods.shift !== 'off' ? `Shift${mods.shift === 'locked' ? '(锁)' : ''}` : '',
            ]
              .filter(Boolean)
              .join(' + ')}
            {' · 请按目标键'}
          </span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMods(DEFAULT_MODIFIERS)}
            className="font-sans text-[10.5px] underline"
          >
            取消
          </button>
        </div>
      )}

      {/* TAB 1: Full Desktop-style PC Keyboard */}
      {tab === 'pc' && (
        <div className="space-y-1">
          {/* Row 1: Essential Terminal & Nav Function Keys */}
          <div className="grid grid-cols-8 gap-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Esc')}
              className={fnKeyClass}
            >
              Esc
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Tab')}
              className={fnKeyClass}
            >
              Tab
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSendData('\x1b[Z')}
              className={fnKeyClass}
              title="Shift+Tab（切换 Agent 模式）"
            >
              S+Tab
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSendData('\x03')}
              className="select-none flex h-[30px] items-center justify-center rounded-lg border font-mono text-[11px] font-medium active:opacity-75"
              style={{
                backgroundColor: 'var(--danger-soft)',
                color: 'var(--danger)',
                borderColor: 'color-mix(in srgb, var(--danger) 30%, var(--border))',
              }}
            >
              C-c
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Home')}
              className={fnKeyClass}
            >
              Home
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('End')}
              className={fnKeyClass}
            >
              End
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('PageUp')}
              className={fnKeyClass}
            >
              PgUp
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('PageDown')}
              className={fnKeyClass}
            >
              PgDn
            </button>
          </div>

          {/* Row 2: Number Row with Shift Symbols */}
          <div className="grid grid-cols-10 gap-1">
            {NUMBER_ROW.map((k) => (
              <button
                key={k.base}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerPrintable(k.base, k.shift)}
                className={`${keyBtnClass} relative`}
              >
                {k.shift && !shiftActive && (
                  <span className="pointer-events-none absolute top-0.5 right-1 text-[8px] leading-none text-[var(--secondary)] opacity-65">
                    {k.shift}
                  </span>
                )}
                <span>{shiftActive && k.shift ? k.shift : k.base}</span>
              </button>
            ))}
          </div>

          {/* Row 3: QWERTY */}
          <div className="grid grid-cols-10 gap-1">
            {QWERTY_ROW.map((ch) => (
              <button
                key={ch}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerPrintable(ch)}
                className={keyBtnClass}
              >
                {shiftActive ? ch.toUpperCase() : ch}
              </button>
            ))}
          </div>

          {/* Row 4: ASDF + Backspace */}
          <div className="grid grid-cols-10 gap-1">
            {ASDF_ROW.map((ch) => (
              <button
                key={ch}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerPrintable(ch)}
                className={keyBtnClass}
              >
                {shiftActive ? ch.toUpperCase() : ch}
              </button>
            ))}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                e.preventDefault();
                startRepeatableSpecial('Backspace');
              }}
              onPointerUp={endRepeatableSpecial}
              onPointerLeave={stopRepeat}
              onPointerCancel={stopRepeat}
              className="select-none flex h-[34px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--code-bg)] text-[var(--content)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
              aria-label="退格"
            >
              <Delete className="h-4 w-4" />
            </button>
          </div>

          {/* Row 5: Shift + ZXCV + / + Enter */}
          <div className="grid grid-cols-10 gap-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleMod('shift')}
              className="select-none flex h-[34px] items-center justify-center rounded-lg border font-mono text-[11px] font-semibold active:opacity-80"
              style={modifierStyle(mods.shift)}
              title="点一次单次大写/符号，点两次锁定"
            >
              {mods.shift === 'locked' ? '⇪' : '⇧'}
            </button>
            {ZXCV_ROW.map((ch) => (
              <button
                key={ch}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerPrintable(ch)}
                className={keyBtnClass}
              >
                {shiftActive ? ch.toUpperCase() : ch}
              </button>
            ))}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerPrintable('/', '?')}
              className={`${keyBtnClass} relative`}
            >
              {!shiftActive && (
                <span className="pointer-events-none absolute top-0.5 right-1 text-[8px] leading-none text-[var(--secondary)] opacity-65">
                  ?
                </span>
              )}
              <span>{shiftActive ? '?' : '/'}</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Enter')}
              className="select-none flex h-[34px] items-center justify-center rounded-lg border font-mono text-xs font-semibold active:opacity-80"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--entry)',
                borderColor: 'var(--accent)',
              }}
              aria-label="回车"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Row 6: Ctrl, Alt, -, Space, ., Arrows */}
          <div className="grid grid-cols-10 gap-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleMod('ctrl')}
              className="select-none flex h-[34px] items-center justify-center rounded-lg border font-mono text-[11px] font-semibold active:opacity-80"
              style={modifierStyle(mods.ctrl)}
              title="Ctrl 修饰键（点一次单次生效，点两次锁定）"
            >
              Ctrl
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleMod('alt')}
              className="select-none flex h-[34px] items-center justify-center rounded-lg border font-mono text-[11px] font-semibold active:opacity-80"
              style={modifierStyle(mods.alt)}
              title="Alt 修饰键（点一次单次生效，点两次锁定）"
            >
              Alt
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerPrintable('-', '_')}
              className={`${keyBtnClass} relative`}
            >
              {!shiftActive && (
                <span className="pointer-events-none absolute top-0.5 right-1 text-[8px] leading-none text-[var(--secondary)] opacity-65">
                  _
                </span>
              )}
              <span>{shiftActive ? '_' : '-'}</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Space')}
              className={`${keyBtnClass} col-span-2 text-[11px] text-[var(--secondary)]`}
            >
              Space
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerPrintable('.', ':')}
              className={`${keyBtnClass} relative`}
            >
              {!shiftActive && (
                <span className="pointer-events-none absolute top-0.5 right-1 text-[8px] leading-none text-[var(--secondary)] opacity-65">
                  :
                </span>
              )}
              <span>{shiftActive ? ':' : '.'}</span>
            </button>
            {(
              [
                { key: 'Left', label: '←' },
                { key: 'Up', label: '↑' },
                { key: 'Down', label: '↓' },
                { key: 'Right', label: '→' },
              ] as const
            ).map((arrow) => (
              <button
                key={arrow.key}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.preventDefault();
                  startRepeatableSpecial(arrow.key);
                }}
                onPointerUp={endRepeatableSpecial}
                onPointerLeave={stopRepeat}
                onPointerCancel={stopRepeat}
                className="select-none flex h-[34px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--code-bg)] font-mono text-[13px] font-medium text-[var(--content)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                aria-label={arrow.key}
              >
                {arrow.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: Function Keys (F1-F12), Editing Keys & Full Symbols */}
      {tab === 'fn' && (
        <div className="space-y-1">
          <div className="grid grid-cols-6 gap-1">
            {FKEYS_ROW_1.map((fk) => (
              <button
                key={fk}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerSpecial(fk)}
                className={fnKeyClass}
              >
                {fk}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-6 gap-1">
            {FKEYS_ROW_2.map((fk) => (
              <button
                key={fk}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerSpecial(fk)}
                className={fnKeyClass}
              >
                {fk}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-8 gap-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleMod('ctrl')}
              className="select-none flex h-[30px] items-center justify-center rounded-lg border font-mono text-[11px] font-semibold"
              style={modifierStyle(mods.ctrl)}
            >
              Ctrl
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleMod('alt')}
              className="select-none flex h-[30px] items-center justify-center rounded-lg border font-mono text-[11px] font-semibold"
              style={modifierStyle(mods.alt)}
            >
              Alt
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Insert')}
              className={fnKeyClass}
            >
              Ins
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Delete')}
              className={fnKeyClass}
            >
              Del
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Home')}
              className={fnKeyClass}
            >
              Home
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('End')}
              className={fnKeyClass}
            >
              End
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('PageUp')}
              className={fnKeyClass}
            >
              PgUp
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('PageDown')}
              className={fnKeyClass}
            >
              PgDn
            </button>
          </div>
          <div className="grid grid-cols-11 gap-1">
            {SYMBOLS_ROW_1.map((sym) => (
              <button
                key={sym}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerPrintable(sym)}
                className={keyBtnClass}
              >
                {sym}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-12 gap-1">
            {SYMBOLS_ROW_2.map((sym) => (
              <button
                key={sym}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerPrintable(sym)}
                className={keyBtnClass}
              >
                {sym}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-11 gap-1">
            {SYMBOLS_ROW_3.map((sym) => (
              <button
                key={sym}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerPrintable(sym)}
                className={keyBtnClass}
              >
                {sym}
              </button>
            ))}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                e.preventDefault();
                startRepeatableSpecial('Backspace');
              }}
              onPointerUp={endRepeatableSpecial}
              onPointerLeave={stopRepeat}
              onPointerCancel={stopRepeat}
              className="select-none flex h-[34px] items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--code-bg)] text-[var(--content)]"
              aria-label="退格"
            >
              <Delete className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSpecial('Enter')}
              className="select-none flex h-[34px] items-center justify-center rounded-lg border"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--entry)',
                borderColor: 'var(--accent)',
              }}
              aria-label="回车"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 3: Agent, Shell, tmux & Vim Quick Shortcuts */}
      {tab === 'agent' && (
        <div className="scrollbar-thin max-h-[218px] space-y-2 overflow-y-auto py-0.5">
          <div>
            <div className="mb-1 px-0.5 text-[10px] font-semibold tracking-wide text-[var(--secondary)]">
              Agent 常用（agy / claude / codex）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {AGENT_MACROS.map((m) => (
                <button
                  key={m.label}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onSendData(m.data)}
                  className="inline-flex h-8 items-center gap-1 rounded-xl border px-2.5 text-[11.5px] font-medium active:opacity-75"
                  style={macroToneStyle(m.tone)}
                >
                  <span>{m.label}</span>
                  {m.sub && <span className="font-mono text-[9.5px] opacity-70">{m.sub}</span>}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1 px-0.5 text-[10px] font-semibold tracking-wide text-[var(--secondary)]">
              终端 / Shell 快捷键
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SHELL_MACROS.map((m) => (
                <button
                  key={m.label}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onSendData(m.data)}
                  className="inline-flex h-8 items-center gap-1 rounded-xl border px-2.5 text-[11.5px] font-medium active:opacity-75"
                  style={macroToneStyle(m.tone)}
                >
                  <span>{m.label}</span>
                  {m.sub && <span className="font-mono text-[9.5px] opacity-70">{m.sub}</span>}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1 px-0.5 text-[10px] font-semibold tracking-wide text-[var(--secondary)]">
              tmux / Vim
            </div>
            <div className="flex flex-wrap gap-1.5">
              {TMUX_VIM_MACROS.map((m) => (
                <button
                  key={m.label}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onSendData(m.data)}
                  className="inline-flex h-8 items-center gap-1 rounded-xl border px-2.5 text-[11.5px] font-medium active:opacity-75"
                  style={macroToneStyle(m.tone)}
                >
                  <span>{m.label}</span>
                  {m.sub && <span className="font-mono text-[9.5px] opacity-70">{m.sub}</span>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
