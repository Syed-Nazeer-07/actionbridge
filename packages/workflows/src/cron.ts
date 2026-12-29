// Numeric five-field UTC cron. Preserve ActionBridge's existing AND semantics
// for day-of-month and day-of-week (Sunday = 0).
const MINUTE = 60_000;
const bounds = [[0,59],[0,23],[1,31],[1,12],[0,6]] as const;
type CronFields = [number[], number[], number[], number[], number[]];

function parseCron(expr: string): CronFields | null {
  if (typeof expr !== 'string' || expr.length > 512) return null;
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const parsed: number[][] = [];
  for (const [index, field] of fields.entries()) {
    const [min,max] = bounds[index]!;
    const values = new Set<number>();
    for (const part of field.split(',')) {
      const match = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(part);
      if (!match) return null;
      const base = match[1]!;
      const step = match[2] === undefined ? 1 : Number(match[2]);
      if (!Number.isInteger(step) || step < 1 || step > max-min+1) return null;
      let lo: number = min, hi: number = max;
      if (base !== '*') {
        const [a,b] = base.split('-').map(Number);
        lo = a!;
        hi = b ?? lo;
        if (b === undefined && match[2] !== undefined) return null;
      }
      if (lo < min || hi > max || lo > hi) return null;
      for (let n = lo; n <= hi; n += step) values.add(n);
    }
    if (!values.size) return null;
    parsed.push([...values].sort((a,b)=>a-b));
  }
  return parsed as CronFields;
}

export function isValidCronExpression(expr: string): boolean {
  return parseCron(expr) !== null;
}

function matches(fields: CronFields, date: Date): boolean {
  return fields[0].includes(date.getUTCMinutes()) &&
    fields[1].includes(date.getUTCHours()) &&
    fields[2].includes(date.getUTCDate()) &&
    fields[3].includes(date.getUTCMonth()+1) &&
    fields[4].includes(date.getUTCDay());
}

export function matchesCronExpression(expr: string, date: Date): boolean {
  const fields = parseCron(expr);
  return fields !== null && matches(fields,date);
}

function next(fields: CronFields, from: Date): Date | null {
  const after = Math.floor(from.getTime()/MINUTE)*MINUTE + MINUTE;
  if (!Number.isFinite(after)) return null;
  const day = new Date(after);
  day.setUTCHours(0,0,0,0);
  // Search by day rather than minute; covers leap dates with weekday restrictions and rare schedules.
  for (let i=0; i<366*32; i++,day.setUTCDate(day.getUTCDate()+1)) {
    if (!fields[2].includes(day.getUTCDate()) || !fields[3].includes(day.getUTCMonth()+1) || !fields[4].includes(day.getUTCDay())) continue;
    for (const hour of fields[1]) for (const minute of fields[0]) {
      const value = day.getTime() + (hour*60+minute)*MINUTE;
      if (value >= after) return new Date(value);
    }
  }
  return null;
}

export function computeNextRunAt(expr: string, fromDate: Date = new Date()): Date | null {
  const fields = parseCron(expr);
  return fields ? next(fields,fromDate) : null;
}

export const MISSED_SCHEDULE_POLICIES = ['skip','run_latest','catch_up'] as const;
export type MissedSchedulePolicy = typeof MISSED_SCHEDULE_POLICIES[number];

/** Cursor points to the first unprocessed occurrence. No historical replay by
 * default. Explicit catch-up considers only the previous 24 hours and at most
 * 10 most recent matching minutes. Older/excess occurrences are skipped. */
export function planScheduledOccurrences(expr: string, cursor: Date | null, now: Date, policy: MissedSchedulePolicy) {
  const fields = parseCron(expr);
  if (!fields || !Number.isFinite(now.getTime())) return null;
  const current = Math.floor(now.getTime()/MINUTE)*MINUTE;
  if (cursor && cursor.getTime() > current) return null;
  const due: Date[] = [];
  // Missing cursors (legacy or newly initialized) never backfill.
  const earliest = policy === 'skip' || !cursor ? current : Math.max(current-24*60*MINUTE, cursor.getTime());
  const limit = policy === 'catch_up' ? 10 : 1;
  for (let t=current; t>=earliest && due.length<limit; t-=MINUTE) {
    const date = new Date(t);
    if (matches(fields,date)) due.push(date);
  }
  due.reverse();

  let missedCount = 0;
  let missedLatestAt: Date | null = null;
  if (cursor) {
    const dueTimes = new Set(due.map((d) => d.getTime()));
    const scanStart = Math.max(current - 24 * 60 * MINUTE, cursor.getTime());
    for (let t = current; t >= scanStart; t -= MINUTE) {
      if (dueTimes.has(t)) continue;
      const date = new Date(t);
      if (matches(fields, date)) {
        missedCount += 1;
        if (!missedLatestAt) missedLatestAt = date;
      }
    }
  }

  return { due, nextRunAt: next(fields,new Date(current)), missedCount, missedLatestAt };
}
