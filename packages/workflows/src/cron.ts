function matchField(expr: string, value: number, min: number, max: number): boolean {
  const parts = expr.split(',').map((s) => s.trim());
  for (const part of parts) {
    if (part === '*') return true;

    const [rangePart, stepStr] = part.split('/');
    const step = stepStr ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step < 1) return false;

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }

    if (rangePart && rangePart.includes('-')) {
      const [startStr, endStr] = rangePart.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        value >= Math.max(min, start) &&
        value <= Math.min(max, end) &&
        (value - start) % step === 0
      ) {
        return true;
      }
      continue;
    }

    const exact = Number(rangePart);
    if (Number.isInteger(exact) && exact === value) {
      return true;
    }
  }
  return false;
}

export function isValidCronExpression(expr: string): boolean {
  const fields = expr.trim().split(/\s+/);
  return fields.length === 5;
}

export function matchesCronExpression(expr: string, date: Date): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];

  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const dom = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  const dow = date.getUTCDay();

  return (
    matchField(minExpr, minute, 0, 59) &&
    matchField(hourExpr, hour, 0, 23) &&
    matchField(domExpr, dom, 1, 31) &&
    matchField(monthExpr, month, 1, 12) &&
    matchField(dowExpr, dow, 0, 6)
  );
}

export function computeNextRunAt(expr: string, fromDate: Date = new Date()): Date | null {
  if (!isValidCronExpression(expr)) return null;
  const cursor = new Date(fromDate.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  // Search up to 31 days ahead (44,640 minutes)
  for (let i = 0; i < 44_640; i++) {
    if (matchesCronExpression(expr, cursor)) {
      return cursor;
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  return null;
}
