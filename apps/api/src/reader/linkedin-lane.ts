import { Logger } from '@nestjs/common';

const MIN_GAP_MS = 30_000;
const MAX_GAP_MS = 90_000;

/** Resolves after `ms`; rejects with the abort reason if the signal is or becomes aborted. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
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

/** Whether `p` settles within `ms` (it keeps running either way). */
export async function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = p.then(() => true, () => true);
  const late = new Promise<false>((r) => (timer = setTimeout(() => r(false), ms)));
  return Promise.race([done, late]).finally(() => clearTimeout(timer));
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
  private readonly labels: string[] = [];
  private readonly waiters: Array<() => void> = [];
  private readonly log = new Logger('linkedin-lane');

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

  /** Labels of the current holders (for logs). */
  holderLabels(): string[] {
    return [...this.labels];
  }

  private stamp(): void {
    this.lastNavAt = this.now();
    this.gap = this.draw();
  }

  /**
   * Marks the lane held until the returned release runs (idempotent). `stamp` starts a fresh gap at release (a
   * holder that navigated outside withNavigation). The last release grants the oldest waiting acquirer in the same
   * synchronous step, so nothing else (the pipeline's next claim) can slip in between.
   */
  hold(label = 'run', waitedMs = 0, holders = this.holderLabels()): (opts?: { stamp?: boolean }) => void {
    this.holders++;
    this.labels.push(label);
    const at = this.now();
    this.log.log({ event: 'lane-acquire', label, waitedMs, holders });
    let released = false;
    return (opts) => {
      if (released) return;
      released = true;
      this.log.log({ event: 'lane-release', label, heldMs: this.now() - at });
      if (opts?.stamp) this.stamp();
      this.holders--;
      this.labels.splice(this.labels.indexOf(label), 1);
      if (this.holders === 0) this.waiters.shift()?.();
    };
  }

  /**
   * Takes the whole lane in FIFO order, behind every current holder and earlier acquirer. Rejects with the abort
   * reason if `signal` aborts first (a waiter that aborts leaves the queue). The caller must release.
   * Pages are then loaded with withNavigation inside the hold, which keeps the 30-90 s gap.
   */
  acquire(label: string, signal: AbortSignal): Promise<(opts?: { stamp?: boolean }) => void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.holders === 0) return Promise.resolve(this.hold(label));
    // The holders at the moment this acquire starts to wait: who it waits for.
    const holders = this.holderLabels();
    const since = this.now();
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        resolve(this.hold(label, this.now() - since, holders));
      };
      const onAbort = () => {
        this.waiters.splice(this.waiters.indexOf(grant), 1);
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(grant);
    });
  }

  /**
   * Runs `fn` alone in the lane after the gap. `fn` calls `markStart()` immediately before its `goto`: that is where
   * the abort is checked last and where the next gap starts counting, so a slow Chrome launch inside `fn` never
   * shortens it. If `fn` settles without a successful markStart, the gap counts from its end (the safe side: it may
   * have navigated).
   */
  async withNavigation<T>(fn: (markStart: () => void) => Promise<T>, signal: AbortSignal): Promise<T> {
    const release = this.hold('nav');
    const prev = this.tail;
    let done!: () => void;
    this.tail = new Promise<void>((r) => (done = r));
    let entered = false;
    let marked = false;
    try {
      await prev;
      await sleep(this.waitMs(this.now()), signal);
      entered = true;
      return await fn(() => {
        signal.throwIfAborted();
        marked = true;
        this.stamp();
      });
    } finally {
      if (entered && !marked) this.stamp();
      done();
      release();
    }
  }
}
