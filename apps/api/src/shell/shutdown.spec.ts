import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validPid } from './children';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (cond: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return cond();
};

let home: string;
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('killOnShutdown', () => {
  it('on SIGTERM with a request still open: the tracked child is gone and the process exits well inside 10 s', async () => {
    home = mkdtempSync(join(tmpdir(), 'jh-shut-'));
    const p = spawn(process.execPath, [join(__dirname, 'shutdown.fixture.ts'), home], { stdio: ['ignore', 'pipe', 'ignore'] });
    const { port, child } = await new Promise<{ port: number; child: number }>((res) => p.stdout!.once('data', (b) => res(JSON.parse(String(b)))));
    const exited = new Promise<number | null>((r) => p.once('exit', r));
    // A request that never gets an answer.
    const sock = createConnection(port, '127.0.0.1');
    sock.on('error', () => undefined);
    await new Promise((r) => sock.once('connect', r));
    sock.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
    await new Promise((r) => setTimeout(r, 100));
    expect(alive(child)).toBe(true);
    const t0 = Date.now();
    p.kill('SIGTERM');
    const code = await Promise.race([exited, new Promise<string>((r) => setTimeout(r, 5000, 'hung'))]);
    const took = Date.now() - t0;
    sock.destroy();
    if (code === 'hung') {
      p.kill('SIGKILL');
      if (validPid(child)) try { process.kill(-child, 'SIGKILL'); } catch { /* gone */ }
    }
    expect(code).toBe(0);
    expect(took).toBeLessThan(3000);
    expect(await until(() => !alive(child), 2000)).toBe(true);
  }, 15000);
});
