import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'jh-mig0056-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The real migrations cut before the journal entry that starts with `prefix` (a later migration must not leak into this one's row check). */
function cutBefore(prefix: string, name: string): string {
  const dir = join(tmp, name);
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith(prefix));
  if (at > 0) journal.entries.splice(at); // none yet: the newest migration
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('migration 0056 asks about a left run that may have sent, closes the other open ones and touches no ended one', () => {
  mkdirSync(tmp, { recursive: true });
  const raw = new Database(join(tmp, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: cutBefore('0056_', 'old') });
  const sent = '{"maybeSent":true}', not = '{"maybeSent":false}';
  const SLOT = ['starting', 'running', 'waiting', 'review', 'stopped'];
  const runs: [string, string | null, string][] = [
    ...SLOT.map((s): [string, string | null, string] => [s, sent, 'confirm']), ...SLOT.map((s): [string, string | null, string] => [s, not, 'closed']),
    ['stopped', '{not json', 'closed'], ['running', null, 'closed'], ['submitting', null, 'confirm'], ['queued', null, 'closed'], ['confirm', null, 'confirm'], ['submitted', sent, 'submitted'], ['closed', sent, 'closed'],
  ];
  raw.exec('drop index apply_runs_one_slot'); // one database for all the cases
  const job = raw.prepare("insert into jobs (url, url_key, status, status_changed_at, created_at) values (?, ?, 'ingested', 1, 1)"), put = raw.prepare('insert into apply_runs (job_id, state, fields_json, created_at, ended_at) values (?, ?, ?, 1, ?)');
  const ended = (s: string) => s === 'submitted' || s === 'closed';
  for (const [i, [state, json]] of runs.entries()) put.run(job.run(`https://a.com/${i}`, `${i}`).lastInsertRowid, state, json, ended(state) ? 5 : null);
  const from = Date.now();
  migrate(drizzle(raw), { migrationsFolder: cutBefore('0057_', 'upto0056') });
  const after = raw.prepare('select state, fields_json, ended_at from apply_runs order by id').all() as { state: string; fields_json: string | null; ended_at: number | null }[];
  expect(after.map((r) => [r.state, r.fields_json])).toEqual(runs.map(([, json, to]) => [to, json]));
  for (const [i, r] of after.entries()) {
    if (ended(runs[i]![0])) expect(r.ended_at).toBe(5);
    else if (r.state === 'closed') expect(r.ended_at).toBeGreaterThanOrEqual(from);
    else expect(r.ended_at).toBeNull();
  }
  raw.close();
});
