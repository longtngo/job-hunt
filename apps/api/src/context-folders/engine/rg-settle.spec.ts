import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { MAX_RG, runRg, rg } from './rg';
import { mkTree } from './test/fixture';

// A stand-in rg that writes 100,000 lines (far past the pipe buffer) and then sleeps.
async function bigRg(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'rmcp-bigrg-'));
  await writeFile(join(dir, 'rg'), `#!/bin/sh\nexec '${process.execPath}' -e "process.stdout.write('line\\\\n'.repeat(100000)); setTimeout(() => undefined, 60000)"\n`);
  await chmod(join(dir, 'rg'), 0o755);
  const prev = rg.path;
  rg.path = join(dir, 'rg');
  onTestFinished(async () => { rg.path = prev; await rm(dir, { recursive: true, force: true }); });
}

it('a deadline settles the run and frees the slot even when onLine never settles and rg has unread output', async () => {
  const t = await mkTree({ 'a.md': 'x\n' });
  await bigRg();
  const hang = () => new Promise<never>(() => undefined);
  const runs = Array.from({ length: MAX_RG + 1 }, () => runRg(t.root, ['-F', '--', 'x'], { onLine: hang, timeoutMs: 300 }));
  const t0 = Date.now();
  const all = await Promise.race([Promise.all(runs), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  expect(all).not.toBeNull();
  expect(all!.every((r) => r.timedOut)).toBe(true);
  expect(Date.now() - t0).toBeLessThan(1500); // the queued run got a slot and timed out in its own 300 ms
  await t.cleanup();
});
