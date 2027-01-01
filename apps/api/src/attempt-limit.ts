import { AppError, hashToken } from '@actionbridge/shared';

/**
 * Counts attempts per key, whatever address they come from: a caller can forge
 * the address through X-Forwarded-For. Held in memory, like the other limits.
 */
export class AttemptLimit {
  private readonly attempts = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly message: string,
    private readonly maxKeys = 50_000,
  ) {}

  /** Counts an attempt, or refuses it. Call before checking a password, so parallel guesses are all counted. */
  take(key: string): void {
    const now = Date.now();
    const id = hashToken(key);
    const recent = (this.attempts.get(id) ?? []).filter((time) => now - time < this.windowMs);
    if (recent.length >= this.max) this.refuse(recent[0]! + this.windowMs - now);
    // Re-insert so the map stays ordered by last use.
    this.attempts.delete(id);
    if (this.attempts.size >= this.maxKeys && !this.makeRoom(now)) this.refuse(this.windowMs);
    this.attempts.set(id, [...recent, now]);
  }

  /** Drops the least recently used key that is not locked out, so a flood of other keys cannot lift a lockout. */
  private makeRoom(now: number): boolean {
    for (const [id, times] of this.attempts) {
      const live = times.filter((time) => now - time < this.windowMs).length;
      if (live < this.max) return this.attempts.delete(id);
    }
    return false;
  }

  private refuse(waitMs: number): never {
    throw new AppError({
      code: 'RATE_LIMITED', statusCode: 429, safeMessage: this.message, retryable: true,
      retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
    });
  }

  clear(key: string): void {
    this.attempts.delete(hashToken(key));
  }
}
