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
  tmp = mkdtempSync(join(tmpdir(), 'jh-migpost-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The migrations as the release before ships them: the real folder cut before post_check. */
function beforePostCheck(): string {
  const dir = join(tmp, 'old');
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string; when: number }[] };
  const at = journal.entries.findIndex((e) => e.tag.endsWith('_post_check'));
  expect(at).toBeGreaterThan(0);
  // 1798316140848 is 0042_skill_sources: drizzle silently skips a migration that is not later than the last applied one.
  expect(journal.entries[at].when).toBeGreaterThan(Math.max(1798316140848, journal.entries[at - 1].when));
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('the post_check migration keeps the rows, checks an existing profile daily and leaves jobs and events unread', async () => {
  const home = join(tmp, 'home');
  const old = beforePostCheck();
  mkdirSync(home);
  const raw = new Database(join(home, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: old });
  raw.prepare('insert into profile (id, version) values (1, 7)').run();
  raw.prepare("insert into jobs (url, url_key, status, created_at, status_changed_at) values ('u', 'u', 'ingested', 1, 1)").run();
  raw.prepare("insert into status_events (job_id, to_status, at) values (1, 'ingested', 1)").run();
  const rows = (db: Database.Database) => [db.prepare('select id, url, status, status_changed_at from jobs').all(), db.prepare('select id, job_id, to_status, at from status_events').all(), db.prepare('select id, version from profile').all()];
  const before = rows(raw);
  raw.close();
  const h = await openDb(home);
  expect(rows(h.sqlite)).toEqual(before);
  expect(h.sqlite.prepare('select closed_every_hours, closed_seen_at, last_check_json from profile').all()).toEqual([{ closed_every_hours: 24, closed_seen_at: null, last_check_json: null }]);
  expect(h.sqlite.prepare('select check_at, check_json from jobs').all()).toEqual([{ check_at: null, check_json: null }]);
  expect(h.sqlite.prepare('select closed_json from status_events').all()).toEqual([{ closed_json: null }]);
  h.sqlite.prepare('update profile set closed_every_hours = null').run(); // off is stored as null
  h.close();
  const again = new Database(join(home, 'jobs.sqlite'));
  migrate(drizzle(again), { migrationsFolder: old }); // the release before still opens it
  expect(rows(again)).toEqual(before);
  again.close();
});

it.each([['0041', '0042_'], ['0042', '_post_check'], ['nothing', null]])('a database at %s ends at 0043 with both sets of columns, and a second start applies nothing', async (_at, cut) => {
  const home = join(tmp, 'home');
  mkdirSync(home);
  if (cut) {
    const dir = join(tmp, 'old');
    cpSync(REAL, dir, { recursive: true });
    const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
    journal.entries.splice(journal.entries.findIndex((e) => e.tag.includes(cut)));
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
    const raw = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(raw), { migrationsFolder: dir });
    raw.prepare('insert into profile (id, version) values (1, 7)').run();
    if (cut === '_post_check') raw.prepare("insert into skill_list (id, resume_key, mode, made_at) values (1, 'k', 'on', 5)").run();
    raw.close();
  }
  const all = JSON.parse(readFileSync(join(REAL, 'meta/_journal.json'), 'utf8')) as { entries: unknown[] };
  const state = (db: Database.Database) => ({
    applied: (db.prepare('select count(*) n from __drizzle_migrations').get() as { n: number }).n,
    columns: ['jobs', 'profile', 'status_events', 'skill_list', 'skill_matches'].flatMap((t) => (db.prepare(`pragma table_info(${t})`).all() as { name: string }[]).map((c) => `${t}.${c.name}`)),
  });
  const first = await openDb(home);
  const after = state(first.sqlite);
  first.close();
  expect(after.applied).toBe(all.entries.length);
  expect(after.columns).toEqual(expect.arrayContaining(['jobs.check_at', 'jobs.check_json', 'profile.closed_every_hours', 'profile.closed_seen_at', 'profile.last_check_json', 'status_events.closed_json',
    'skill_list.resume_hash', 'skill_list.linkedin_hash', 'skill_list.auto_resume', 'skill_list.auto_linkedin', 'skill_list.made_at', 'skill_list.tried_key', 'skill_matches.owed']));
  const second = await openDb(home);
  expect(state(second.sqlite)).toEqual(after);
  second.close();
});
