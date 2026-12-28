import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PAIRING_KEY_RE } from '@jh/shared';
import {
  checkPairing,
  isPairedRoute,
  PAIRED_ROUTES,
  PairingStore,
  proofFor,
} from './pairing';

// Real crypto, spied: one test pins the temp file's name, one the constant-time compare.
vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>();
  return {
    ...actual,
    randomBytes: vi.fn(actual.randomBytes),
    timingSafeEqual: vi.fn(actual.timingSafeEqual),
  };
});

const root = process.getuid?.() === 0;
let home: string;
const log = () => ({ warn: vi.fn(), log: vi.fn() });
const file = () => join(home, 'extension-pairing.json');
const onDisk = () =>
  JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>;
const VALID = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-pair-'));
});
afterEach(() => {
  chmodSync(home, 0o700);
  rmSync(home, { recursive: true, force: true });
});

describe('PairingStore boot rules', () => {
  it('missing file: a new 43-char key, written 0600 with lastUsedAt null, no temp file left', () => {
    const l = log();
    const s = new PairingStore(home, l);
    expect(PAIRING_KEY_RE.test(s.key as string)).toBe(true);
    expect(onDisk()).toEqual({ key: s.key, lastUsedAt: null });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readdirSync(home)).toEqual(['extension-pairing.json']);
    expect(l.warn).not.toHaveBeenCalled();
  });
  it('a valid file keeps its key across boots', () => {
    const a = new PairingStore(home, log());
    expect(new PairingStore(home, log()).key).toBe(a.key);
  });
  it.each([
    'not json',
    'null',
    '{"key":"short"}',
    '[]',
    '{"key":["' + VALID + '"]}',
    '{"key":"' + VALID + ' "}',
  ])('malformed %j: a new valid key, written, one warn', (text) => {
    writeFileSync(file(), text);
    const l = log();
    const s = new PairingStore(home, l);
    expect(PAIRING_KEY_RE.test(s.key as string)).toBe(true);
    expect(s.key).not.toBe(VALID);
    expect(onDisk().key).toBe(s.key);
    expect(l.warn).toHaveBeenCalledTimes(1);
  });
  it.each(['yesterday', 5])(
    'a valid key with lastUsedAt %j keeps the key, resets lastUsedAt, keeps unknown fields on the next write',
    (lastUsedAt) => {
      writeFileSync(
        file(),
        JSON.stringify({ key: VALID, lastUsedAt, extra: 1 }),
      );
      const s = new PairingStore(home, log());
      expect([s.key, s.lastUsedAt]).toEqual([VALID, null]);
      s.touch();
      expect(onDisk()).toMatchObject({ key: VALID, extra: 1 });
    },
  );
  it.skipIf(root)(
    'missing and the folder is not writable: an in-memory key, a warn, no throw',
    () => {
      chmodSync(home, 0o500);
      const l = log();
      const s = new PairingStore(home, l);
      expect(PAIRING_KEY_RE.test(s.key as string)).toBe(true);
      expect(l.warn).toHaveBeenCalled();
      expect(() => s.reload()).not.toThrow();
    },
  );
  it.skipIf(root)(
    'a file that turns unreadable drops the old key on reload',
    () => {
      const s = new PairingStore(home, log());
      chmodSync(file(), 0o000);
      expect(() => s.reload()).toThrow();
      expect(s.key).toBeNull();
    },
  );
  it.skipIf(root)(
    'unreadable (EACCES): unavailable, the file is never replaced; reload throws until it is readable',
    () => {
      writeFileSync(file(), JSON.stringify({ key: VALID, lastUsedAt: null }));
      chmodSync(file(), 0o000);
      const l = log();
      const s = new PairingStore(home, l);
      expect(s.key).toBeNull();
      expect(l.warn).toHaveBeenCalledTimes(1);
      expect(s.matches(VALID)).toBe(false);
      expect(() => s.touch()).not.toThrow();
      expect(() => s.reload()).toThrow();
      chmodSync(file(), 0o600);
      expect(readFileSync(file(), 'utf8')).toBe(
        JSON.stringify({ key: VALID, lastUsedAt: null }),
      );
      s.reload();
      expect(s.key).toBe(VALID);
    },
  );
});

describe('PairingStore rotate, touch, matches', () => {
  it('rotate: a different key, lastUsedAt null, the file follows, still 0600, one info log without the key', () => {
    const l = log();
    const s = new PairingStore(home, l);
    const old = s.key as string;
    s.touch();
    s.rotate();
    expect(s.key).not.toBe(old);
    expect(s.lastUsedAt).toBeNull();
    expect(onDisk()).toEqual({ key: s.key, lastUsedAt: null });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(l.log).toHaveBeenCalledWith('pairing: new code');
    expect(JSON.stringify(l.log.mock.calls)).not.toContain(s.key as string);
  });
  it('rotate keeps unknown fields', () => {
    writeFileSync(file(), JSON.stringify({ key: VALID, extra: 1 }));
    new PairingStore(home, log()).rotate();
    expect(onDisk()).toMatchObject({ extra: 1 });
  });
  it.skipIf(root)(
    'rotate over an unreadable file in a writable folder replaces it',
    () => {
      writeFileSync(file(), '{}');
      chmodSync(file(), 0o000);
      const s = new PairingStore(home, log());
      s.rotate();
      expect(onDisk().key).toBe(s.key);
    },
  );
  it.skipIf(root)(
    'rotate whose write fails throws and keeps the old key in memory',
    () => {
      const s = new PairingStore(home, log());
      const old = s.key;
      chmodSync(home, 0o500);
      expect(() => s.rotate()).toThrow();
      expect(s.key).toBe(old);
    },
  );
  it('a failed rename throws and leaves no temp file', () => {
    mkdirSync(file()); // reading and replacing a folder both fail
    const s = new PairingStore(home, log());
    expect(() => s.rotate()).toThrow();
    expect(s.key).toBeNull();
    expect(readdirSync(home)).toEqual(['extension-pairing.json']);
  });
  it('never writes through something already at the temp path', () => {
    const s = new PairingStore(home, log());
    const victim = join(home, 'victim');
    writeFileSync(victim, 'keep');
    symlinkSync(
      victim,
      join(home, `.extension-pairing.${process.pid}.000000000000.tmp`),
    );
    vi.mocked(randomBytes)
      .mockImplementationOnce(() => Buffer.alloc(32))
      .mockImplementationOnce(() => Buffer.alloc(6));
    expect(() => s.rotate()).toThrow(/EEXIST/);
    expect(readFileSync(victim, 'utf8')).toBe('keep');
  });
  it.skipIf(root)(
    'touch whose write fails warns once, never throws, and writes once the folder is back',
    () => {
      const t = 1_000_000;
      const l = log();
      const s = new PairingStore(home, l, () => t);
      chmodSync(home, 0o500);
      expect(() => {
        s.touch();
        s.touch();
      }).not.toThrow();
      expect(l.warn).toHaveBeenCalledTimes(1);
      expect(s.lastUsedAt).toBeNull();
      chmodSync(home, 0o700);
      s.touch();
      expect(onDisk().lastUsedAt).toBe(new Date(t).toISOString());
    },
  );
  it('touch: writes when null, not again within 60 s, again after 60 s, and when the clock moved back', () => {
    let t = Date.parse('2026-12-27T10:00:00Z');
    const s = new PairingStore(home, log(), () => t);
    s.touch();
    expect(onDisk().lastUsedAt).toBe('2026-12-27T10:00:00.000Z');
    t += 60_000;
    s.touch();
    expect(onDisk().lastUsedAt).toBe('2026-12-27T10:00:00.000Z');
    t += 1_000;
    s.touch();
    expect(onDisk().lastUsedAt).toBe('2026-12-27T10:01:01.000Z');
    expect(s.lastUsedAt).toBe('2026-12-27T10:01:01.000Z');
    t -= 3_600_000;
    s.touch(); // clock moved back an hour
    expect(onDisk().lastUsedAt).toBe('2026-12-27T09:01:01.000Z');
  });
  it('rotate then touch writes at once (the throttle reads the stored value)', () => {
    let t = 1_000_000;
    const s = new PairingStore(home, log(), () => t);
    s.touch();
    s.rotate();
    t += 1_000;
    s.touch();
    expect(onDisk().lastUsedAt).toBe(new Date(t).toISOString());
  });
  it('matches: the key only; other lengths are false and never throw', () => {
    const s = new PairingStore(home, log());
    expect(s.matches(s.key as string)).toBe(true);
    for (const h of [
      '',
      'x',
      (s.key as string).slice(1),
      (s.key as string) + 'x',
      'y'.repeat(43),
      'é'.repeat(43),
    ])
      expect(s.matches(h)).toBe(false);
  });
  it('matches: every check is a constant-time compare of SHA-256 digests (I11)', () => {
    const s = new PairingStore(home, log());
    const key = s.key as string;
    const sha = (v: string) => createHash('sha256').update(v).digest();
    for (const h of [key, '', 'x', key.slice(1), key + 'x', 'y'.repeat(43)]) {
      vi.mocked(timingSafeEqual).mockClear();
      s.matches(h);
      expect(
        vi.mocked(timingSafeEqual).mock.calls,
        `key check of a ${h.length}-char header did not use timingSafeEqual`,
      ).toEqual([[sha(h), sha(key)]]);
    }
  });
});

const K = VALID;
const PORT = 27481;
const NONCE = '8PHy8_T19vf4-fr7_P3-_w';
const PROOF = '1OBVgODLm7pfTe4rxa32TtZXi9XgRCTBL7DaESvHrf4';
const store = (key: string | null = K) => ({
  key,
  matches: (h: string) => key !== null && h === key,
});
const req = (
  method: string,
  url: string,
  headers: Record<string, string | string[]> = {},
) =>
  ({
    method,
    url,
    headers: { host: `127.0.0.1:${PORT}`, ...headers },
  }) as unknown as IncomingMessage;
const KEYH = { 'x-job-hunt-pairing': K };
const CH = { 'x-job-hunt-pairing-challenge': NONCE };

describe('paired routes', () => {
  it('is exactly the two-entry list (I10)', () => {
    expect(PAIRED_ROUTES).toEqual([
      { method: 'GET', path: '/api/job-link-rules' },
      { method: 'POST', path: '/api/jobs' },
    ]);
  });
  it.each([
    ['GET', '/api/job-link-rules', true],
    ['POST', '/api/jobs', true],
    ['HEAD', '/api/job-link-rules', false],
    ['GET', '/api/jobs', false],
    ['POST', '/api/job-link-rules', false],
    ['POST', '/API/jobs', false],
    ['POST', '/api/jobs/', false],
    ['POST', '/api/jobs?x', false],
    ['POST', '/api/jobs#x', false],
    ['POST', '//api/jobs', false],
    ['POST', '/api/x/../jobs', false],
    ['POST', '/api/%2e%2e/api/jobs', false],
    ['POST', '/api/job%73', false],
    ['POST', `http://127.0.0.1:${PORT}/api/jobs`, false],
  ])('%s %s → %s (raw match, I15)', (m, u, ok) =>
    expect(isPairedRoute(m, u)).toBe(ok),
  );
});

describe('proof', () => {
  it('matches the shared known-answer vector (I23)', () => {
    expect(proofFor(K, 27481, NONCE)).toBe(PROOF);
  });
  it('is bound to the port (I13)', () => {
    expect(proofFor(K, 27482, NONCE)).not.toBe(proofFor(K, 27481, NONCE));
  });
});

describe('checkPairing', () => {
  it('no pairing header: null (the shell-token refusal stands)', () =>
    expect(
      checkPairing(req('GET', '/api/job-link-rules'), PORT, store()),
    ).toBeNull());
  it('a header that is not a single string counts as absent and never reaches matches()', () => {
    const matches = vi.fn(() => true);
    for (const h of [
      { 'x-job-hunt-pairing': [K, K] },
      { 'x-job-hunt-pairing-challenge': [NONCE] },
    ] as Record<string, string[]>[])
      expect(
        checkPairing(req('POST', '/api/jobs', h), PORT, { key: K, matches }),
      ).toBeNull();
    expect(matches).not.toHaveBeenCalled();
  });
  it.each<[string, IncomingMessage, string]>([
    [
      'both headers',
      req('GET', '/api/job-link-rules', { ...KEYH, ...CH }),
      'both',
    ],
    [
      'Host localhost',
      req('GET', '/api/job-link-rules', { ...KEYH, host: `localhost:${PORT}` }),
      'host',
    ],
    [
      'Host evil',
      req('GET', '/api/job-link-rules', { ...KEYH, host: `evil.test:${PORT}` }),
      'host',
    ],
    [
      'Host other port',
      req('GET', '/api/job-link-rules', { ...CH, host: '127.0.0.1:27482' }),
      'host',
    ],
    [
      'site cross-site',
      req('GET', '/api/job-link-rules', {
        ...KEYH,
        'sec-fetch-site': 'cross-site',
      }),
      'site',
    ],
    [
      'site same-origin',
      req('GET', '/api/job-link-rules', {
        ...CH,
        'sec-fetch-site': 'same-origin',
      }),
      'site',
    ],
    [
      'web origin',
      req('POST', '/api/jobs', { ...KEYH, origin: 'http://evil.test' }),
      'origin',
    ],
    [
      'null origin',
      req('POST', '/api/jobs', { ...KEYH, origin: 'null' }),
      'origin',
    ],
    [
      'extension scheme not at the start',
      req('POST', '/api/jobs', {
        ...KEYH,
        origin: 'http://x.test/chrome-extension://a',
      }),
      'origin',
    ],
    ['challenge elsewhere', req('POST', '/api/jobs', CH), 'route'],
    ['challenge with HEAD', req('HEAD', '/api/job-link-rules', CH), 'route'],
    [
      'challenge with a query',
      req('GET', '/api/job-link-rules?x', CH),
      'route',
    ],
    [
      'bad nonce',
      req('GET', '/api/job-link-rules', {
        'x-job-hunt-pairing-challenge': 'short',
      }),
      'challenge',
    ],
    [
      'empty nonce',
      req('GET', '/api/job-link-rules', { 'x-job-hunt-pairing-challenge': '' }),
      'challenge',
    ],
    ['key on another route', req('GET', '/api/profile', KEYH), 'route'],
    [
      'wrong key',
      req('POST', '/api/jobs', { 'x-job-hunt-pairing': 'y'.repeat(43) }),
      'key',
    ],
    [
      'empty key',
      req('POST', '/api/jobs', { 'x-job-hunt-pairing': '' }),
      'key',
    ],
  ])('%s → refuse', (_n, r, reason) =>
    expect(checkPairing(r, PORT, store())).toEqual({ refuse: reason }),
  );
  it('unavailable store refuses both kinds, after the route and nonce checks', () => {
    const off = (r: IncomingMessage) => checkPairing(r, PORT, store(null));
    expect(off(req('GET', '/api/job-link-rules', CH))).toEqual({
      refuse: 'unavailable',
    });
    expect(off(req('POST', '/api/jobs', KEYH))).toEqual({
      refuse: 'unavailable',
    });
    expect(off(req('GET', '/api/profile', KEYH))).toEqual({ refuse: 'route' });
  });
  it('a valid challenge gets the proof for this port; an extension Origin passes', () => {
    expect(
      checkPairing(
        req('GET', '/api/job-link-rules', {
          ...CH,
          origin: 'chrome-extension://abc',
        }),
        PORT,
        store(),
      ),
    ).toEqual({ proof: PROOF });
  });
  it('the right key on an exact route passes; Sec-Fetch-Site none passes', () => {
    expect(
      checkPairing(
        req('POST', '/api/jobs', { ...KEYH, 'sec-fetch-site': 'none' }),
        PORT,
        store(),
      ),
    ).toEqual({ pass: true });
  });
});
