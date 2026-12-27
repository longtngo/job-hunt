import { Worker } from 'node:worker_threads';
import { JOB_LINK_RULES } from './job-link';

/**
 * Milliseconds of CPU time allowed to match 1,000 hrefs of 2,048 chars (invariant 5: rule matching cannot stall a page).
 * CPU time bounds what a match costs; time spent waiting for a core on a busy machine is not the rule's doing.
 */
const BUDGET_MS = 200;
/**
 * A synchronous match cannot be interrupted, so the worker is terminated instead of cancelled. This is wall time, which a
 * busy machine stretches (a 25 ms match measured 2.9 s at background priority under load), so a rule gets a long one:
 * the budget above, on CPU time, is what it is judged by. The control arm passes on a timeout, so it keeps a short one.
 */
const RULE_TIMEOUT_MS = 30_000;
const CONTROL_TIMEOUT_MS = 5000;

type FuzzResult = { id: string; cpuMs: number; hits: number };

/** Runs one rule in a worker and resolves null when it is terminated on the hard timeout. */
function fuzz(pattern: URLPatternInit | null, sample: string, id: string, timeoutMs: number, burnUs?: number): Promise<FuzzResult | null> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./job-link.fuzz-worker.mjs', import.meta.url));
    const done = (value: FuzzResult | null) => {
      clearTimeout(timer);
      worker.removeAllListeners();
      void worker.terminate().then(() => resolve(value));
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    worker.once('message', (msg: FuzzResult) => done(msg));
    worker.once('error', () => done(null));
    worker.postMessage({ id, pattern, sample, burnUs });
  });
}

describe('job-link fuzz (invariant 5)', () => {
  it.each(JOB_LINK_RULES.map((r) => [r.id, r.pattern, r.sample] as const))('%s matches 1,000 near-miss hrefs inside the budget', async (id, pattern, sample) => {
    const result = await fuzz(pattern, sample, id, RULE_TIMEOUT_MS);
    expect(result, `rule ${id} timed out`).not.toBeNull();
    const cpuMs = result ? result.cpuMs : Number.POSITIVE_INFINITY;
    expect(cpuMs, `rule ${id} took ${cpuMs} ms of CPU for 1,000 hrefs`).toBeLessThan(BUDGET_MS);
  }, RULE_TIMEOUT_MS + 2000);

  it('the harness reports a hit: an unsafe pattern that bypasses isSafeRule blows the budget', async () => {
    // `/*-*-*-*/job/*` is the shape isSafeRule exists to reject. Fed straight to new URLPattern it must be
    // slow or time out, which is what proves the budget above can fail at all.
    const result = await fuzz({ protocol: 'https', hostname: 'x.example', pathname: '/*-*-*-*/job/*' }, 'https://x.example/a/job/b', 'control', CONTROL_TIMEOUT_MS);
    expect(result === null || result.cpuMs >= BUDGET_MS, 'the control arm must time out or exceed the budget').toBe(true);
  }, CONTROL_TIMEOUT_MS + 2000);

  it('the meter reads CPU time: 50 ms of CPU work then a 200 ms sleep reads 50 ms', async () => {
    // The control arm above ends on its timeout, so it never reads the meter: this one does. A small burn, so a busy
    // machine finishes it as soon as it finishes a rule.
    const result = await fuzz(null, '', 'meter', RULE_TIMEOUT_MS, 50_000);
    expect(result, 'the meter arm timed out').not.toBeNull();
    const cpuMs = result ? result.cpuMs : 0;
    expect(cpuMs).toBeGreaterThanOrEqual(50);
    expect(cpuMs).toBeLessThan(100);
  }, RULE_TIMEOUT_MS + 2000);
});