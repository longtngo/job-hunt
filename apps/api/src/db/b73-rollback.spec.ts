import { spawn, spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDb, type DbHandle } from './db';

const FILE = join(__dirname, '../../scripts/b73-rollback.sql');
let home: string;
let h: DbHandle;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-b73-'));
  h = await openDb(home);
});
afterEach(() => {
  h.close();
  rmSync(home, { recursive: true, force: true });
});

const CLOSED = '{"code":"gone","status":404}';
/** A job that was read into To decide (event at 100), then closed by the check (event at 200). */
function closedJob(name: string) {
  const s = h.sqlite;
  const id = Number(s.prepare("insert into jobs(url,url_key,status,outcome,status_changed_at,created_at,follow_up_on) values (?,?,'done','Abandoned',200,50,'2026-12-31')").run(name, name).lastInsertRowid);
  s.prepare("insert into status_events(job_id,from_status,to_status,at) values (?,'initialized','ingested',100)").run(id);
  s.prepare(`update jobs set check_at=200, check_json='{"result":"closed"}' where id=?`).run(id);
  const event = Number(s.prepare("insert into status_events(job_id,from_status,to_status,outcome,at,closed_json) values (?,'ingested','done','Abandoned',200,?)").run(id, CLOSED).lastInsertRowid);
  return { id, event };
}
const rate = (jobId: number, eventId: number, kind: string) => h.sqlite.prepare("insert into rating_events(job_id,kind,by,status_event_id,at) values (?,?,'user',?,300)").run(jobId, kind, eventId);
const snap = () => ['jobs', 'status_events', 'rating_events'].map((t) => h.sqlite.prepare(`select * from ${t} order by id`).all());

/** The sqlite3 CLI, as the runbook runs it: the .bail and .timeout lines are its own. */
const cli = () => spawnSync('sqlite3', [join(home, 'jobs.sqlite')], { input: readFileSync(FILE, 'utf8').replace('.timeout 10000', '.timeout 200'), encoding: 'utf8' });

it('only closings nobody has answered go back to To decide, once', () => {
  const s = h.sqlite;
  const closed = closedJob('closed');
  rate(closed.id, closed.event, 'comment');
  const bare = closedJob('no event before'); // status_changed_at falls back to created_at
  s.prepare('delete from status_events where job_id=? and id<>?').run(bare.id, bare.event);

  const keptOut = closedJob('kept out');
  rate(keptOut.id, keptOut.event, 'closed_ok');
  const archived = closedJob('archived');
  s.prepare('update jobs set archived_at=9 where id=?').run(archived.id);
  const changed = closedJob('outcome changed');
  s.prepare("update jobs set outcome='Rejected' where id=?").run(changed.id);
  const cleared = closedJob('outcome cleared');
  s.prepare('update jobs set outcome=null where id=?').run(cleared.id);
  const ended = closedJob('ending set');
  s.prepare("update status_events set ending='noReply' where id=?").run(ended.event);
  const lowScore = closedJob('low score');
  s.prepare('update status_events set closed_json=null, dismiss_score=3.5, dismiss_below=6 where id=?').run(lowScore.event);
  const passed = closedJob('closed once, passed since'); // only the newest event counts
  s.prepare("insert into status_events(job_id,from_status,to_status,outcome,at) values (?,'ingested','done','Abandoned',300)").run(passed.id);
  const moved = closedJob('not in Done');
  s.prepare("update jobs set status='applied' where id=?").run(moved.id);
  rate(lowScore.id, lowScore.event, 'pass');

  const rolled = [closed.id, bare.id];
  const before = snap();
  const run = () => expect(cli()).toMatchObject({ status: 0, stderr: '' });
  run();

  expect(s.prepare('select status,outcome,status_changed_at t,follow_up_on f from jobs where id=?').get(closed.id)).toEqual({ status: 'ingested', outcome: null, t: 100, f: '2026-12-31' });
  expect(s.prepare('select status,outcome,status_changed_at t from jobs where id=?').get(bare.id)).toEqual({ status: 'ingested', outcome: null, t: 50 });
  expect(s.prepare('select check_at, check_json from jobs where id in (?,?)').all(closed.id, bare.id)).toEqual([{ check_at: null, check_json: null }, { check_at: null, check_json: null }]);
  expect(s.prepare('select count(*) from status_events where id in (?,?)').pluck().get(closed.event, bare.event)).toBe(0);
  expect(s.prepare('select count(*) from rating_events where job_id=?').pluck().get(closed.id)).toBe(0);
  // every other job, event and rating is as it was
  const others = (x: ReturnType<typeof snap>) => x.map((rows, i) => (rows as { id: number; job_id?: number }[]).filter((r) => !rolled.includes(i === 0 ? r.id : r.job_id!)));
  const after = snap();
  expect(others(after)).toEqual(others(before));

  run();
  expect(snap()).toEqual(after);
  expect(s.pragma('foreign_key_check')).toEqual([]);
});

it('writes nothing while the lock is held or when a statement fails, and works once it is free', () => {
  const s = h.sqlite;
  const job = closedJob('closed');
  rate(job.id, job.event, 'comment');
  const before = snap();

  const other = new Database(join(home, 'jobs.sqlite'));
  other.exec('BEGIN IMMEDIATE');
  const blocked = cli();
  other.exec('ROLLBACK');
  other.close();
  expect(blocked.status).not.toBe(0);
  expect(snap()).toEqual(before);

  // the job update is refused after the rating and the event are deleted: all of it rolls back
  s.exec("create trigger t_refuse before update on jobs begin select raise(abort, 'refused'); end");
  expect(cli().status).not.toBe(0);
  expect(snap()).toEqual(before);
  s.exec('drop trigger t_refuse');

  expect(cli().status).toBe(0);
  expect(s.prepare('select status from jobs').pluck().get()).toBe('ingested');
});

it('waits for the write lock instead of giving up', async () => {
  closedJob('closed');
  const other = new Database(join(home, 'jobs.sqlite'));
  other.exec('BEGIN IMMEDIATE');
  const script = readFileSync(FILE, 'utf8');
  const child = spawn('sqlite3', [join(home, 'jobs.sqlite')]);
  const done = new Promise((resolve) => child.on('close', resolve));
  const atBegin = new Promise((resolve) => child.stderr.once('data', resolve));
  child.stdin.end(script.replace('BEGIN IMMEDIATE;', '.shell echo at-begin >&2\nBEGIN IMMEDIATE;'));
  await atBegin;
  // A twin with no .timeout, run to its end after that, gives the child a whole process's time to meet the lock, however slow the machine.
  const twin = spawnSync('sqlite3', [join(home, 'jobs.sqlite')], { input: script.replace(/^\.timeout .*$/m, ''), encoding: 'utf8' });
  expect([twin.status === 0, twin.stderr.includes('locked')]).toEqual([false, true]);
  other.exec('ROLLBACK');
  other.close();
  expect(await done).toBe(0);
  expect(h.sqlite.prepare('select status from jobs').pluck().get()).toBe('ingested');
});
