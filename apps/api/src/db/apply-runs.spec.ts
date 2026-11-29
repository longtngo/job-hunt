import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APPLY_OPEN_STATES, APPLY_SLOT_STATES } from '@jh/shared';
import { openDb } from './db';
import type { RunJson } from './schema';

let home: string;
let h: Awaited<ReturnType<typeof openDb>>;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-apply-'));
  h = await openDb(home);
  for (let i = 0; i < 3; i++) h.sqlite.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values (?,?,'initialized',0,0)").run(`u${i}`, `k${i}`);
});
afterEach(() => {
  h.close();
  rmSync(home, { recursive: true, force: true });
});

const ins = (job: number, state: string) => h.sqlite.prepare('insert into apply_runs(job_id,state,created_at) values (?,?,0)').run(job, state);

describe('apply_runs indexes', () => {
  it.each(APPLY_SLOT_STATES)('slot-index: a %s run blocks every other job from the slot', (state) => {
    ins(1, state);
    for (const other of APPLY_SLOT_STATES) expect(() => ins(2, other)).toThrow(/UNIQUE constraint failed/);
    expect(() => ins(2, 'queued')).not.toThrow();
  });
  it.each(APPLY_OPEN_STATES)('job-index: an open %s run blocks a second open run of the job', (state) => {
    ins(1, state);
    for (const other of APPLY_OPEN_STATES) expect(() => ins(1, other)).toThrow(/UNIQUE constraint failed/);
    for (const done of ['submitted', 'closed']) expect(() => ins(1, done)).not.toThrow();
  });
  it('job-index: a finished run does not block a new open one', () => {
    for (const done of ['submitted', 'closed']) ins(2, done);
    expect(() => ins(2, 'queued')).not.toThrow();
  });
  it('RunJson holds a null host', () => {
    const j: RunJson = { filled: false, host: null, pages: 0, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [], screenshot: null };
    h.sqlite.prepare("insert into apply_runs(job_id,state,fields_json,created_at) values (1,'closed',?,0)").run(JSON.stringify(j));
    expect(JSON.parse((h.sqlite.prepare('select fields_json f from apply_runs').get() as { f: string }).f).host).toBeNull();
  });
  it('restart: confirm sits outside the slot index', () => {
    ins(1, 'confirm');
    ins(2, 'queued');
    expect(() => h.sqlite.prepare("update apply_runs set state='starting' where job_id=2").run()).not.toThrow();
  });
  it('profile defaults', () => {
    expect(h.sqlite.prepare('select apply_json j, apply_stop s, apply_review_at r, apply_keep_open_min k, apply_paused p from profile').get()).toEqual({ j: '{}', s: 'unsure', r: 'page', k: 10, p: 0 });
  });
  it('saved_answers: key is unique, uses default 0', () => {
    h.sqlite.prepare("insert into saved_answers(key,question,answer) values ('k','q','a')").run();
    expect(h.sqlite.prepare('select uses from saved_answers').get()).toEqual({ uses: 0 });
    expect(() => h.sqlite.prepare("insert into saved_answers(key,question,answer) values ('k','q2','a2')").run()).toThrow(/UNIQUE constraint failed/);
  });
});
