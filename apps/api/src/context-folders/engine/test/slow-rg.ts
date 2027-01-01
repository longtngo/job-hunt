import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { onTestFinished } from 'vitest';
import { rg } from '../rg';

// Puts a stand-in in place of rg that sleeps until killed, so a timeout test can never lose the race to a fast real rg.
// With `onlyIn` (a root dir) the stand-in sleeps only when run from that dir and execs the real rg elsewhere.
// With `emit`, the stand-in prints that one line to stdout before it sleeps (a match event, then a hang).
// `ready(n)` resolves once n stand-ins have written their pid (so a faked timer is advanced only after the child exists).
// `done()` restores rg and returns the pids it recorded (the caller asserts they are gone); whatever is left is killed and removed when the test ends.
export async function slowRg(onlyIn?: string, emit = ''): Promise<{ ready(n?: number): Promise<void>; done(): Promise<number[]>; args(): Promise<string[]> }> {
  const real = rg.path;
  const dir = await mkdtemp(join(tmpdir(), 'rmcp-slowrg-'));
  const pids = join(dir, 'pids');
  const argsFile = join(dir, 'args');
  const guard = onlyIn === undefined ? '' : `[ "$(pwd -P)" = '${onlyIn}' ] || exec '${real}' "$@"\n`;
  await writeFile(join(dir, 'rg'), `#!/bin/sh\n${guard}echo "$*" >> '${argsFile}'\n${emit === '' ? '' : `printf '%s\\n' '${emit}'\n`}echo $$ >> '${pids}'\nexec sleep 60\n`);
  await chmod(join(dir, 'rg'), 0o755);
  rg.path = join(dir, 'rg');
  const recorded = async () => (await readFile(pids, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
  // runs after the test body, also when it threw or timed out: a broken timer cannot leave the stand-in in place or a sleep running
  onTestFinished(async () => {
    rg.path = real;
    for (const p of await recorded()) try { process.kill(p, 'SIGKILL'); } catch { /* gone */ }
    await rm(dir, { recursive: true, force: true });
  });
  const args = async () => (await readFile(argsFile, 'utf8').catch(() => '')).split('\n').filter(Boolean); // one line per start, in start order
  // polls with node:timers/promises: vi.waitFor would advance the faked timers the caller is holding back
  const ready = async (n = 1) => {
    for (let i = 0; (await recorded()).length < n; i++) {
      if (i > 800) throw new Error(`stand-in rg wrote fewer than ${n} pids in 4 s`);
      await sleep(5);
    }
  };
  return { ready, args, done: async () => { rg.path = real; return recorded(); } };
}

export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
