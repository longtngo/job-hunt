import { afterEach, describe, expect, it, vi } from 'vitest';
import { JOB_LINK_RULES } from '@jh/shared';
import { acceptRules, refreshFrom, storeRulesIfCurrent } from './rules';
import type { FetchLike } from './send';
import { nodeProof } from '../test/proof';

const good = { id: 'greenhouse', pattern: { protocol: 'https', hostname: 'boards.greenhouse.io', pathname: '/:board/jobs/:id' } };

describe('acceptRules', () => {
  it('keeps the entries that pass the safety gate, in order', () => {
    expect(acceptRules([good, { id: 'x', pattern: { protocol: 'https', hostname: 'a.b', pathname: '/jobs/:id' } }])).toEqual([
      good,
      { id: 'x', pattern: { protocol: 'https', hostname: 'a.b', pathname: '/jobs/:id' } },
    ]);
  });

  it('drops an unsafe rule among good ones', () => {
    // The shape the design measured as exponential: two tokens with nothing between them.
    const unsafe = { id: 'unsafe', pattern: { protocol: 'https', hostname: 'a.b', pathname: '/*-*-*-*/job/*' } };
    const kept = acceptRules([good, unsafe]);
    expect(kept.map((r) => r.id)).toEqual(['greenhouse']);
  });

  it('drops entries that are not rules', () => {
    expect(
      acceptRules([
        null,
        42,
        'greenhouse',
        { id: '', pattern: good.pattern },
        { id: 'no-pattern', pattern: null },
        { id: 'number-pattern', pattern: 7 },
        { pattern: good.pattern },
      ]),
    ).toEqual([]);
  });

  it('is empty for anything that is not a list', () => {
    expect(acceptRules(null)).toEqual([]);
    expect(acceptRules({ id: 'x' })).toEqual([]);
    expect(acceptRules(undefined)).toEqual([]);
  });

  it('keeps the whole repo list, so a real response is never emptied by the gate', () => {
    const raw = JOB_LINK_RULES.map(({ id, pattern }) => ({ id, pattern }));
    expect(acceptRules(raw).map((r) => r.id)).toEqual(JOB_LINK_RULES.map((r) => r.id));
  });
});

// A fake chrome.storage.local whose `between` runs once, right after the first address read: the moment a save of
// another address can land in a real worker or options page (rvE2's probe).
function fakeStorage(start: Record<string, unknown>, between: (data: Record<string, unknown>) => void) {
  const data: Record<string, unknown> = { ...start };
  let reads = 0;
  const local = {
    get: async (k: string | string[]) => {
      const ks = Array.isArray(k) ? k : [k];
      const out = Object.fromEntries(ks.map((x) => [x, data[x]]));
      if (++reads === 1) between(data);
      return out;
    },
    set: async (v: Record<string, unknown>) => void Object.assign(data, v),
    remove: async (ks: string[]) => ks.forEach((k) => delete data[k]),
  };
  vi.stubGlobal('chrome', { storage: { local } });
  return data;
}

describe('storeRulesIfCurrent', () => {
  afterEach(() => vi.unstubAllGlobals());
  const rule = { id: 'a', pattern: {} };

  it('stores while the address is unchanged', async () => {
    const data = fakeStorage({ address: 'https://a.test' }, () => undefined);
    expect(await storeRulesIfCurrent({ origin: 'https://a.test', key: null }, [rule])).toBe(true);
    expect(data.rules).toEqual([rule]);
  });

  it("a save of another address that lands between the check and the write never leaves the old app's rules", async () => {
    const data = fakeStorage({ address: 'https://a.test', rulesTriedAt: 1 }, (d) => {
      d.address = 'https://b.test'; // options' adoptAddress: the new address, the old rules dropped
      delete d.rules;
    });
    expect(await storeRulesIfCurrent({ origin: 'https://a.test', key: null }, [rule])).toBe(false);
    expect(data).toEqual({ address: 'https://b.test' }); // no retry stamp either: the next state request refetches
  });
});

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const DESK = 'http://127.0.0.1:5631';
const proof = (port: number, nonce: string) => nodeProof(KEY, port, nonce);
const LIST = [{ id: 'greenhouse', pattern: { protocol: 'https', hostname: 'boards.greenhouse.io', pathname: '/:board/jobs/:id' } }];
function store(start: Record<string, unknown>) {
  const data: Record<string, unknown> = { ...start };
  const local = {
    get: async (k: string | string[]) => Object.fromEntries((Array.isArray(k) ? k : [k]).map((x) => [x, data[x]])),
    set: async (v: Record<string, unknown>) => void Object.assign(data, v),
    remove: async (ks: string | string[]) => (Array.isArray(ks) ? ks : [ks]).forEach((x) => delete data[x]),
  };
  vi.stubGlobal('chrome', { storage: { local } });
  return data;
}
/** The app on `appPort` (other ports refuse); the rules reply waits on `gate` and announces that it arrived. */
function gated(appPort: number, list: unknown = LIST) {
  let release!: () => void; let arrived!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const atServer = new Promise<void>((r) => (arrived = r));
  const urls: string[] = [];
  const f: FetchLike = async (url, init) => {
    urls.push(url);
    const u = new URL(url);
    const h = Object.fromEntries(new Headers(init?.headers));
    if (u.protocol === 'http:' && Number(u.port) !== appPort) throw new TypeError('Failed to fetch');
    if (h['x-job-hunt-pairing-challenge']) return new Response(JSON.stringify({ proof: proof(appPort, h['x-job-hunt-pairing-challenge']) }));
    arrived(); await gate;
    return new Response(JSON.stringify(list));
  };
  return { f, release, atServer, urls };
}

describe('refreshFrom: rules count only for the mode and key current when they land (I22)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const paired = () => ({ address: DESK, pairing: { port: 5631, key: KEY } });
  /** Runs a refresh and changes storage while the rules reply is held. */
  async function held(data: Record<string, unknown>, change: () => void, n = gated(5631)) {
    const run = refreshFrom(n.f);
    await n.atServer;
    change();
    n.release();
    return [await run, data.rules];
  }
  it('a desktop fetch landing after a switch to a web address is dropped; address and pairing stand (I18)', async () => {
    const data = store(paired());
    // the switch happens while the reply is held
    expect(await held(data, () => (data.address = 'https://web.test'))).toEqual([null, undefined]);
    expect([data.address, data.pairing]).toEqual(['https://web.test', { port: 5631, key: KEY }]);
  });
  it('a desktop fetch landing after a new code (same port) is dropped', async () => {
    const data = store(paired());
    expect(await held(data, () => (data.pairing = { port: 5631, key: 'B'.repeat(43) }))).toEqual([null, undefined]);
  });
  it('a desktop fetch landing after the pairing was removed (same address) is dropped', async () => {
    const data = store(paired());
    expect(await held(data, () => delete data.pairing)).toEqual([null, undefined]);
  });
  it('a web fetch landing after that address was paired is dropped', async () => {
    const data = store({ address: DESK });
    expect(await held(data, () => (data.pairing = { port: 5631, key: KEY }))).toEqual([null, undefined]);
  });
  it('a stale fetch leaves the rules already cached', async () => {
    const data = store({ ...paired(), rules: ['cached'] });
    expect(await held(data, () => (data.pairing = { port: 5631, key: 'B'.repeat(43) }))).toEqual([null, ['cached']]);
  });
  it('a web fetch while a pairing is kept is stored, and found is not written', async () => {
    const data = store({ address: 'https://web.test', pairing: { port: 5631, key: KEY } });
    expect(await held(data, () => undefined)).toEqual([LIST, LIST]);
    expect(Object.keys(data)).not.toContain('found');
  });
  it('a desktop fetch that needed discovery is stored, and only found is written besides it', async () => {
    const data = store(paired());
    expect(await held(data, () => undefined, gated(27481))).toEqual([LIST, LIST]);
    expect(data).toMatchObject({ address: DESK, pairing: { port: 5631, key: KEY }, found: { key: KEY, port: 27481 }, rules: LIST });
    expect(Object.keys(data).sort()).toEqual(['address', 'found', 'pairing', 'rules', 'rulesAt']);
  });
  it('a slow refresh with an old code does not overwrite the hint stored for the new one', async () => {
    const newer = { key: 'B'.repeat(43), port: 21863 };
    const data = store(paired());
    await held(data, () => Object.assign(data, { pairing: { port: 5631, key: newer.key }, found: newer }), gated(27481));
    expect(data.found).toEqual(newer);
  });
  it('a refresh landing after the pairing was removed stores no hint', async () => {
    const data = store(paired());
    await held(data, () => delete data.pairing, gated(27481));
    expect(Object.keys(data)).not.toContain('found');
  });
  it('starts at the stored found port', async () => {
    const data = store({ ...paired(), found: { key: KEY, port: 27481 } });
    const n = gated(27481);
    await held(data, () => undefined, n);
    expect(n.urls.map((u) => new URL(u).port)).toEqual(['27481', '27481']);
  });
  it('a list with nothing acceptable keeps the cached rules, and still records where the app was found', async () => {
    const data = store({ ...paired(), rules: LIST });
    expect(await held(data, () => undefined, gated(27481, []))).toEqual([null, LIST]);
    expect(data.found).toEqual({ key: KEY, port: 27481 });
  });
  it('no usable address: nothing is fetched', async () => {
    for (const address of [undefined, '', 42]) {
      store({ address });
      const n = gated(5631);
      n.release();
      expect([await refreshFrom(n.f), n.urls], String(address)).toEqual([null, []]);
    }
  });
});
