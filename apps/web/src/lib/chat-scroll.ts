export const TIMELINE_SCROLLABLE_MIN_PX = 24;
export const TIMELINE_AT_BOTTOM_PX = 28;
export const TIMELINE_LEAVE_BOTTOM_PX = 48;

export interface TimelineScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function isTimelineOverflowing(m: TimelineScrollMetrics): boolean {
  return m.scrollHeight - m.clientHeight > TIMELINE_SCROLLABLE_MIN_PX;
}

export function getDistanceFromBottom(m: TimelineScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.scrollTop - m.clientHeight);
}

/**
 * Determine next `stickToBottom` state during a `scroll` event.
 * Returns `null` when inside the hysteresis band (keep current state).
 */
export function resolveScrollStickState(params: {
  metrics: TimelineScrollMetrics;
  prevScrollTop: number;
  userDragging: boolean;
}): boolean | null {
  const { metrics, prevScrollTop, userDragging } = params;
  if (!isTimelineOverflowing(metrics)) {
    return true;
  }
  const distFromBottom = getDistanceFromBottom(metrics);
  const scrollingUp = metrics.scrollTop < prevScrollTop - 2;

  if (scrollingUp && distFromBottom > TIMELINE_LEAVE_BOTTOM_PX) {
    return false;
  }
  if (distFromBottom <= TIMELINE_AT_BOTTOM_PX && !(userDragging && scrollingUp)) {
    return true;
  }
  return null;
}

/**
 * Determine final `stickToBottom` state when a touch gesture ends (`touchend`/`touchcancel`).
 */
export function resolveTouchEndStickState(params: {
  metrics: TimelineScrollMetrics;
  currentStickRef: boolean;
}): boolean {
  const { metrics, currentStickRef } = params;
  if (!isTimelineOverflowing(metrics)) {
    return true;
  }
  const distFromBottom = getDistanceFromBottom(metrics);
  if (distFromBottom <= TIMELINE_AT_BOTTOM_PX) {
    return true;
  }
  if (distFromBottom > TIMELINE_LEAVE_BOTTOM_PX && !currentStickRef) {
    return false;
  }
  return currentStickRef;
}
