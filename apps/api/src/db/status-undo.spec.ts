import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DbNewerThanApp, openDb } from './db';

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
  let h = await openDb(home, { migrationsFolder: old });
  expect(h.sqlite.prepare("select count(*) from pragma_table_info('status_events') where name = 'undo_json'").pluck().get()).toBe(0);
  h.sqlite.prepare("insert into jobs (url, url_key, status, created_at, status_changed_at) values ('u', 'u', 'ingested', 1, 1)").run();
  h.sqlite.prepare("insert into status_events (job_id, to_status, at) values (1, 'ingested', 1)").run();
  h.close();
  h = await openDb(home);
  expect(h.sqlite.prepare("select name, \"notnull\" from pragma_table_info('status_events') where name = 'undo_json'").all()).toEqual([{ name: 'undo_json', notnull: 0 }]);
  expect(h.sqlite.prepare('select undo_json from status_events').all()).toEqual([{ undo_json: null }]);
  h.close();
  h = await openDb(home, { migrationsFolder: old }); // the previous server build still opens it and reads the old row
  expect(h.sqlite.prepare('select count(*) from status_events').pluck().get()).toBe(1);
  h.close();
  await expect(openDb(home, { migrationsFolder: old, refuseNewer: true })).rejects.toBeInstanceOf(DbNewerThanApp); // the previous desktop shell refuses it
});
