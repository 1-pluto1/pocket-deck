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

export interface TouchVelocitySample {
  y: number;
  ts: number;
}

const VELOCITY_WINDOW_MS = 90;
const LIFT_PAUSE_CUTOFF_MS = 80;
const REMOTE_FLUSH_MIN_INTERVAL_MS = 32;
const REMOTE_MAX_STEPS_PER_FLUSH = 6;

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

/**
 * Calibrate pixels-per-scroll-step per terminal mode:
 * - `mouse` (herdr/agy/claude/codex/tmux): 1 wheel tick typically scrolls ~3 lines remotely,
 *   so ~1.9x row height gives smooth 1:1 visual tracking without jerky overshooting.
 * - `viewport` / `alternate-keys`: 1 step = 1 line.
 */
export function computePxPerScrollStep(mode: TerminalScrollMode, rowHeight: number): number {
  const safeRow = Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : 16;
  if (mode === 'mouse') {
    return Math.max(22, Math.min(36, safeRow * 1.9));
  }
  return Math.max(13, Math.min(26, safeRow));
}

/**
 * Sliding-window touch velocity (px/ms) over the last ~90ms.
 * Immune to 0px finger-lift jitter frames and sub-ms duplicate timestamps.
 */
export function computeTouchVelocity(samples: TouchVelocitySample[], nowTs: number): number {
  if (samples.length < 2) return 0;
  const newest = samples[samples.length - 1]!;
  if (nowTs - newest.ts > LIFT_PAUSE_CUTOFF_MS) return 0;

  let oldest = samples[0]!;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const cand = samples[i]!;
    if (newest.ts - cand.ts <= VELOCITY_WINDOW_MS) {
      oldest = cand;
    } else {
      break;
    }
  }

  const dt = newest.ts - oldest.ts;
  if (dt < 8) return 0;
  return (newest.y - oldest.y) / dt;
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

function findScrollableXtermViewport(term: TerminalScrollTarget): HTMLElement | null {
  const vp = term.element?.querySelector('.xterm-viewport') as HTMLElement | null | undefined;
  if (!vp) return null;
  return vp.scrollHeight - vp.clientHeight > 2 ? vp : null;
}

function measureRowHeight(container: HTMLElement, term: TerminalScrollTarget): number {
  const rows = Math.max(1, term.rows || 24);
  const rowsEl = term.element?.querySelector('.xterm-rows') as HTMLElement | null | undefined;
  if (rowsEl) {
    const h = rowsEl.getBoundingClientRect().height;
    if (h > 0) return h / rows;
  }
  return container.clientHeight > 0 ? container.clientHeight / rows : 16;
}

/**
 * Enables silky 60/120Hz single-finger vertical touch scrolling with sliding-window
 * momentum physics and frame-coalesced remote pacing across all terminal modes:
 * - Normal buffer: direct pixel scrolling on `.xterm-viewport` (fallback `term.scrollLines()`)
 * - Mouse-reporting TUIs (herdr / agy / claude / codex / tmux): calibrated ~30Hz batched WheelEvents
 * - Alternate-screen TUIs without mouse (less / man / vim): batched Up/Down cursor keys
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
  let accumPx = 0;
  let lastRemoteFlushTs = 0;
  let dragRaf: number | null = null;
  let momentumRaf: number | null = null;
  const samples: TouchVelocitySample[] = [];

  const stopAnimations = () => {
    if (dragRaf !== null) {
      cancelAnimationFrame(dragRaf);
      dragRaf = null;
    }
    if (momentumRaf !== null) {
      cancelAnimationFrame(momentumRaf);
      momentumRaf = null;
    }
  };

  const flushAccumulated = (nowTs: number, force = false): boolean => {
    if (Math.abs(accumPx) < 0.25) return false;
    const mode = resolveTerminalScrollMode(term);

    if (mode === 'viewport') {
      const vp = findScrollableXtermViewport(term);
      if (vp) {
        const prevTop = vp.scrollTop;
        const maxTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
        // Dragging finger DOWN (positive accumPx) scrolls UP toward earlier history
        const nextTop = Math.max(0, Math.min(maxTop, prevTop - accumPx));
        vp.scrollTop = nextTop;
        accumPx = 0;
        return Math.abs(nextTop - prevTop) > 0.1;
      }
      const pxPerLine = computePxPerScrollStep('viewport', measureRowHeight(container, term));
      const whole = Math.trunc(accumPx / pxPerLine);
      if (whole === 0) return false;
      accumPx -= whole * pxPerLine;
      const direction: 'up' | 'down' = whole > 0 ? 'up' : 'down';
      applyTerminalScrollStep(term, direction, Math.abs(whole), lastClientX, lastClientY, sendInput);
      return true;
    }

    // Remote TUI modes (mouse / alternate-keys): pace flushes to ~30Hz to prevent
    // overloading remote redraw queues over mobile / tunnel RTT.
    if (!force && nowTs - lastRemoteFlushTs < REMOTE_FLUSH_MIN_INTERVAL_MS) {
      return false;
    }
    const pxPerStep = computePxPerScrollStep(mode, measureRowHeight(container, term));
    const whole = Math.trunc(accumPx / pxPerStep);
    if (whole === 0) return false;

    const clampedAbs = Math.min(REMOTE_MAX_STEPS_PER_FLUSH, Math.abs(whole));
    const signedSteps = whole > 0 ? clampedAbs : -clampedAbs;
    accumPx -= signedSteps * pxPerStep;
    lastRemoteFlushTs = nowTs;

    const direction: 'up' | 'down' = signedSteps > 0 ? 'up' : 'down';
    applyTerminalScrollStep(term, direction, clampedAbs, lastClientX, lastClientY, sendInput);
    return true;
  };

  const scheduleDragFlush = () => {
    if (dragRaf !== null) return;
    dragRaf = requestAnimationFrame((ts) => {
      dragRaf = null;
      flushAccumulated(ts, false);
      if (tracking && scrolling && Math.abs(accumPx) >= 1) {
        const mode = resolveTerminalScrollMode(term);
        if (mode !== 'viewport') {
          const pxPerStep = computePxPerScrollStep(mode, measureRowHeight(container, term));
          if (Math.abs(accumPx) >= pxPerStep) {
            scheduleDragFlush();
          }
        }
      }
    });
  };

  const recordSample = (y: number, ts: number) => {
    samples.push({ y, ts });
    const cutoff = ts - VELOCITY_WINDOW_MS - 40;
    while (samples.length > 2 && samples[0]!.ts < cutoff) {
      samples.shift();
    }
    if (samples.length > 24) {
      samples.splice(0, samples.length - 24);
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    stopAnimations();
    samples.length = 0;
    if (e.touches.length !== 1) {
      tracking = false;
      scrolling = false;
      return;
    }
    const t = e.touches[0]!;
    const now = performance.now();
    tracking = true;
    scrolling = false;
    startX = t.clientX;
    startY = t.clientY;
    lastY = t.clientY;
    lastClientX = t.clientX;
    lastClientY = t.clientY;
    accumPx = 0;
    recordSample(t.clientY, now);
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!tracking || e.touches.length !== 1) return;
    const t = e.touches[0]!;
    const now = performance.now();
    const totalDx = Math.abs(t.clientX - startX);
    const totalDy = Math.abs(t.clientY - startY);

    if (!scrolling) {
      if (totalDy < 4) return;
      if (totalDx > totalDy * 1.25) {
        tracking = false;
        return;
      }
      scrolling = true;
      onDidScroll?.();
      // Preserve initial thumb travel so scrolling responds immediately with zero dead-zone
      accumPx += t.clientY - startY;
    } else {
      accumPx += t.clientY - lastY;
    }

    e.preventDefault();
    e.stopPropagation();

    lastY = t.clientY;
    lastClientX = t.clientX;
    lastClientY = t.clientY;
    recordSample(t.clientY, now);
    scheduleDragFlush();
  };

  const onTouchEnd = () => {
    const wasScrolling = scrolling;
    tracking = false;
    scrolling = false;
    if (dragRaf !== null) {
      cancelAnimationFrame(dragRaf);
      dragRaf = null;
    }
    if (!wasScrolling) return;

    const now = performance.now();
    flushAccumulated(now, true);

    const rawVel = computeTouchVelocity(samples, now);
    samples.length = 0;
    if (Math.abs(rawVel) < 0.12) {
      return;
    }

    const mode = resolveTerminalScrollMode(term);
    const isLocalViewport = mode === 'viewport';
    const maxVel = isLocalViewport ? 3.2 : 2.2;
    const tauMs = isLocalViewport ? 325 : 220;
    const stopVel = isLocalViewport ? 0.04 : 0.07;

    let vel = Math.max(-maxVel, Math.min(maxVel, rawVel));
    let prevTs = now;

    const step = (ts: number) => {
      const dt = Math.min(32, Math.max(4, ts - prevTs));
      prevTs = ts;
      accumPx += vel * dt;
      const moved = flushAccumulated(ts, false);

      // Stop immediately when hitting top/bottom edge in local viewport mode
      if (isLocalViewport && !moved && Math.abs(accumPx) < 0.5 && findScrollableXtermViewport(term)) {
        momentumRaf = null;
        return;
      }

      vel *= Math.exp(-dt / tauMs);
      if (Math.abs(vel) >= stopVel) {
        momentumRaf = requestAnimationFrame(step);
      } else {
        flushAccumulated(ts, true);
        momentumRaf = null;
      }
    };
    momentumRaf = requestAnimationFrame(step);
  };

  const onTouchCancel = () => {
    stopAnimations();
    samples.length = 0;
    tracking = false;
    scrolling = false;
  };

  container.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
  container.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
  container.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
  container.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: true });

  return () => {
    stopAnimations();
    container.removeEventListener('touchstart', onTouchStart, { capture: true });
    container.removeEventListener('touchmove', onTouchMove, { capture: true });
    container.removeEventListener('touchend', onTouchEnd, { capture: true });
    container.removeEventListener('touchcancel', onTouchCancel, { capture: true });
  };
}
