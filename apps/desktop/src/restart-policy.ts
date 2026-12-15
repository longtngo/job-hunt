const WINDOW_MS = 5 * 60_000;
const DELAYS = [1000, 5000, 30000] as const;

export class RestartPolicy {
  private restarts: number[] = [];

  next(now: number): { action: 'restart'; delayMs: 1000 | 5000 | 30000 } | { action: 'give-up' } {
    this.restarts = this.restarts.filter((t) => now - t < WINDOW_MS);
    if (this.restarts.length >= DELAYS.length) return { action: 'give-up' };
    const delayMs = DELAYS[this.restarts.length];
    this.restarts.push(now);
    return { action: 'restart', delayMs };
  }
}
