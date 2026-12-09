/** First-run fallback window: fixed 48h (design "Window computation", decided 2026-12-06). */
export const FIRST_RUN_WINDOW_MS = 48 * 3_600_000;

const HOUR_MS = 3_600_000;

/**
 * Window start for a search run.
 * - No done run yet -> first run: now - 48h.
 * - Scheduled (everyHours != null) -> anchor minus one schedule period as overlap.
 * - Manual-only (everyHours == null) -> anchor exactly, zero overlap.
 * - Clock-back guard: a computed start after `now` (anchor in the future, e.g. clock
 *   stepped back) is treated as a first run; an inverted range must never reach the
 *   prompt. The returned windowStart is never after now.
 */
export function computeWindow(a: {
  lastDoneStartedAt: Date | null;
  everyHours: number | null;
  now: Date;
}): { windowStart: Date } {
  if (a.lastDoneStartedAt === null) {
    return { windowStart: new Date(a.now.getTime() - FIRST_RUN_WINDOW_MS) };
  }
  const overlapMs = a.everyHours === null ? 0 : a.everyHours * HOUR_MS;
  const windowStart = new Date(a.lastDoneStartedAt.getTime() - overlapMs);
  if (windowStart.getTime() > a.now.getTime()) {
    return { windowStart: new Date(a.now.getTime() - FIRST_RUN_WINDOW_MS) };
  }
  return { windowStart };
}

/** Smallest board filter option whose span >= spanMs; null when none covers it (board falls back to the AI prompt). */
export function roundUpFilter(spanMs: number, optionsMs: number[]): number | null {
  const eligible = optionsMs.filter((o) => o >= spanMs);
  return eligible.length > 0 ? Math.min(...eligible) : null;
}
