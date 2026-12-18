import { Worker } from 'node:worker_threads';
import { JOB_LINK_RULES } from './job-link';

/** Milliseconds allowed to match 1,000 hrefs of 2,048 chars (invariant 5: rule matching cannot stall a page). */
const BUDGET_MS = 200;
/** A synchronous match cannot be interrupted, so the worker is terminated instead of cancelled. */
const HARD_TIMEOUT_MS = 5000;

type FuzzResult = { id: string; elapsed: number; hits: number };

/** Runs one rule in a worker and resolves null when it is terminated on the hard timeout. */
function fuzz(pattern: URLPatternInit, sample: string, id: string): Promise<FuzzResult | null> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./job-link.fuzz-worker.mjs', import.meta.url));
    const done = (value: FuzzResult | null) => {
      clearTimeout(timer);
      worker.removeAllListeners();
      void worker.terminate().then(() => resolve(value));
    };
    const timer = setTimeout(() => done(null), HARD_TIMEOUT_MS);
    worker.once('message', (msg: FuzzResult) => done(msg));
    worker.once('error', () => done(null));
    worker.postMessage({ id, pattern, sample });
  });
}

describe('job-link fuzz (invariant 5)', () => {
  it.each(JOB_LINK_RULES.map((r) => [r.id, r.pattern, r.sample] as const))('%s matches 1,000 near-miss hrefs inside the budget', async (id, pattern, sample) => {
    const result = await fuzz(pattern, sample, id);
    expect(result, `rule ${id} timed out`).not.toBeNull();
    const elapsed = result ? result.elapsed : Number.POSITIVE_INFINITY;
    expect(elapsed, `rule ${id} took ${elapsed} ms for 1,000 hrefs`).toBeLessThan(BUDGET_MS);
  }, HARD_TIMEOUT_MS + 2000);

  it('the harness reports a hit: an unsafe pattern that bypasses isSafeRule blows the budget', async () => {
    // `/*-*-*-*/job/*` is the shape isSafeRule exists to reject. Fed straight to new URLPattern it must be
    // slow or time out, which is what proves the budget above can fail at all.
    const result = await fuzz({ protocol: 'https', hostname: 'x.example', pathname: '/*-*-*-*/job/*' }, 'https://x.example/a/job/b', 'control');
    expect(result === null || result.elapsed >= BUDGET_MS, 'the control arm must time out or exceed the budget').toBe(true);
  }, HARD_TIMEOUT_MS + 2000);
});