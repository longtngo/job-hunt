import type { Page, Request, Response } from 'playwright';

/** Window: how long a file set owns the uploads the page raises; quiet: no upload by then means the page keeps the file until submit; pending: an upload still unanswered by then did not finish. */
export type UploadMs = { window: number; quiet: number; pending: number };
export const UPLOAD_MS: UploadMs = { window: 10_000, quiet: 3000, pending: 60_000 };

type Upload = { win: Win; answered: boolean };
/** The uploads one file set raised: `fail` is the first reason one failed, `ok` that one answered 2xx. */
type Win = { key: string; at: number; n: number; uploads: Upload[]; fail?: string; ok: boolean };

/**
 * Tells whether a page took a file set into one of its fields: the multipart non-GET XHR/Fetch requests it raises after
 * the set (the gate fails a blocked one as `requestfailed`) belong to the field opened last, for `ms.window`.
 * The request body is not readable here (postDataBuffer() is null for these), so attribution is by timing alone.
 */
export class UploadTracker {
  /** The open window: the last `open`'s, whatever its key (one file set at a time). */
  private win?: Win;
  /** Each key's latest window; an older one's late answer says nothing about the file now in the field. */
  private readonly latest = new Map<string, Win>();
  private readonly refused = new Map<string, string>();
  private readonly seen = new Map<Request, Upload>();
  private readonly waiters = new Set<() => void>();
  private opened = 0;

  constructor(
    private readonly page: Page,
    private readonly now: () => number = Date.now,
    private readonly ms: UploadMs = UPLOAD_MS,
  ) {
    page.on('request', this.onRequest);
    page.on('requestfailed', this.onFailed);
    page.on('response', this.onResponse);
  }

  /** A file is about to be set into `key`: the uploads the page raises from now are its. */
  open(key: string): void {
    this.win = { key, at: this.now(), n: ++this.opened, uploads: [], ok: false };
    this.latest.set(key, this.win);
  }

  /**
   * The field `from` is now the input `to` (a remount): its window, answer and refusal go with it, so a late answer still lands on the field the user sees.
   * False, and nothing moves, when `to` has a window of its own: it was set later than anything `from` holds, so its own answer is the field's.
   */
  rekey(from: string, to: string): boolean {
    if (from === to) return true;
    if (this.latest.has(to)) return false;
    const w = this.latest.get(from);
    if (w) {
      w.key = to;
      this.latest.delete(from);
      this.latest.set(to, w);
    }
    const why = this.refused.get(from);
    if (why !== undefined) {
      this.refused.delete(from);
      this.refused.set(to, why);
    }
    return true;
  }

  /** Why the page refused the file in `key` (a failure at any time in its latest window), until a later set is taken. */
  refusedOf(key: string): string | undefined {
    return this.refused.get(key);
  }

  /** The latest set into `key` is not decided yet: an upload unanswered, or no upload seen and the quiet time not over. */
  inFlight(key: string): boolean {
    const w = this.latest.get(key);
    return !!w && !w.fail && !w.ok && (w.uploads.some((u) => !u.answered) || this.now() < w.at + this.ms.quiet);
  }

  /**
   * 'taken' on the first 2xx, or when no upload was raised within `quiet`; {refused} on a failure (its error text or
   * `status <n>`) or when an upload is still unanswered at `pending`. `needUpload`: a page that uploads on its own (Greenhouse)
   * and raised none within `quiet` did not take the file ('no upload started'). A failure after 'taken' still sets `refusedOf`.
   * Rejects when `signal` aborts, with no change of state: the window stays open for what the page still raises.
   */
  settle(key: string, signal: AbortSignal, needUpload = false): Promise<'taken' | { refused: string }> {
    const w = this.latest.get(key);
    if (!w) return Promise.resolve('taken');
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const end = () => {
        this.waiters.delete(check);
        signal.removeEventListener('abort', abort);
        clearTimeout(timer);
      };
      const check = () => {
        // One clock read per check: a second read that ticked onto the quiet bound would find no bound ahead but `pending`.
        const now = this.now();
        const age = now - w.at;
        if (!w.fail && !w.ok && age >= this.ms.pending) this.fail(w, 'did not finish');
        if (needUpload && !w.fail && !w.ok && w.uploads.length === 0 && age >= this.ms.quiet) this.fail(w, 'no upload started');
        const decided = w.fail ? { refused: w.fail } : w.ok || (age >= this.ms.quiet && w.uploads.every((u) => u.answered)) ? ('taken' as const) : undefined;
        if (!decided) {
          // The next bound still ahead of this read: a timer may fire a millisecond before the clock reads the bound.
          const next = [this.ms.quiet, this.ms.pending].map((d) => w.at + d - now).find((d) => d > 0);
          clearTimeout(timer);
          if (next !== undefined) timer = setTimeout(check, next);
          return;
        }
        end();
        if (decided === 'taken' && this.latest.get(w.key) === w) this.refused.delete(w.key); // the window's own key: a rekey may have moved it
        resolve(decided);
      };
      const abort = () => (end(), reject(signal.reason));
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort);
      this.waiters.add(check);
      check();
    });
  }

  /** Resolves once the open window has ended (10 s from its set, or at once when it already failed or none is open): a 'taken' is provisional until then. */
  async windowEnd(signal: AbortSignal): Promise<void> {
    for (;;) {
      const w = this.win;
      const left = w && !w.fail ? w.at + this.ms.window - this.now() : 0;
      if (left <= 0) return;
      signal.throwIfAborted();
      await new Promise<void>((ok, no) => {
        const timer = setTimeout(ok, left);
        signal.addEventListener('abort', () => (clearTimeout(timer), no(signal.reason)), { once: true });
      });
    }
  }

  dispose(): void {
    this.page.off('request', this.onRequest);
    this.page.off('requestfailed', this.onFailed);
    this.page.off('response', this.onResponse);
  }

  private fail(w: Win, reason: string): void {
    w.fail ??= reason;
    // Recorded unless a window set later owns the key: a re-key that put an older window there can never hide this refusal (the safe side).
    if ((this.latest.get(w.key)?.n ?? 0) <= w.n) this.refused.set(w.key, w.fail);
  }

  private wake(): void {
    for (const check of [...this.waiters]) check();
  }

  private readonly onRequest = (r: Request): void => {
    const w = this.win;
    if (!w || this.now() >= w.at + this.ms.window) return;
    if (r.method() === 'GET' || !['xhr', 'fetch'].includes(r.resourceType()) || !/^multipart\/form-data/i.test(r.headers()['content-type'] ?? '')) return;
    const u = { win: w, answered: false };
    w.uploads.push(u);
    this.seen.set(r, u);
  };

  private readonly onFailed = (r: Request): void => this.answer(r, r.failure()?.errorText || 'failed');

  private readonly onResponse = (res: Response): void => this.answer(res.request(), res.status() >= 200 && res.status() < 300 ? null : `status ${res.status()}`);

  /** An upload ended: `reason` when it failed, null when the page took it. */
  private answer(r: Request, reason: string | null): void {
    const u = this.seen.get(r);
    if (!u) return;
    u.answered = true;
    if (reason) this.fail(u.win, reason);
    else u.win.ok = true;
    this.wake();
  }
}
