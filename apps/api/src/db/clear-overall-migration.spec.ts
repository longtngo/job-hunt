import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { ActivityService } from '../activity/activity.service';
import { openDb } from './db';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'jh-mig0039-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The real migrations cut before the journal entry that starts with `0039_`. */
function before0039(): string {
  const dir = join(tmp, 'old');
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith('0039_'));
  expect(at).toBeGreaterThan(0);
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('migration 0039 clears only a standing user overall, with one row the activity report does not show', async () => {
  const home = join(tmp, 'home');
  mkdirSync(home, { recursive: true });
  const raw = new Database(join(home, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: before0039() });
  for (const id of [1, 2, 3]) raw.prepare("insert into jobs (id, url, url_key, status, created_at, status_changed_at) values (?, ?, ?, 'ingested', 1, 1)").run(id, `u${id}`, `u${id}`);
  const rate = raw.prepare("insert into rating_events (job_id, kind, by, criterion, value, at) values (?, 'score', 'user', ?, ?, ?)");
  rate.run(1, 'overall', 3, 1000);
  rate.run(1, 'overall', 8, 2000); // job 1: set (twice: one clear, not one per row)
  rate.run(2, 'overall', 6, 3000);
  rate.run(2, 'overall', null, 4000); // job 2: already cleared
  rate.run(3, 'pay', 5, 5000); // job 3: never set
  const before = raw.prepare('select * from rating_events order by id').all();
  raw.close();

  const start = Date.now();
  const h = await openDb(home);
  const after = h.sqlite.prepare('select * from rating_events order by id').all() as { job_id: number; at: number }[];
  expect(after.slice(0, before.length)).toEqual(before); // history is untouched: learning still reads it
  expect(after.slice(before.length)).toEqual([expect.objectContaining({ job_id: 1, kind: 'score', by: 'user', criterion: 'overall', value: null, source: 'migration' })]);
  expect(after.at(-1)!.at).toBeGreaterThanOrEqual(start - 1); // now, in ms
  expect(after.at(-1)!.at).toBeLessThanOrEqual(Date.now() + 1);
  const rated = new ActivityService(h, Date.now).list().events.filter((e) => e.kind === 'rating');
  expect(rated.map((e) => [e.jobId, e.at < new Date(start).toISOString()])).toEqual([[3, true], [2, true], [2, true], [1, true], [1, true]]);
  h.close();
});
