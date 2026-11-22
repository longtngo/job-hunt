const MIN_GAP_MS = 30_000;
const MAX_GAP_MS = 90_000;

/** Resolves after `ms`; rejects with the abort reason if the signal is or becomes aborted. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The one LinkedIn window (I8): at most one navigation at a time, navigation starts at least a random 30-90 s gap
 * apart (the first one counted from boot). `busy` covers every holder: a pipeline run between its navigations (hold)
 * and any caller inside withNavigation (gap wait included).
 */
export class LinkedinLane {
  private holders = 0;
  private lastNavAt: number;
  private gap: number;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly random: () => number = Math.random,
  ) {
    this.lastNavAt = now();
    this.gap = this.draw();
  }

  private draw(): number {
    return MIN_GAP_MS + Math.floor(this.random() * (MAX_GAP_MS - MIN_GAP_MS + 1));
  }

  get busy(): boolean {
    return this.holders > 0;
  }

  waitMs(now: number): number {
    return Math.max(0, this.lastNavAt + this.gap - now);
  }

  canStart(now: number): boolean {
    return !this.busy && this.waitMs(now) === 0;
  }

  /** Marks the lane held until the returned release runs (idempotent). */
  hold(): () => void {
    this.holders++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holders--;
    };
  }

  /**
   * Runs `fn` alone in the lane after the gap. `fn` calls `markStart()` immediately before its `goto`: that is where
   * the abort is checked last and where the next gap starts counting, so a slow Chrome launch inside `fn` never
   * shortens it. If `fn` settles without a successful markStart, the gap counts from its end (the safe side: it may
   * have navigated).
   */
  async withNavigation<T>(fn: (markStart: () => void) => Promise<T>, signal: AbortSignal): Promise<T> {
    const release = this.hold();
    const prev = this.tail;
    let done!: () => void;
    this.tail = new Promise<void>((r) => (done = r));
    let entered = false;
    let marked = false;
    const stamp = () => {
      this.lastNavAt = this.now();
      this.gap = this.draw();
    };
    try {
      await prev;
      await sleep(this.waitMs(this.now()), signal);
      entered = true;
      return await fn(() => {
        signal.throwIfAborted();
        marked = true;
        stamp();
      });
    } finally {
      if (entered && !marked) stamp();
      done();
      release();
    }
  }
}
