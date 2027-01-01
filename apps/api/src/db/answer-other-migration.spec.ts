import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { DbNewerThanApp, openDb } from './db';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-migother-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const journalOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string; when: number }[] };

/** A copy of the real migrations folder, cut before the first entry whose tag includes `cut`. */
function cutBefore(cut: string): string {
  const dir = join(tmp, 'old');
  cpSync(REAL, dir, { recursive: true });
  const journal = journalOf(dir);
  const at = journal.entries.findIndex((e) => e.tag.includes(cut));
  expect(at).toBeGreaterThan(0);
  // drizzle silently skips a migration that is not later than the last applied one; 1798416139129 is 0044_job_posts.
  const own = journal.entries.find((e) => e.tag.endsWith('_answer_other'));
  expect(own!.when).toBeGreaterThan(1798416139129);
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('0045 keeps every row, adds a nullable other_id with no foreign key, and the release before still opens it', async () => {
  const home = join(tmp, 'home');
  const old = cutBefore('_answer_other');
  mkdirSync(home);
  const raw = new Database(join(home, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: old });
  raw.prepare('insert into profile (id, version) values (1, 7)').run();
  const job = raw.prepare("insert into jobs (url, url_key, status, created_at, status_changed_at) values (?, ?, 'ingested', 1, 1)");
  job.run('u', 'u');
  job.run('v', 'v');
  raw.prepare("insert into runs (job_id, kind, state, created_at) values (1, 'match', 'done', 1)").run();
  raw.prepare('insert into duplicate_answers (job_id, run_id, same, at) values (1, 1, 0, 5)').run();
  const rows = (db: Database.Database) => ['jobs', 'runs', 'duplicate_answers', 'profile'].map((t) => db.prepare(`select * from ${t}`).all() as object[]);
  const before = rows(raw);
  raw.close();

  const h = await openDb(home);
  expect(rows(h.sqlite)).toEqual(before.map((t, i) => (i === 2 ? t.map((r) => ({ ...r, other_id: null })) : i === 3 ? t.map((r) => ({ ...r, essay_instructions: null })) : t)));
  const columns = h.sqlite.prepare('pragma table_info(duplicate_answers)').all() as { name: string; notnull: number }[];
  expect(columns.map((c) => c.name)).toEqual(['id', 'job_id', 'run_id', 'same', 'at', 'other_id']);
  expect(columns.find((c) => c.name === 'other_id')!.notnull).toBe(0);
  h.sqlite.prepare('insert into duplicate_answers (job_id, run_id, same, at, other_id) values (1, 1, 0, 6, 999)').run(); // no such job
  expect(h.sqlite.prepare('pragma foreign_key_check(duplicate_answers)').all()).toEqual([]);
  h.close();

  const server = await openDb(home, { migrationsFolder: old }); // the previous server build
  server.close();
  await expect(openDb(home, { migrationsFolder: old, refuseNewer: true })).rejects.toThrow(DbNewerThanApp); // the previous desktop shell
});

it.each([['0043', '_job_posts'], ['0044', '_answer_other'], ['nothing', null]])('a database at %s ends at 0045, and a second start applies nothing', async (_at, cut) => {
  const home = join(tmp, 'home');
  mkdirSync(home);
  if (cut) {
    const raw = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(raw), { migrationsFolder: cutBefore(cut) });
    raw.prepare('insert into profile (id, version) values (1, 7)').run();
    raw.close();
  }
  const state = (db: Database.Database) => ({
    applied: (db.prepare('select count(*) n from __drizzle_migrations').get() as { n: number }).n,
    columns: (db.prepare('pragma table_info(duplicate_answers)').all() as unknown[]).length,
    profile: db.prepare('select version from profile').all(),
  });
  const first = await openDb(home);
  const after = state(first.sqlite);
  first.close();
  expect(after).toEqual({ applied: journalOf(REAL).entries.length, columns: 6, profile: [{ version: cut ? 7 : 1 }] });
  const second = await openDb(home);
  expect(state(second.sqlite)).toEqual(after);
  second.close();
});
