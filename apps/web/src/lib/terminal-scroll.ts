export interface TerminalScrollTarget {
  cols: number;
  rows: number;
  element?: HTMLElement | null;
  buffer: {
    active: {
      type: 'normal' | 'alternate';
    };
  };
  modes: {
    mouseTrackingMode: 'none' | 'x10' | 'vt200' | 'drag' | 'any';
    applicationCursorKeysMode: boolean;
  };
  scrollLines: (amount: number) => void;
}

export type TerminalScrollMode = 'mouse' | 'alternate-keys' | 'viewport';

export function resolveTerminalScrollMode(term: TerminalScrollTarget): TerminalScrollMode {
  if (term.modes.mouseTrackingMode !== 'none') return 'mouse';
  if (term.buffer.active.type === 'alternate') return 'alternate-keys';
  return 'viewport';
}

export function encodeAlternateScrollKey(direction: 'up' | 'down', applicationCursorKeys: boolean): string {
  if (direction === 'up') {
    return applicationCursorKeys ? '\x1bOA' : '\x1b[A';
  }
  return applicationCursorKeys ? '\x1bOB' : '\x1b[B';
}

export function applyTerminalScrollStep(
  term: TerminalScrollTarget,
  direction: 'up' | 'down',
  steps: number,
  clientX: number,
  clientY: number,
  sendInput: (data: string) => void,
): void {
  const count = Math.max(1, Math.min(24, Math.floor(steps)));
  const mode = resolveTerminalScrollMode(term);

  if (mode === 'viewport') {
    term.scrollLines(direction === 'up' ? -count : count);
    return;
  }

  if (mode === 'mouse') {
    const target = term.element?.querySelector('.xterm-screen') ?? term.element;
    if (target && typeof WheelEvent !== 'undefined') {
      const deltaY = direction === 'up' ? -1 : 1;
      for (let i = 0; i < count; i += 1) {
        target.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY,
            deltaMode: WheelEvent.DOM_DELTA_LINE,
            clientX,
            clientY,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      return;
    }
    // Fallback SGR 1006 wheel escape sequence when WheelEvent/DOM is unavailable
    const col = Math.max(1, Math.min(term.cols || 80, Math.floor((term.cols || 80) / 2)));
    const row = Math.max(1, Math.min(term.rows || 24, Math.floor((term.rows || 24) / 2)));
    const code = direction === 'up' ? 64 : 65;
    sendInput(`\x1b[<${code};${col};${row}M`.repeat(count));
    return;
  }

  const key = encodeAlternateScrollKey(direction, term.modes.applicationCursorKeysMode);
  sendInput(key.repeat(count));
}

/**
 * Enables reliable single-finger vertical touch scrolling (with light inertial momentum)
 * across all terminal modes on mobile browsers (including Quark U4, Android WebView, iOS Safari):
 * - Normal buffer: scrolls xterm.js scrollback buffer directly via `term.scrollLines()`
 * - Mouse-reporting TUIs (herdr / agy / claude / codex / tmux): synthesizes native xterm.js WheelEvents
 * - Alternate-screen TUIs without mouse (less / man / vim): sends Up/Down cursor keys
 */
export function attachTerminalTouchScroll(
  container: HTMLElement,
  term: TerminalScrollTarget,
  sendInput: (data: string) => void,
  onDidScroll?: () => void,
): () => void {
  let tracking = false;
  let scrolling = false;
  let startX = 0;
  let startY = 0;
  let lastY = 0;
  let lastClientX = 0;
  let lastClientY = 0;
  let lastMoveTs = 0;
  let velocityPxPerMs = 0;
  let accumPx = 0;
  let momentumRaf: number | null = null;

  const stopMomentum = () => {
    if (momentumRaf !== null) {
      cancelAnimationFrame(momentumRaf);
      momentumRaf = null;
    }
  };

  const getPxPerLine = (): number => {
    const rowHeight = container.clientHeight / Math.max(1, term.rows || 24);
    // Slightly sensitive (0.85x row height) so one thumb swipe scrolls comfortably
    return Math.max(12, Math.min(24, rowHeight * 0.85));
  };

  const flushAccumulated = () => {
    const pxPerLine = getPxPerLine();
    const whole = Math.trunc(accumPx / pxPerLine);
    if (whole === 0) return;
    accumPx -= whole * pxPerLine;
    // Dragging finger DOWN (positive dy) scrolls UP toward earlier history
    const direction: 'up' | 'down' = whole > 0 ? 'up' : 'down';
    applyTerminalScrollStep(term, direction, Math.abs(whole), lastClientX, lastClientY, sendInput);
  };

  const onTouchStart = (e: TouchEvent) => {
    stopMomentum();
    if (e.touches.length !== 1) {
      tracking = false;
      scrolling = false;
      return;
    }
    const t = e.touches[0]!;
    tracking = true;
    scrolling = false;
    startX = t.clientX;
    startY = t.clientY;
    lastY = t.clientY;
    lastClientX = t.clientX;
    lastClientY = t.clientY;
    lastMoveTs = performance.now();
    velocityPxPerMs = 0;
    accumPx = 0;
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!tracking || e.touches.length !== 1) return;
    const t = e.touches[0]!;
    const now = performance.now();
    const dy = t.clientY - lastY;
    const totalDx = Math.abs(t.clientX - startX);
    const totalDy = Math.abs(t.clientY - startY);

    if (!scrolling) {
      if (totalDy < 6) return;
      if (totalDx > totalDy * 1.2) {
        tracking = false;
        return;
      }
      scrolling = true;
      onDidScroll?.();
    }

    e.preventDefault();
    e.stopPropagation();

    const dt = Math.max(1, now - lastMoveTs);
    const instVel = dy / dt;
    velocityPxPerMs = velocityPxPerMs * 0.45 + instVel * 0.55;
    lastMoveTs = now;
    lastY = t.clientY;
    lastClientX = t.clientX;
    lastClientY = t.clientY;

    accumPx += dy;
    flushAccumulated();
  };

  const onTouchEnd = () => {
    const wasScrolling = scrolling;
    tracking = false;
    scrolling = false;
    if (!wasScrolling) return;

    const now = performance.now();
    if (now - lastMoveTs > 90 || Math.abs(velocityPxPerMs) < 0.35) {
      return;
    }

    let vel = Math.max(-2.6, Math.min(2.6, velocityPxPerMs));
    let prevTs = now;
    const step = (ts: number) => {
      const dt = Math.min(32, Math.max(8, ts - prevTs));
      prevTs = ts;
      accumPx += vel * dt;
      flushAccumulated();
      vel *= 0.89 ** (dt / 16);
      if (Math.abs(vel) >= 0.08) {
        momentumRaf = requestAnimationFrame(step);
      } else {
        momentumRaf = null;
      }
    };
    momentumRaf = requestAnimationFrame(step);
  };

  const onTouchCancel = () => {
    stopMomentum();
    tracking = false;
    scrolling = false;
  };

  container.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
  container.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
  container.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
  container.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: true });

  return () => {
    stopMomentum();
    container.removeEventListener('touchstart', onTouchStart, { capture: true });
    container.removeEventListener('touchmove', onTouchMove, { capture: true });
    container.removeEventListener('touchend', onTouchEnd, { capture: true });
    container.removeEventListener('touchcancel', onTouchCancel, { capture: true });
  };
}
