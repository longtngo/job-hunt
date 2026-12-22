import { join } from 'node:path';
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { hostileDir } from './test-dir';
import { claimUpdateNotice, readJsonCapped, CHECK_EVERY_MS, FIRST_CHECK_MS, scheduleUpdateChecks, checkLatest, isNewer, isReleaseTag, updateDialog, type CheckResult } from './updates';

describe('isReleaseTag', () => {
  it.each([['v2026.12.0', true], ['v2026.1.10', true], ['v2026.12.01', false], ['2026.12.0', false], ['v2026.13.0', false],
    ['v2026.0.1', false], ['v20261.1.1', false], ['v26.1.1', false], ['v2026.12', false], ['v2026.12.0\n', false], ['xv2026.12.0', false], ['v2026.12.0-rc1', false]])(
    '%j -> %s', (t, ok) => expect(isReleaseTag(t)).toBe(ok));
});

describe('isNewer', () => {
  it.each([['2027.1.0', '2026.12.1', true], ['2026.12.2', '2026.12.1', true], ['2026.12.1', '2026.12.1', false],
    ['2026.2.0', '2026.12.0', false], ['2026.12.10', '2026.12.9', true], ['2026.12.9', '2026.12.10', false],
    ['bad', '2026.12.1', false], ['2027.1.0', 'bad', false]])('%s vs %s -> %s', (a, b, r) => expect(isNewer(a, b)).toBe(r));
});

describe('checkLatest', () => {
  it('returns the version and a url built from the tag, asking the latest-release endpoint', async () => {
    const fetchJson = vi.fn(async () => ({ tag_name: 'v2026.12.2', html_url: 'https://evil.example/x' }));
    expect(await checkLatest(fetchJson, '2026.12.1')).toEqual({
      kind: 'newer',
      version: '2026.12.2',
      url: 'https://github.com/longtngo/job-hunt/releases/tag/v2026.12.2',
    });
    expect(fetchJson).toHaveBeenCalledWith('https://api.github.com/repos/longtngo/job-hunt/releases/latest');
  });
  it.each([
    ['same version', { tag_name: 'v2026.12.1' }],
    ['older version', { tag_name: 'v2026.11.9' }],
  ])('current for %s', async (_n, body) => {
    expect(await checkLatest(async () => body, '2026.12.1')).toEqual({ kind: 'current' });
  });
  it.each([
    ['malformed tag', { tag_name: 'v2027.1.0/../x' }],
    ['non-string tag', { tag_name: 5 }],
    ['a tag with no leading v (the rest is a newer version)', { tag_name: 'x2026.12.5' }],
    ['an array holding a tag', { tag_name: ['v2026.12.5'] }],
    ['not an object', null],
    ['a string', 'v2027.1.0'],
  ])('failed (unexpected answer) for %s', async (_n, body) => {
    expect(await checkLatest(async () => body, '2026.12.1')).toEqual({ kind: 'failed', reason: 'unexpected answer from GitHub' });
  });
  describe('logs one line per outcome', () => {
    const run = async (body: unknown) => {
      const lines: string[] = [];
      const r = await checkLatest(async () => body, '2026.12.1', (l) => lines.push(l));
      return { r, lines };
    };
    it.each([['same version', 'v2026.12.1'], ['older version', 'v2026.11.9']])('up to date: %s', async (_n, tag) => {
      expect(await run({ tag_name: tag })).toEqual({ r: { kind: 'current' }, lines: ['update check: up to date (v2026.12.1)'] });
    });
    it('a newer version logs nothing here (the caller logs "update available")', async () => {
      expect((await run({ tag_name: 'v2026.12.2' })).lines).toEqual([]);
    });
    it.each(['v2027.1.0/../x', 'v2026.12.0\n', '$(x) |[*] -rf', 'v' + 'a'.repeat(500)])('a rejected tag is printed quoted and cut: %j', async (tag) => {
      const { r, lines } = await run({ tag_name: tag });
      expect(r).toEqual({ kind: 'failed', reason: 'unexpected answer from GitHub' });
      expect(lines).toEqual([`update check: ignored tag ${JSON.stringify(tag.slice(0, 40))}`]);
      expect(lines[0]).not.toMatch(/[\r\n]/);
    });
    it.each([[5, '(number)'], [null, '(null)'], [undefined, '(undefined)']])('a non-string tag %j', async (tag, shown) => {
      expect((await run({ tag_name: tag })).lines).toEqual([`update check: ignored tag ${shown}`]);
    });
  });
  const failed = async (e: unknown) => checkLatest(async () => { throw e; }, '2026.12.1');
  const UNEXPECTED = 'unexpected answer from GitHub';
  const SLOW = 'GitHub took too long to answer';
  const OFFLINE = "couldn't reach GitHub, check your internet connection";
  const UNREACHED = "couldn't reach GitHub";
  it.each<[string, unknown, string]>([
    ['no body', new Error('no body'), UNEXPECTED],
    ['an answer over the cap', new Error('release answer over 262144 bytes'), UNEXPECTED],
    ['a status GitHub answered', new Error('GitHub answered 403'), 'GitHub answered 403'],
    ['the abort signal timing out', new DOMException('x', 'TimeoutError'), SLOW],
    ['a timeout known by its text', new Error('The operation was aborted due to timeout'), SLOW],
    ...['ERR_TIMED_OUT', 'ERR_CONNECTION_TIMED_OUT'].map((c): [string, unknown, string] => [c, new Error(`net::${c}`), SLOW]),
    ...['ERR_INTERNET_DISCONNECTED', 'ERR_NAME_NOT_RESOLVED', 'ERR_NAME_RESOLUTION_FAILED', 'ERR_NETWORK_CHANGED', 'ERR_ADDRESS_UNREACHABLE', 'ERR_NETWORK_IO_SUSPENDED']
      .map((c): [string, unknown, string] => [c, new Error(`net::${c}`), OFFLINE]),
    ['an unknown code', new Error('net::ERR_CERT_AUTHORITY_INVALID'), UNREACHED],
    ['a thrown non-Error', 'net::ERR_TIMED_OUT', UNREACHED],
    ['a long message', new Error('x'.repeat(500)), UNREACHED],
    ['a status with more text after it', new Error('GitHub answered 403 <html>'), UNREACHED],
  ])('says why in plain words for %s', async (_n, e, reason) => {
    expect(await failed(e)).toEqual({ kind: 'failed', reason });
  });
  it('a JSON SyntaxError (its message quotes the body) gives the fixed reason, never the body', async () => {
    const fetchJson = async () => JSON.parse('<!DOCTYPE html><title>portal</title>');
    expect(await checkLatest(fetchJson, '2026.12.1')).toEqual({ kind: 'failed', reason: 'unexpected answer from GitHub' });
  });
});

describe('updateDialog', () => {
  it.each<[CheckResult, { message: string; buttons: string[] }]>([
    [{ kind: 'newer', version: '2026.12.2', url: 'https://x' }, { message: 'Version 2026.12.2 is available', buttons: ['Download', 'Later'] }],
    [{ kind: 'current' }, { message: 'Up to date (version 2026.12.1)', buttons: ['OK'] }],
    [{ kind: 'failed', reason: 'GitHub answered 403' }, { message: "Couldn't check for updates: GitHub answered 403", buttons: ['OK'] }],
  ])('%j', (r, want) => expect(updateDialog(r, '2026.12.1')).toEqual(want));
});

describe('scheduleUpdateChecks', () => {
  const u = (v: string): CheckResult => ({ kind: 'newer', version: v, url: `https://x/${v}` });
  const none: CheckResult = { kind: 'current' };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('first check after 1 minute, then daily; reports each check that finds a newer version (the persisted claim dedupes the notice); a current result reports nothing', async () => {
    const answers = [u('2026.12.2'), u('2026.12.2'), none, u('2026.12.3')];
    const check = vi.fn(async () => answers.shift() ?? none);
    const got: string[] = [];
    const stop = scheduleUpdateChecks(check, (x) => got.push(x.version));
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1);
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual(['2026.12.2']);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS - 1);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    expect(got).toEqual(['2026.12.2', '2026.12.2']);
    await vi.advanceTimersByTimeAsync(2 * CHECK_EVERY_MS);
    expect(got).toEqual(['2026.12.2', '2026.12.2', '2026.12.3']);
    stop();
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
    expect(check).toHaveBeenCalledTimes(4);
  });
  it('a malformed tag or a failing fetch never reaches onUpdate, and the next day still checks', async () => {
    const bodies: unknown[] = [{ tag_name: 'v2026.13.1' }, 'down', { tag_name: 'v2026.12.9' }];
    const fetchJson = vi.fn(async () => {
      const b = bodies.shift();
      if (b === 'down') throw new Error('offline');
      return b;
    });
    const got: string[] = [];
    scheduleUpdateChecks(() => checkLatest(fetchJson, '2026.12.1'), (x) => got.push(x.version));
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + CHECK_EVERY_MS);
    expect(got).toEqual([]);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
    expect(got).toEqual(['2026.12.9']);
  });
  it('a rejecting check or a throwing onUpdate is swallowed and the schedule goes on', async () => {
    const check = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(u('2026.12.2'));
    const onUpdate = vi.fn(() => {
      throw new Error('boom');
    });
    scheduleUpdateChecks(check, onUpdate);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + CHECK_EVERY_MS);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });
  it('stop before the first check means no check at all', async () => {
    const check = vi.fn(async () => none);
    scheduleUpdateChecks(check, () => undefined)();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + CHECK_EVERY_MS);
    expect(check).not.toHaveBeenCalled();
  });
  it('restart() at T: the next check is at T+24h, not the old slot; a pending first check is cancelled', async () => {
    const check = vi.fn(async () => none);
    const s = scheduleUpdateChecks(check, () => undefined);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS / 2);
    s.restart(); // before the first check
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS - 1);
    expect(check).not.toHaveBeenCalled(); // neither the 1-minute first check nor a daily slot counted from launch
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS / 2);
    s.restart(); // mid-day, after the schedule is running
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS / 2); // the old slot
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS / 2);
    expect(check).toHaveBeenCalledTimes(2);
  });
  it('stop still ends everything after restart()', async () => {
    const check = vi.fn(async () => none);
    const s = scheduleUpdateChecks(check, () => undefined);
    s.restart();
    s();
    await vi.advanceTimersByTimeAsync(2 * CHECK_EVERY_MS);
    expect(check).not.toHaveBeenCalled();
  });
});

describe('readJsonCapped', () => {
  it('parses a body within the cap, even one split over chunks', async () => {
    expect(await readJsonCapped(new Response('{"tag_name":"v2026.12.2"}'))).toEqual({ tag_name: 'v2026.12.2' });
  });
  it('refuses a body over the cap, and a body that is not JSON', async () => {
    await expect(readJsonCapped(new Response(JSON.stringify({ x: 'a'.repeat(100) })), 50)).rejects.toThrow('over 50 bytes');
    await expect(readJsonCapped(new Response('<html>'))).rejects.toThrow();
  });
  it('the cap counts bytes of a streamed body that never says its length', async () => {
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(40)); c.enqueue(new Uint8Array(40)); c.close(); } });
    await expect(readJsonCapped(new Response(body), 50)).rejects.toThrow('over 50 bytes');
  });
});

describe('readJsonCapped default cap and cleanup', () => {
  const MAX = 256 * 1024;
  const text = (bytes: number) => `"${'a'.repeat(bytes - 2)}"`; // a JSON string of exactly `bytes` bytes
  it('the default cap is 256 KB: exactly that is read, one byte more is refused', async () => {
    expect(await readJsonCapped(new Response(text(MAX)))).toHaveLength(MAX - 2);
    await expect(readJsonCapped(new Response(text(MAX + 1)))).rejects.toThrow(`over ${MAX} bytes`);
  });
  it('a response with no body is refused with its own message', async () => {
    await expect(readJsonCapped(new Response(null))).rejects.toThrow('no body');
  });
  it('a refused body is cancelled, so the download stops', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(40)), cancel });
    await expect(readJsonCapped(new Response(body), 50)).rejects.toThrow('over 50 bytes');
    expect(cancel).toHaveBeenCalled();
  });
});

describe('claimUpdateNotice', () => {
  it('notifies once per version, again for a newer one, across launches (the file outlives the process)', () => {
    const f = join(hostileDir(), 'last notified -1 \n$.txt');
    expect(claimUpdateNotice(f, '2026.12.1')).toBe(true);
    expect(claimUpdateNotice(f, '2026.12.1')).toBe(false); // the next launch
    expect(claimUpdateNotice(f, '2026.12.1')).toBe(false);
    expect(claimUpdateNotice(f, '2026.12.2')).toBe(true);
    expect(readFileSync(f, 'utf8').trim()).toBe('2026.12.2');
    expect(claimUpdateNotice(f, '2026.12.2')).toBe(false);
  });
  it('does not notify when the file cannot be written', () => {
    const dir = join(hostileDir(), 'ro');
    mkdirSync(dir);
    chmodSync(dir, 0o500);
    expect(claimUpdateNotice(join(dir, 'x'), '2026.12.1')).toBe(false);
    expect(claimUpdateNotice(join(dir, 'missing', 'x'), '2026.12.1')).toBe(false);
    chmodSync(dir, 0o700);
  });
});
