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
  tmp = mkdtempSync(join(tmpdir(), 'jh-mig0029-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The migrations as the build before 0029 shipped them: the real folder cut at the 0029 journal entry (later ones dropped too). */
function before0029(): string {
  const dir = join(tmp, 'old');
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith('0029_'));
  expect(at).toBeGreaterThan(0);
  journal.entries.splice(at);

  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('migration 0029 adds a nullable undo_json and an old row reads null', async () => {
  const home = join(tmp, 'home');
  const old = before0029();
  const raw = oldHome(home, old);
  expect(raw.prepare("select count(*) from pragma_table_info('status_events') where name = 'undo_json'").pluck().get()).toBe(0);
  raw.prepare("insert into jobs (url, url_key, status, created_at, status_changed_at) values ('u', 'u', 'ingested', 1, 1)").run();
  raw.prepare("insert into status_events (job_id, to_status, at) values (1, 'ingested', 1)").run();
  raw.close();
  let h: DbHandle;
  h = await openDb(home);
  expect(h.sqlite.prepare("select name, \"notnull\" from pragma_table_info('status_events') where name = 'undo_json'").all()).toEqual([{ name: 'undo_json', notnull: 0 }]);
  expect(h.sqlite.prepare('select undo_json from status_events').all()).toEqual([{ undo_json: null }]);
  h.close();
  h = await openDb(home, { migrationsFolder: old }); // the previous server build still opens it and reads the old row
  expect(h.sqlite.prepare('select count(*) from status_events').pluck().get()).toBe(1);
  h.close();
  await expect(openDb(home, { migrationsFolder: old, refuseNewer: true })).rejects.toBeInstanceOf(DbNewerThanApp); // the previous desktop shell refuses it
});
