export class InMemoryToolRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  checkAndRecord(userId: string, toolName: string, maxCallsPerMinute: number): {
    allowed: boolean;
    remaining: number;
    retryAfterSeconds: number;
  } {
    const now = Date.now();
    const windowStart = now - 60_000;
    const key = `${userId}:${toolName}`;
    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > windowStart);

    if (active.length >= maxCallsPerMinute) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    active.push(now);
    this.buckets.set(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, maxCallsPerMinute - active.length),
      retryAfterSeconds: 0,
    };
  }
}
