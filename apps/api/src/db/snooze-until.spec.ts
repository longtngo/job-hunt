import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DbNewerThanApp, openDb } from './db';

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
  let h = await openDb(home, { migrationsFolder: old });
  expect(h.sqlite.prepare("select count(*) from pragma_table_info('jobs') where name = 'snooze_until'").pluck().get()).toBe(0);
  h.sqlite.prepare("insert into jobs (url, url_key, status, created_at, status_changed_at) values ('u', 'u', 'ingested', 1, 1)").run();
  h.close();
  h = await openDb(home);
  expect(h.sqlite.prepare("select name, \"notnull\" from pragma_table_info('jobs') where name = 'snooze_until'").all()).toEqual([{ name: 'snooze_until', notnull: 0 }]);
  expect(h.sqlite.prepare('select url, snooze_until from jobs').all()).toEqual([{ url: 'u', snooze_until: null }]);
  h.close();
  h = await openDb(home, { migrationsFolder: old }); // the previous server build still opens it
  expect(h.sqlite.prepare('select count(*) from jobs').pluck().get()).toBe(1);
  h.close();
  await expect(openDb(home, { migrationsFolder: old, refuseNewer: true })).rejects.toBeInstanceOf(DbNewerThanApp);
});
