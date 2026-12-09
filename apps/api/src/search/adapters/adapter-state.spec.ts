import { eq } from 'drizzle-orm';
import type { AdapterOutcome, AdapterResults } from '@jh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { searches, searchAdapterState, searchRuns } from '../../db/schema';
import { makeFixture, type Fixture } from '../../jobs/test-helpers';
import { SqliteAdapterStateStore } from './adapter-state';

/** The shape Task 5-10 persist on a run's `adapter_results` column (design I15: {windowStart, entries}). */
const RESULTS: AdapterResults = {
  windowStart: '2026-12-06T00:00:00.000Z',
  entries: [{ domain: 'boards.greenhouse.io', outcome: 'ok', observed: 3, raw: 5, found: 2, durationMs: 120, error: null }],
};

const NOW = new Date(1_700_000_000_000);

describe('adapter state storage', () => {
  let f: Fixture;
  let searchId: number;
  let runId: number;

  beforeEach(async () => {
    f = await makeFixture();
    const db = f.handle.db;
    searchId = db.insert(searches).values({ name: 'n', queries: 'q', sites: 's', createdAt: NOW, updatedAt: NOW }).returning({ id: searches.id }).get()!.id;
    runId = db.insert(searchRuns).values({ searchId, trigger: 'manual', state: 'done', startedAt: NOW }).returning({ id: searchRuns.id }).get()!.id;
  });
  afterEach(() => f.cleanup());

  it('round-trips a search_adapter_state row', () => {
    const db = f.handle.db;
    db.insert(searchAdapterState)
      .values({ searchId, domain: 'boards.greenhouse.io', consecutiveFailures: 2, lastError: 'timeout', probeOk: 0, probedAt: NOW, updatedAt: NOW })
      .run();
    const rows = db.select().from(searchAdapterState).where(eq(searchAdapterState.searchId, searchId)).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ domain: 'boards.greenhouse.io', consecutiveFailures: 2, lastError: 'timeout', probeOk: 0 });
    expect(rows[0]!.probedAt!.getTime()).toBe(NOW.getTime());
    expect(rows[0]!.updatedAt.getTime()).toBe(NOW.getTime());
  });

  it('defaults a bare row to consecutiveFailures 0 and refuses a second row for the same (search, domain)', () => {
    const db = f.handle.db;
    db.insert(searchAdapterState).values({ searchId, domain: 'jobs.lever.co', updatedAt: NOW }).run();
    const row = db.select().from(searchAdapterState).where(eq(searchAdapterState.domain, 'jobs.lever.co')).get()!;
    expect(row).toMatchObject({ consecutiveFailures: 0, lastError: null, probeOk: null, probedAt: null });
    // m4: name the error - a bare toThrow() also passes on any other failure of this insert
    expect(() => db.insert(searchAdapterState).values({ searchId, domain: 'jobs.lever.co', updatedAt: NOW }).run()).toThrow(/UNIQUE constraint failed/);
  });

  it('adapterResults starts null on a fresh run and survives a JSON round-trip', () => {
    const db = f.handle.db;
    const read = () => db.select({ adapterResults: searchRuns.adapterResults }).from(searchRuns).where(eq(searchRuns.id, runId)).get()!.adapterResults;
    expect(read()).toBeNull();
    db.update(searchRuns).set({ adapterResults: JSON.stringify(RESULTS) }).where(eq(searchRuns.id, runId)).run();
    expect(JSON.parse(read()!)).toEqual(RESULTS);
  });
});

describe('SqliteAdapterStateStore', () => {
  let f: Fixture;
  let store: SqliteAdapterStateStore;
  let searchId: number;
  let t: number;

  beforeEach(async () => {
    f = await makeFixture();
    t = 1_700_000_000_000;
    store = new SqliteAdapterStateStore(f.handle.db, () => new Date(t));
    searchId = f.handle.db.insert(searches).values({ name: 'n', queries: 'q', sites: 's', createdAt: new Date(t), updatedAt: new Date(t) }).returning({ id: searches.id }).get()!.id;
  });
  afterEach(() => f.cleanup());

  const seed = (domain: string, over: { consecutiveFailures?: number; lastError?: string | null; probeOk?: number | null } = {}) => {
    f.handle.db.insert(searchAdapterState)
      .values({ searchId, domain, consecutiveFailures: over.consecutiveFailures ?? 0, lastError: over.lastError ?? null, probeOk: over.probeOk ?? null, updatedAt: new Date(t) })
      .run();
  };
  const row = (domain: string) => f.handle.db.select().from(searchAdapterState).where(eq(searchAdapterState.domain, domain)).get()!;

  it('get returns undefined for an unseen (search, domain)', () => {
    expect(store.get(searchId, 'dice.com')).toBeUndefined();
  });

  it('get maps the probe verdict: 1 true, 0 false, null never probed', () => {
    seed('dice.com', { probeOk: 1 });
    seed('builtin.com', { probeOk: 0 });
    seed('remoteok.com');
    expect(store.get(searchId, 'dice.com')).toEqual({ consecutiveFailures: 0, lastError: null, probeOk: true, probedAt: null });
    expect(store.get(searchId, 'builtin.com')!.probeOk).toBe(false);
    expect(store.get(searchId, 'remoteok.com')!.probeOk).toBeNull();
  });

  it('setProbe inserts and updates the verdict without touching the failure count or lastError', () => {
    seed('dice.com', { consecutiveFailures: 4, lastError: 'boom' });
    store.setProbe(searchId, 'dice.com', true, new Date(t + 1000));
    expect(row('dice.com')).toMatchObject({ probeOk: 1, consecutiveFailures: 4, lastError: 'boom' });
    expect(row('dice.com').probedAt!.getTime()).toBe(t + 1000);
    store.setProbe(searchId, 'dice.com', false, new Date(t + 2000));
    expect(row('dice.com')).toMatchObject({ probeOk: 0, consecutiveFailures: 4, lastError: 'boom' });
    expect(row('dice.com').probedAt!.getTime()).toBe(t + 2000);
    // a fresh domain: insert with the verdict, defaults elsewhere
    store.setProbe(searchId, 'simplify.jobs', true, new Date(t));
    expect(row('simplify.jobs')).toMatchObject({ probeOk: 1, consecutiveFailures: 0, lastError: null });
  });

  it('record inserts a row for a domain never seen', () => {
    store.record(searchId, 'dice.com', 'error', 'boom');
    expect(row('dice.com')).toMatchObject({ consecutiveFailures: 1, lastError: 'boom', probeOk: null });
  });

  it('record: ok resets the count to 0 and clears lastError', () => {
    seed('dice.com', { consecutiveFailures: 4, lastError: 'boom' });
    store.record(searchId, 'dice.com', 'ok', null);
    expect(row('dice.com')).toMatchObject({ consecutiveFailures: 0, lastError: null });
  });

  it('record: error and stale increment the count and set lastError', () => {
    seed('dice.com', { consecutiveFailures: 4, lastError: 'old' });
    store.record(searchId, 'dice.com', 'error', 'boom');
    expect(row('dice.com')).toMatchObject({ consecutiveFailures: 5, lastError: 'boom' });
    store.record(searchId, 'dice.com', 'stale', 'stale feed: newest x, window y');
    expect(row('dice.com')).toMatchObject({ consecutiveFailures: 6, lastError: 'stale feed: newest x, window y' });
  });

  it('record: every other outcome leaves the count and lastError alone', () => {
    seed('dice.com', { consecutiveFailures: 4, lastError: 'old' });
    const neutral: AdapterOutcome[] = ['lane-busy', 'no-session', 'budget-exhausted', 'window-overflow'];
    for (const outcome of neutral) store.record(searchId, 'dice.com', outcome, 'ignored');
    expect(row('dice.com')).toMatchObject({ consecutiveFailures: 4, lastError: 'old' });
  });

  it('record preserves the probe verdict across upserts', () => {
    seed('dice.com', { probeOk: 1 });
    store.record(searchId, 'dice.com', 'error', 'boom');
    expect(row('dice.com')).toMatchObject({ probeOk: 1, consecutiveFailures: 1 });
  });

  it('warnings flags domains at 3 or more consecutive failures', () => {
    seed('dice.com', { consecutiveFailures: 3 });
    seed('builtin.com', { consecutiveFailures: 2 });
    seed('remoteok.com');
    const w = Object.fromEntries(store.warnings(searchId).map((r) => [r.domain, r.warning]));
    expect(w).toEqual({ 'dice.com': true, 'builtin.com': false, 'remoteok.com': false });
  });
});
