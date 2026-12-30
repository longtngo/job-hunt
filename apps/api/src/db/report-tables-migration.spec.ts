import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, it } from 'vitest';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-migreports-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

it('the report tables\' migration keeps the list, the edits and the settings, with nothing held or to undo', () => {
  const old = join(tmp, 'old');
  cpSync(REAL, old, { recursive: true });
  const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  // By what it does, not its number: a rebase numbers it again.
  const at = journal.entries.findIndex((e) => readFileSync(join(REAL, `${e.tag}.sql`), 'utf8').includes('`report_files`'));
  expect(at).toBeGreaterThan(0);
  journal.entries.splice(at);
  writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal));

  const raw = new Database(join(tmp, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: old });
  raw.exec("insert into skill_list(id, resume_key, list_json, edits_json, window_years, share, mode, state, auto_resume) values (1, 'k', '[1]', '{\"a\":1}', 7, 60, 'on', 'done', 0)");
  const before = raw.prepare('select * from skill_list').get() as object;
  migrate(drizzle(raw), { migrationsFolder: REAL });
  expect(raw.prepare('select * from skill_list').get()).toEqual({ ...before, prev_json: null, held_key: null, held_why: null });
  raw.close();
});
