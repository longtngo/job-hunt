import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { openDb } from './db';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-mig0041-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The migrations as main ships them (they end at 0040_skill_match), which is what the live database has had. */
function before0041(): string {
  const dir = join(tmp, 'old');
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith('0041_'));
  expect(journal.entries[at - 1].tag).toBe('0040_skill_match');
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

// drizzle skips, without an error, a migration whose `when` is not later than the last one applied: this is what catches that.
it('migration 0041 adds a nullable ending to a home at main\'s 0040 and keeps its rows', async () => {
  const home = join(tmp, 'home');
  const old = before0041();
  mkdirSync(home);
  const raw = new Database(join(home, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: old });
  raw.prepare("insert into jobs (url, url_key, status, outcome, created_at, status_changed_at) values ('u', 'u', 'done', 'Abandoned', 1, 1)").run();
  raw.prepare("insert into status_events (job_id, from_status, to_status, outcome, note, at, undo_json) values (1, 'ingested', 'done', 'Abandoned', 'why', 2, '{}')").run();
  raw.prepare("insert into rating_events (job_id, kind, by, status_event_id, at) values (1, 'pass', 'user', 1, 2)").run();
  const rows = (db: Database.Database) => [db.prepare('select id, job_id, note, at, undo_json from status_events').all(), db.prepare('select * from rating_events').all()];
  const before = rows(raw);
  raw.close();
  let h = await openDb(home);
  expect(h.sqlite.prepare("select \"notnull\" from pragma_table_info('status_events') where name = 'ending'").all()).toEqual([{ notnull: 0 }]);
  expect(h.sqlite.prepare('select ending from status_events').all()).toEqual([{ ending: null }]);
  expect(rows(h.sqlite)).toEqual(before);
  h.close();
  h = await openDb(home, { migrationsFolder: old }); // the release before still opens it
  expect(h.sqlite.prepare('select count(*) from status_events').pluck().get()).toBe(1);
  h.close();
});
