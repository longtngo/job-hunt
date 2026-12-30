import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'jh-mig0040-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The real migrations cut before the journal entry that starts with `0040_`. */
function before0040(): string {
  const dir = join(tmp, 'old');
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith('0040_'));
  expect(at).toBeGreaterThan(0);
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('migration 0040 adds the two skill tables, empty, to a database with jobs, and keeps them', () => {
  const raw = new Database(join(tmp, 'jobs.sqlite'));
  raw.pragma('foreign_keys = ON');
  migrate(drizzle(raw), { migrationsFolder: before0040() });
  const job = raw.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values (?,?,'initialized',0,0)");
  job.run('u1', 'k1');
  job.run('u2', 'k2');
  const before = raw.prepare('select * from jobs order by id').all() as object[];
  migrate(drizzle(raw), { migrationsFolder: REAL });
  expect(raw.prepare('select * from jobs order by id').all()).toMatchObject(before);
  // No row is made by the migration: a missing skill_list row is read as the defaults.
  expect(raw.prepare('select * from skill_list').all()).toEqual([]);
  expect(raw.prepare('select * from skill_matches').all()).toEqual([]);
  raw.prepare('insert into skill_list(id) values (1)').run();
  expect(raw.prepare('select * from skill_list').get()).toEqual({ id: 1, resume_key: null, list_json: null, edits_json: '{}', window_years: 5, share: 80, mode: 'off', state: 'none', error: null, resume_hash: null, linkedin_hash: null, auto_resume: 1, auto_linkedin: 1, made_at: null, tried_key: null, prev_json: null, held_key: null, held_why: null });
  raw.prepare('insert into skill_matches(job_id) values (1)').run();
  expect(raw.prepare('select * from skill_matches').get()).toEqual({ job_id: 1, page_read_id: null, page_text: null, read_run_id: null, resume_key: null, source: null, reply_json: null, model: null, cost_usd: null, matched_at: null, ms: null, state: 'none', attempts: 0, error: null, queued_at: null, owed: 0 });
  expect(() => raw.prepare('insert into skill_matches(job_id) values (9)').run()).toThrow(/FOREIGN KEY/);
  expect(() => raw.prepare('insert into skill_matches(job_id) values (1)').run()).toThrow(/UNIQUE/);
  expect(raw.prepare("select name from pragma_index_info('skill_matches_state_queued') order by seqno").pluck().all()).toEqual(['state', 'queued_at']);
  raw.close();
});
