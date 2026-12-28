import { spawn, spawnSync } from 'node:child_process';
import type { RunKind } from '@jh/shared';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultClassify } from '../jobs/test-helpers';
import { JobsService } from '../jobs/jobs.service';
import { PipelineService, type Handler } from '../pipeline/pipeline.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { openDb, type DbHandle } from './db';

// The previous release's map (no `posts`), so PipelineService ticks as that release does.
vi.mock('../pipeline/prereq', () => ({ PREREQ: { read: [], match: ['read'], screen: ['read'], research: ['read'], score: ['read', 'research'], round: [] } }));

const FILE = join(__dirname, '../../scripts/b85-rollback.sql');
let home: string;
let h: DbHandle;
let pipe: PipelineService | undefined;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-b85-'));
  h = await openDb(home);
});
afterEach(() => {
  pipe?.stop();
  h.close();
  rmSync(home, { recursive: true, force: true });
});

const job = (name: string) => Number(h.sqlite.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values (?,?,'ingested',100,50)").run(`https://example.com/${name}`, name).lastInsertRowid);
const run = (jobId: number, kind: RunKind, state: string) => Number(h.sqlite.prepare('insert into runs(job_id,kind,state,attempts,created_at) values (?,?,?,?,100)').run(jobId, kind, state, state === 'queued' ? 0 : 1).lastInsertRowid);
const snap = () => h.sqlite.prepare('select * from runs order by id').all();

/** The previous release's pipeline; its read never settles, so nothing is chained after it. */
function previous() {
  const read = vi.fn<Handler>(() => new Promise<never>(() => undefined));
  pipe = new PipelineService(h, { read } as unknown as Record<RunKind, Handler>, defaultClassify, new LinkedinLane(() => 0));
  return { pipe, read };
}

/** The sqlite3 CLI, as the runbook runs it: the .bail and .timeout lines are its own. */
const cli = (edit: (sql: string) => string = (sql) => sql) => {
  const script = readFileSync(FILE, 'utf8');
  expect(script).toContain('.timeout 10000'); // or the replace below does nothing, and a held lock costs 10 s
  return spawnSync('sqlite3', [join(home, 'jobs.sqlite')], { input: edit(script).replace('.timeout 10000', '.timeout 200'), encoding: 'utf8' });
};

it('without the script the previous pipeline throws on a queued posts run', () => {
  run(job('posts'), 'posts', 'queued');
  run(job('other'), 'read', 'queued');
  expect(() => previous().pipe.start()).toThrow(TypeError);
});

it("after the script the previous pipeline starts and claims the other job's read; a second run changes nothing", async () => {
  const queued = job('queued');
  const posts = [run(queued, 'posts', 'queued'), run(job('running'), 'posts', 'running')];
  run(job('done'), 'posts', 'done');
  const otherJob = job('other');
  run(otherJob, 'read', 'queued');
  const before = snap();

  expect(cli()).toMatchObject({ status: 0, stderr: '' });

  const after = snap() as { id: number; finished_at: number | null }[];
  const failed = { state: 'failed', error_kind: 'blocked', error: 'Rolled back: this release does not look for other posts.' };
  const rolled = after.filter((r) => posts.includes(r.id));
  expect(rolled).toMatchObject([failed, failed]);
  for (const row of rolled) expect(Math.abs(Date.now() - Number(row.finished_at))).toBeLessThan(60_000); // milliseconds, not seconds
  const others = (rows: unknown[]) => (rows as { id: number }[]).filter((r) => !posts.includes(r.id));
  expect(others(after)).toEqual(others(before));

  expect(cli()).toMatchObject({ status: 0, stderr: '' });
  expect(snap()).toEqual(after);

  const { pipe, read } = previous();
  expect(() => pipe.start()).not.toThrow();
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(read.mock.calls[0][0].jobId).toBe(otherJob);
  const jobs = new JobsService(h, pipe, () => Date.now());
  expect(() => jobs.detail(queued)).not.toThrow();
  expect(() => jobs.list()).not.toThrow();
});

it('writes nothing while the lock is held or after a failed statement, and works once it is free', () => {
  run(job('posts'), 'posts', 'queued');
  const before = snap();

  const other = new Database(join(home, 'jobs.sqlite'));
  other.exec('BEGIN IMMEDIATE');
  const blocked = cli();
  other.exec('ROLLBACK');
  other.close();
  expect(blocked.status).not.toBe(0);
  expect(snap()).toEqual(before);

  // a second BEGIN fails inside the transaction: .bail must stop before the update
  expect(cli((sql) => sql.replace('BEGIN IMMEDIATE;', 'BEGIN IMMEDIATE;\nBEGIN;')).status).not.toBe(0);
  expect(snap()).toEqual(before);

  expect(cli().status).toBe(0);
  expect(h.sqlite.prepare('select state from runs').pluck().get()).toBe('failed');
});

it('waits for the write lock instead of giving up', async () => {
  run(job('posts'), 'posts', 'queued');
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
  expect(h.sqlite.prepare('select state from runs').pluck().get()).toBe('failed');
});
