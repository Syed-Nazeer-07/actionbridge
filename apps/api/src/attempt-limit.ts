import { AppError, hashToken } from '@actionbridge/shared';

/**
 * Counts attempts per key, whatever address they come from: a caller can forge
 * the address through X-Forwarded-For. Held in memory, like the other limits.
 */
export class AttemptLimit {
  private readonly attempts = new Map<string, number[]>();

  constructor(private readonly max: number, private readonly windowMs: number, private readonly message: string) {}

  /** Counts an attempt, or refuses it. Call before checking a password, so parallel guesses are all counted. */
  take(key: string): void {
    const now = Date.now();
    const id = hashToken(key);
    const recent = (this.attempts.get(id) ?? []).filter((time) => now - time < this.windowMs);
    if (recent.length >= this.max) {
      throw new AppError({
        code: 'RATE_LIMITED', statusCode: 429, safeMessage: this.message, retryable: true,
        retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000)),
      });
    }
    // Re-insert so the map stays ordered by last use, then drop the oldest.
    this.attempts.delete(id);
    if (this.attempts.size >= 50_000) this.attempts.delete(this.attempts.keys().next().value!);
    this.attempts.set(id, [...recent, now]);
  }

  clear(key: string): void {
    this.attempts.delete(hashToken(key));
  }
}
