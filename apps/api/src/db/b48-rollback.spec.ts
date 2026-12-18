import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDb, type DbHandle } from './db';

const FILE = join(__dirname, '../../scripts/b48-rollback.sql');
const SQL = readFileSync(FILE, 'utf8').replace(/^\..*$/gm, ''); // exec() takes SQL only; the .bail/.timeout lines are sqlite3 CLI commands
let home: string;
let h: DbHandle;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-b48-'));
  h = await openDb(home);
});
afterEach(() => {
  h.close();
  rmSync(home, { recursive: true, force: true });
});

it('only unanswered moved copies go back to initialized, once', () => {
  const s = h.sqlite;
  const job = (status: string, outcome: string | null) =>
    Number(s.prepare('insert into jobs(url,url_key,status,outcome,status_changed_at,created_at) values (?,?,?,?,5,5)').run(`u${Math.random()}`, `k${Math.random()}`, status, outcome).lastInsertRowid);
  const run = (jobId: number) => Number(s.prepare("insert into runs(job_id,kind,state,created_at) values (?,'match','done',0)").run(jobId).lastInsertRowid);
  const ev = (jobId: number, to: string, dupRun: number | null, extra = '') =>
    s.prepare(`insert into status_events(job_id,from_status,to_status,outcome,note,at,dup_run${extra ? ',dismiss_score,dismiss_below' : ''}) values (?, 'initialized', ?, 'Abandoned', 'duplicate', 7, ?${extra ? ', 3.5, 6' : ''})`).run(jobId, to, dupRun);
  const move = (status = 'done', outcome: string | null = 'Abandoned') => {
    const id = job(status, outcome);
    const r = run(id);
    ev(id, 'done', r);
    return { id, r };
  };

  const unanswered = move();
  const answeredNo = move();
  s.prepare('insert into duplicate_answers(job_id,run_id,same,at) values (?,?,0,9)').run(answeredNo.id, answeredNo.r);
  const okAll = move();
  s.prepare('insert into duplicate_answers(job_id,run_id,same,at) values (?,?,NULL,9)').run(okAll.id, okAll.r);
  const changed = move('done', 'Rejected'); // the user set another outcome after the move: theirs, not rolled back
  const noOutcome = move('done', null); // outcome cleared since the move: also theirs
  const archived = move();
  s.prepare('update jobs set archived_at=9 where id=?').run(archived.id); // an archived copy is not waiting for an answer
  const lowScore = job('done', 'Abandoned');
  ev(lowScore, 'done', null, 'dismiss');
  const superseded = move(); // moved, then the user moved it on
  s.prepare("insert into status_events(job_id,from_status,to_status,at) values (?,'done','applied',8)").run(superseded.id);
  s.prepare("update jobs set status='applied', outcome=null where id=?").run(superseded.id);
  const redone = move(); // still Done, but the newest event is a plain Done with no dup_run
  s.prepare("insert into status_events(job_id,from_status,to_status,outcome,at) values (?,'done','done','Abandoned',8)").run(redone.id);
  const wrongTo = move(); // newest event has dup_run but is not a move to done
  s.prepare("insert into status_events(job_id,from_status,to_status,dup_run,at) values (?,'done','applied',?,8)").run(wrongTo.id, wrongTo.r);
  move('applied', null); // newest event is a move, yet the job is not Done
  const answeredEarlier = move(); // an answer exists, but for another run: still unanswered
  const earlier = run(answeredEarlier.id);
  s.prepare('insert into duplicate_answers(job_id,run_id,same,at) values (?,?,0,9)').run(answeredEarlier.id, earlier);

  const rolled = [unanswered.id, answeredEarlier.id];
  const snap = () => ({
    jobs: s.prepare('select id,status,outcome,status_changed_at from jobs order by id').all(),
    events: s.prepare('select * from status_events order by id').all(),
  });
  const before = snap();
  const eventCount = (id: number) => (s.prepare('select count(*) c from status_events where job_id=?').get(id) as { c: number }).c;

  s.exec(SQL);

  const row = (id: number) => s.prepare('select status,outcome,status_changed_at t from jobs where id=?').get(id) as { status: string; outcome: string | null; t: number };
  for (const id of rolled) {
    expect(row(id)).toMatchObject({ status: 'initialized', outcome: null });
    expect(row(id).t).toBeGreaterThan(Date.now() - 60_000);
    expect(eventCount(id)).toBe(2);
    expect(s.prepare('select from_status f,to_status t,outcome o,dup_run d,follow_up_set u from status_events where job_id=? order by id desc limit 1').get(id)).toEqual({ f: 'done', t: 'initialized', o: null, d: null, u: 0 });
  }

  // every other job and event is byte-identical to before
  const after = snap();
  const others = (x: ReturnType<typeof snap>) => ({ jobs: x.jobs.filter((j) => !rolled.includes((j as { id: number }).id)), events: x.events.filter((e) => !rolled.includes((e as { job_id: number }).job_id)) });
  expect(others(after)).toEqual(others(before));
  expect(after.events.length).toBe(before.events.length + rolled.length);

  s.exec(SQL); // idempotent
  expect(snap()).toEqual(after);
  expect(s.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(s.prepare("select count(*) c from sqlite_temp_master where name='b48_moved'").get()).toEqual({ c: 0 });
});

it('the sqlite3 CLI stops with nothing written when the lock is held or a statement fails, and works once it is free', () => {
  const s = h.sqlite;
  s.prepare("insert into jobs(url,url_key,status,outcome,status_changed_at,created_at) values ('u','k','done','Abandoned',5,5)").run();
  s.prepare("insert into runs(job_id,kind,state,created_at) values (1,'match','done',0)").run();
  s.prepare("insert into status_events(job_id,from_status,to_status,outcome,at,dup_run) values (1,'initialized','done','Abandoned',7,1)").run();
  const db = join(home, 'jobs.sqlite');
  const cli = () => spawnSync('sqlite3', [db], { input: readFileSync(FILE, 'utf8').replace('.timeout 10000', '.timeout 200'), encoding: 'utf8' });
  const state = () => s.prepare("select (select status from jobs) st, (select count(*) from status_events) n").get();

  const other = new Database(db);
  other.exec('BEGIN IMMEDIATE');
  const blocked = cli();
  other.exec('ROLLBACK');
  other.close();
  expect(blocked.status).not.toBe(0);
  expect(state()).toEqual({ st: 'done', n: 1 });

  // a statement failing mid-script (the event inserts, the job update is refused) must roll the whole thing back
  s.exec("create trigger t_refuse before update on jobs begin select raise(abort, 'refused'); end");
  expect(cli().status).not.toBe(0);
  expect(state()).toEqual({ st: 'done', n: 1 });
  s.exec('drop trigger t_refuse');

  expect(cli().status).toBe(0);
  expect(state()).toEqual({ st: 'initialized', n: 2 });
});
