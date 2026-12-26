import { describe, expect, it } from 'vitest';
import { readConfig } from '../config';
import { adapterDeps, SearchModule } from './search.module';
import type { AdapterRunCtx, LaneReader } from './adapters/types';
import { ADAPTER_ORDER } from './adapters/registry';
import { ADAPTERS } from './search.service';

// config.ts I17: fakeReader against the default home is refused - pass an explicit home, as config.spec does.
const OFFLINE = { JOB_HUNT_READER: 'fake', JOB_HUNT_HOME: '/x' };

// Fix round 1 (reviewer finding): ADAPTER_DEPS hardcoded globalThis.fetch, so a fakeReader offline run hit
// remoteok.com and weworkremotely.com for real once task 7 made ADAPTERS non-empty. The factory gates the
// fetch exactly like the adjacent SEARCH_FETCH one; the feed adapters classify a null fetch as an offline
// error (feed.ts) and the runner records it as an error entry.
describe('ADAPTER_DEPS factory (offline gate)', () => {
  it('fakeReader offline mode nulls the fetch, so adapters record an offline error and never reach the network', () => {
    expect(readConfig(OFFLINE).fakeReader).toBe(true); // the premise: this env input does mean offline mode
    const deps = adapterDeps(OFFLINE);
    expect(deps.fetch).toBeNull();
    expect(deps.lane).toBeNull();
    expect(typeof deps.now).toBe('function');
  });

  it('normal mode keeps the global fetch: the gate nulls offline only, never production', () => {
    const deps = adapterDeps({});
    expect(deps.fetch).toBe(globalThis.fetch);
    expect(deps.lane).toBeNull(); // the bare call: no browser injected
  });

  it('normal mode passes the injected lane through: the greenhouse adapter gets the real browser lane', () => {
    const lane = { read: () => Promise.resolve({ text: '' }) };
    const deps = adapterDeps({}, lane);
    expect(deps.lane).toBe(lane);
  });

  it('offline mode nulls the lane even when one was injected (ruling 6: a lane adapter must never drive a real browser)', () => {
    const lane = { read: () => Promise.resolve({ text: '' }) };
    const deps = adapterDeps(OFFLINE, lane);
    expect(deps.fetch).toBeNull();
    expect(deps.lane).toBeNull();
  });
});

describe('ADAPTERS registration', () => {
  it('registers exactly one adapter for every domain the runner orders', () => {
    const providers = Reflect.getMetadata('providers', SearchModule) as { provide: unknown; useFactory?: (d: unknown) => { domain: string }[] }[];
    const adapters = providers.find((p) => p.provide === ADAPTERS)!.useFactory!({ fetch: null, lane: null, now: () => 0 });
    expect(adapters.map((a) => a.domain).sort()).toEqual([...ADAPTER_ORDER].sort());
  });

  it('LinkedIn is registered, first, and receives the lane (a sentinel lane is the one actually read)', async () => {
    const providers = Reflect.getMetadata('providers', SearchModule) as { provide: unknown; useFactory?: (d: unknown) => { domain: string; run: (c: AdapterRunCtx) => Promise<unknown> }[] }[];
    const urls: string[] = [];
    const lane: LaneReader = { read: async (url) => { urls.push(url); return { text: '', cards: [] }; } };
    const adapters = providers.find((p) => p.provide === ADAPTERS)!.useFactory!({ fetch: null, lane, now: () => 0 });
    expect(adapters[0].domain).toBe('linkedin.com');
    const now = new Date();
    await adapters[0].run({ ownQuery: 'sentinel', titles: '', windowStart: new Date(now.getTime() - 3_600_000), now, nowMs: () => now.getTime() } as AdapterRunCtx);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('keywords=sentinel');
  });
});
