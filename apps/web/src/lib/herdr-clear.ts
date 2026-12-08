export interface ClearedHerdrGuard {
  oldSessionId: string;
  baselineSeq: number;
  clearedAtMs: number;
}

export function isClearContextCommand(text: string): boolean {
  return /^\/(?:clear|new)$/i.test(text.trim());
}

export type HerdrTranscriptLoadPlan =
  | { kind: 'normal'; loadKey: string; sinceSeq: number; clearGuard: boolean }
  | { kind: 'guarded_old_session'; loadKey: string; sinceSeq: number };

/**
 * Determine how `loadHerdrTranscript` should fetch events when a pane recently ran `/clear` or `/new`.
 *
 * - As soon as `herdr` reports a different `nativeSessionId` (either a brand-new UUID or cleared empty),
 *   release the guard and load the new session from `afterSeq = 0`.
 * - While `herdr` still points to the exact same `oldSessionId` (common while a CLI finishes resetting
 *   or waits for the first user message before creating a new JSONL transcript), never fetch from
 *   `afterSeq = 0` so pre-clear messages never resurrect back onto the screen.
 */
export function resolveHerdrTranscriptLoadPlan(params: {
  paneId: string;
  nativeSessionId?: string;
  loadedKey: string;
  currentLastSeq: number;
  forceFull: boolean;
  guard?: ClearedHerdrGuard;
}): HerdrTranscriptLoadPlan {
  const currentId = (params.nativeSessionId ?? '').trim();
  const loadKey = `${params.paneId}:${currentId}`;

  if (params.guard) {
    if (currentId !== params.guard.oldSessionId) {
      return { kind: 'normal', loadKey, sinceSeq: 0, clearGuard: true };
    }
    const sinceSeq = Math.max(params.guard.baselineSeq, params.currentLastSeq);
    return { kind: 'guarded_old_session', loadKey, sinceSeq };
  }

  const isSameTarget = !params.forceFull && params.loadedKey === loadKey;
  return {
    kind: 'normal',
    loadKey,
    sinceSeq: isSameTarget ? params.currentLastSeq : 0,
    clearGuard: false,
  };
}
