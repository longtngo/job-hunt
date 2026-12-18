import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { DbNewerThanApp, openDb, type DbHandle } from './db';

/** A home built by an older migrations folder: openDb's profile seed names today's columns, so the old file is built directly (as db.spec does). */
function oldHome(home: string, old: string): Database.Database {
  mkdirSync(home, { recursive: true });
  const raw = new Database(join(home, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: old });
  return raw;
}

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-mig0030-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The migrations as the build that ended at 0029 shipped them: the real folder cut at the 0030 journal entry. */
function before0030(): string {
  const dir = join(tmp, 'old');
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith('0030_'));
  expect(at).toBeGreaterThan(0);
  expect(journal.entries[at - 1].tag).toMatch(/^0029_/);
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('migration 0030 adds a nullable snooze_until to a 0029 home and keeps its rows', async () => {
  const home = join(tmp, 'home');
  const old = before0030();
  const raw = oldHome(home, old);
  expect(raw.prepare("select count(*) from pragma_table_info('jobs') where name = 'snooze_until'").pluck().get()).toBe(0);
  raw.prepare("insert into jobs (url, url_key, status, created_at, status_changed_at) values ('u', 'u', 'ingested', 1, 1)").run();
  raw.close();
  let h: DbHandle;
  h = await openDb(home);
  expect(h.sqlite.prepare("select name, \"notnull\" from pragma_table_info('jobs') where name = 'snooze_until'").all()).toEqual([{ name: 'snooze_until', notnull: 0 }]);
  expect(h.sqlite.prepare('select url, snooze_until from jobs').all()).toEqual([{ url: 'u', snooze_until: null }]);
  h.close();
  h = await openDb(home, { migrationsFolder: old }); // the previous server build still opens it
  expect(h.sqlite.prepare('select count(*) from jobs').pluck().get()).toBe(1);
  h.close();
  await expect(openDb(home, { migrationsFolder: old, refuseNewer: true })).rejects.toBeInstanceOf(DbNewerThanApp);
});
