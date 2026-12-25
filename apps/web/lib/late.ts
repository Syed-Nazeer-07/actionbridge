const LATE_AFTER_MS = 5 * 60_000;

function span(ms: number) {
  const minutes = Math.round(ms / 60_000);
  return minutes < 90 ? `${minutes} min` : minutes < 36 * 60 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
}

/** "12 min" when a scheduled run started well after its time, otherwise nothing. */
export function lateRun(scheduledAt: unknown, startedAt: string | null | undefined): string | null {
  if (typeof scheduledAt !== 'string' || !startedAt) return null;
  const delay = Date.parse(startedAt) - Date.parse(scheduledAt);
  return delay > LATE_AFTER_MS ? span(delay) : null;
}

/** How long a due run has been waiting, if nothing has picked it up. */
export function overdueBy(nextRunAt: string | null | undefined, now = Date.now()): string | null {
  if (!nextRunAt) return null;
  const delay = now - Date.parse(nextRunAt);
  return delay > LATE_AFTER_MS ? span(delay) : null;
}
