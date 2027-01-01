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
  tmp = mkdtempSync(join(tmpdir(), 'jh-migposts-'));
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
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

/** The migrations as the release before ships them. */
function beforeJobPosts(): string {
  const { entries } = journalOf(REAL);
  const at = entries.findIndex((e) => e.tag.endsWith('_job_posts'));
  expect(at).toBeGreaterThan(0);
  // 1798386831277 is 0043_post_check: drizzle silently skips a migration that is not later than the last applied one.
  expect(entries[at].when).toBeGreaterThan(Math.max(1798386831277, entries[at - 1].when));
  return cutBefore('_job_posts');
}

it('0044 keeps every row, adds job_posts with the design columns, cascades, and the release before still opens it', async () => {
  const home = join(tmp, 'home');
  const old = beforeJobPosts();
  mkdirSync(home);
  const raw = new Database(join(home, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: old });
  raw.prepare('insert into profile (id, version) values (1, 7)').run();
  const job = raw.prepare("insert into jobs (url, url_key, status, created_at, status_changed_at) values (?, ?, 'ingested', 1, 1)");
  job.run('u', 'u');
  job.run('v', 'v');
  const rows = (db: Database.Database) => [db.prepare('select * from jobs').all() as object[], db.prepare('select * from profile').all() as object[]];
  const before = rows(raw);
  raw.close();

  const h = await openDb(home);
  expect(rows(h.sqlite)).toEqual([before[0], before[1].map((r) => ({ ...r, essay_instructions: null }))]);
  const columns = h.sqlite.prepare('pragma table_info(job_posts)').all() as { name: string; notnull: number }[];
  expect(columns.map((c) => c.name)).toEqual(['id', 'job_id', 'url', 'url_key', 'site', 'title', 'employer', 'confidence', 'created_at', 'removed_at', 'removed_by', 'linked_at']);
  expect(columns.filter((c) => !c.notnull).map((c) => c.name)).toEqual(['title', 'removed_at', 'removed_by', 'linked_at']);
  const post = h.sqlite.prepare("insert into job_posts (job_id, url, url_key, site, confidence, created_at) values (?, 'p', 'k', 's', 90, 1)");
  post.run(1);
  post.run(2); // the same post can belong to two jobs
  expect(() => post.run(1)).toThrow(/UNIQUE/);
  expect(() => post.run(99)).toThrow(/FOREIGN KEY/);
  expect(h.sqlite.prepare('select employer from job_posts where job_id = 1').get()).toEqual({ employer: 0 });
  const plan = h.sqlite.prepare('explain query plan select * from job_posts where url_key = ?').all('k') as { detail: string }[];
  expect(plan.map((p) => p.detail).join()).toContain('job_posts_url_key');
  h.sqlite.prepare('delete from jobs where id = 2').run();
  expect(h.sqlite.prepare('select job_id from job_posts').all()).toEqual([{ job_id: 1 }]);
  h.close();

  const server = await openDb(home, { migrationsFolder: old }); // the previous server build
  server.close();
  await expect(openDb(home, { migrationsFolder: old, refuseNewer: true })).rejects.toThrow(DbNewerThanApp); // the previous desktop shell
});

it.each([['0042', '_post_check'], ['0043', '_job_posts'], ['nothing', null]])('a database at %s ends at 0044, and a second start applies nothing', async (_at, cut) => {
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
    posts: (db.prepare('pragma table_info(job_posts)').all() as unknown[]).length,
    profile: db.prepare('select version from profile').all(),
  });
  const first = await openDb(home);
  const after = state(first.sqlite);
  first.close();
  expect(after).toEqual({ applied: journalOf(REAL).entries.length, posts: 12, profile: [{ version: cut ? 7 : 1 }] }); // a fresh database gets its profile row at version 1
  const second = await openDb(home);
  expect(state(second.sqlite)).toEqual(after);
  second.close();
});
