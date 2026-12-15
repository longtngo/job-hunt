import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { hostileDir } from './test-dir';
import { listenOnce, loadOrPickPort, PORT_RANGE, pickPort } from './port-store';

const free = async () => true;
const busy = async () => false;

describe('loadOrPickPort', () => {
  it('reuses a saved free port', async () => {
    const f = join(hostileDir(), 'port -1 \n$.txt');
    writeFileSync(f, '4321\n');
    const pick = vi.fn(async () => 9);
    expect(await loadOrPickPort(f, free, pick)).toEqual({ port: 4321, changed: false });
    expect(pick).not.toHaveBeenCalled();
  });
  it('re-picks a busy port and updates the file', async () => {
    const f = join(hostileDir(), 'port.txt');
    writeFileSync(f, '4321');
    expect(await loadOrPickPort(f, busy, async () => 4400)).toEqual({ port: 4400, changed: true });
    expect(readFileSync(f, 'utf8').trim()).toBe('4400');
  });
  it('picks and creates the file (and its folder) when none exists', async () => {
    const f = join(hostileDir(), 'sub dir', 'port.txt');
    expect(await loadOrPickPort(f, free, async () => 4401)).toEqual({ port: 4401, changed: true });
    expect(readFileSync(f, 'utf8').trim()).toBe('4401');
  });
  it.each(['abc', '000004321', '0', '70000', '12.5', '-3', '', '4321 x'])('treats %j as no saved port', async (text) => {
    const f = join(hostileDir(), 'port.txt');
    writeFileSync(f, text);
    const isFree = vi.fn(free);
    expect(await loadOrPickPort(f, isFree, async () => 4402)).toEqual({ port: 4402, changed: true });
    expect(isFree).not.toHaveBeenCalled();
  });
});

describe('pickPort', () => {
  const hold = (port: number) => new Promise<Server>((res) => { const s = createServer(); s.listen(port, '127.0.0.1', () => res(s)); });
  const seq = (...xs: number[]) => { let i = 0; return () => xs[i++ % xs.length]; };
  const servers: Server[] = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r)))); });

  it('chooses inside the fixed range, below the ephemeral ranges', async () => {
    const seen: number[] = [];
    const p = await pickPort(async (x) => (seen.push(x), x));
    expect(p).toBeGreaterThanOrEqual(20000);
    expect(p).toBeLessThanOrEqual(29999);
    expect(PORT_RANGE.max).toBeLessThan(32768);
    expect(seen).toEqual([p]);
  });
  it('covers both ends of the range', async () => {
    expect(await pickPort(async (x) => x, { random: () => 0 })).toBe(20000);
    expect(await pickPort(async (x) => x, { random: () => 0.9999999 })).toBe(29999);
  });
  // two adjacent ports the OS just proved free (never a fixed number another process on the machine may hold)
  const freePair = async () => {
    for (;;) {
      const a = (await listenOnce(0)) as number;
      if ((await listenOnce(a + 1)) !== null) return a;
    }
  };
  it('skips a port something else holds (a real listener) and takes the next candidate', async () => {
    const a = await freePair();
    servers.push(await hold(a));
    const p = await pickPort(listenOnce, { range: { min: a, max: a + 1 }, random: seq(0, 0.99) });
    expect(p).toBe(a + 1);
  });
  it('falls back to an OS-assigned port when the whole range is busy', async () => {
    const a = (await listenOnce(0)) as number;
    servers.push(await hold(a));
    const p = await pickPort(listenOnce, { range: { min: a, max: a }, tries: 3 });
    expect(p).toBeGreaterThan(0);
    expect(p).not.toBe(a);
  });
  it('is 0 only when even the OS refuses', async () => {
    expect(await pickPort(async () => null, { tries: 2 })).toBe(0);
  });
});

describe('listenOnce binds the IPv4 loopback only', () => {
  it('a listener on ::1 does not make the port busy (the API itself listens on 127.0.0.1)', async () => {
    const six = createServer();
    const bound = await new Promise<boolean>((r) => {
      six.once('error', () => r(false));
      six.listen(0, '::1', () => r(true));
    });
    if (!bound) return; // no IPv6 loopback here: nothing to tell apart
    try {
      const p = (six.address() as { port: number }).port;
      expect(await listenOnce(p)).toBe(p);
    } finally {
      await new Promise((r) => six.close(r));
    }
  });
});
