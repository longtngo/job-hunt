import { and, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { AdapterOutcome } from '@jh/shared';
import * as schema from '../../db/schema';
import type { AdapterStateStore } from './types';

type Db = BetterSQLite3Database<typeof schema>;

const { searchAdapterState } = schema;

/** Adapter health per (search, domain) over `search_adapter_state`. Soft-deleted searches need no hiding here: view() only ever sees live searches (list() and search() both filter deletedAt). */
export class SqliteAdapterStateStore implements AdapterStateStore {
  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  get(searchId: number, domain: string): { consecutiveFailures: number; lastError: string | null; probeOk: boolean | null; probedAt: Date | null } | undefined {
    const row = this.db.select().from(searchAdapterState)
      .where(and(eq(searchAdapterState.searchId, searchId), eq(searchAdapterState.domain, domain)))
      .get();
    return row && { consecutiveFailures: row.consecutiveFailures, lastError: row.lastError, probeOk: row.probeOk === null ? null : row.probeOk === 1, probedAt: row.probedAt };
  }

  setProbe(searchId: number, domain: string, ok: boolean, at: Date): void {
    const verdict = ok ? 1 : 0;
    this.db.insert(searchAdapterState)
      .values({ searchId, domain, probeOk: verdict, probedAt: at, updatedAt: at })
      .onConflictDoUpdate({ target: [searchAdapterState.searchId, searchAdapterState.domain], set: { probeOk: verdict, probedAt: at, updatedAt: at } })
      .run();
  }

  record(searchId: number, domain: string, outcome: AdapterOutcome, error: string | null): void {
    // The increment rule, stated once (design: failure handling): `error`/`stale` increment, `ok` resets to 0,
    // every other outcome is neutral and leaves the count and lastError alone.
    const failing = outcome === 'error' || outcome === 'stale';
    const current = this.get(searchId, domain);
    const consecutiveFailures = outcome === 'ok' ? 0 : failing ? (current?.consecutiveFailures ?? 0) + 1 : current?.consecutiveFailures ?? 0;
    const lastError = outcome === 'ok' ? null : failing ? error : current?.lastError ?? null;
    const at = this.now();
    this.db.insert(searchAdapterState)
      .values({ searchId, domain, consecutiveFailures, lastError, updatedAt: at })
      .onConflictDoUpdate({ target: [searchAdapterState.searchId, searchAdapterState.domain], set: { consecutiveFailures, lastError, updatedAt: at } })
      .run();
  }

  warnings(searchId: number): { domain: string; warning: boolean }[] {
    return this.db.select().from(searchAdapterState).where(eq(searchAdapterState.searchId, searchId)).all()
      .map((r) => ({ domain: r.domain, warning: r.consecutiveFailures >= 3 }));
  }
}
