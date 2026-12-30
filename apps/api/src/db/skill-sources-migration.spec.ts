import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { putList, readSettings } from '../skills/state';
import type { DbHandle } from './db';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'jh-mig0042-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** A database at the journal entry before `0042_`, and the handle the skills functions take. */
function before0042(name: string) {
  const dir = join(tmp, `old-${name}`);
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith('0042_'));
  expect(at).toBeGreaterThan(0);
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  const raw = new Database(join(tmp, `${name}.sqlite`));
  const db = drizzle(raw);
  migrate(db, { migrationsFolder: dir });
  return { raw, db, handle: { db } as unknown as DbHandle };
}

it.each([['shadow', 'on'], ['off', 'off']])('migration 0042 turns a %s row into %s and keeps its edits and list', (was, now) => {
  const { raw, db } = before0042(was);
  raw.prepare("insert into skill_list(id, resume_key, list_json, edits_json, window_years, share, mode, state) values (1, 'k', '[1]', '{\"a\":1}', 7, 60, ?, 'done')").run(was);
  raw.exec("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','initialized',0,0)");
  raw.exec("insert into skill_matches(job_id, state) values (1, 'done')");
  migrate(db, { migrationsFolder: REAL });
  expect(raw.prepare('select * from skill_list').get()).toEqual({
    id: 1, resume_key: 'k', list_json: '[1]', edits_json: '{"a":1}', window_years: 7, share: 60, mode: now, state: 'done', error: null,
    resume_hash: null, linkedin_hash: null, auto_resume: 1, auto_linkedin: 1, made_at: null, tried_key: null, prev_json: null, held_key: null, held_why: null,
  });
  expect(raw.prepare('select job_id, state, owed from skill_matches').get()).toEqual({ job_id: 1, state: 'done', owed: 0 });
  raw.close();
});

it('no row reads as on, and the row putList makes is on', () => {
  const { raw, db, handle } = before0042('none');
  migrate(db, { migrationsFolder: REAL });
  expect(raw.prepare('select * from skill_list').all()).toEqual([]);
  expect(readSettings(handle)).toMatchObject({ mode: 'on', autoResume: true, autoLinkedin: true });
  putList(handle, { share: 60 });
  expect(raw.prepare('select mode, share from skill_list').get()).toEqual({ mode: 'on', share: 60 });
  putList(handle, { mode: 'off' });
  putList(handle, { share: 70 });
  expect(readSettings(handle).mode).toBe('off'); // a later write does not put it back on
  raw.close();
});
