import { afterEach, describe, expect, it, vi } from 'vitest';
import { JOB_LINK_RULES } from '@jh/shared';
import { acceptRules, storeRulesIfCurrent } from './rules';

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
    get: async (k: string) => {
      const out = { [k]: data[k] };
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
    expect(await storeRulesIfCurrent('https://a.test', [rule])).toBe(true);
    expect(data.rules).toEqual([rule]);
  });

  it("a save of another address that lands between the check and the write never leaves the old app's rules", async () => {
    const data = fakeStorage({ address: 'https://a.test', rulesTriedAt: 1 }, (d) => {
      d.address = 'https://b.test'; // options' adoptAddress: the new address, the old rules dropped
      delete d.rules;
    });
    expect(await storeRulesIfCurrent('https://a.test', [rule])).toBe(false);
    expect(data).toEqual({ address: 'https://b.test' }); // no retry stamp either: the next state request refetches
  });
});
