import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoDismissNote, copy } from '@jh/shared';
import { jobs, profile, rounds, statusEvents } from '../db/schema';
import { makeFixture, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(() => f.cleanup());

const allEvents = (id: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all();
/** Moves only: the creation event ("Link added", from null) is covered by its own test. */
const events = (id: number) => allEvents(id).filter((e) => e.fromStatus !== null);
const status = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get() as typeof jobs.$inferSelect;
const mk = (url = 'https://a.com/j/1') => f.svc.create([url], false).created[0].id;
const FIXTURE_PDF = join(__dirname, '../test/fixtures/job.pdf');

describe('create', () => {
  it('classifies a mixed batch (I9)', () => {
    const arch = f.svc.create(['https://arch.com/j/9'], false).created[0].id;
    f.svc.patch(arch, { archived: true });
    f.svc.create(['https://exist.com/j/2'], false);
    f.calls.length = 0;
    const batch = ['', ' https://a.com/j/1 ', 'https://a.com/j/1?utm_source=x', 'nope', 'https://arch.com/j/9', 'https://exist.com/j/2'];
    const r = f.svc.create(batch, false);
    expect(r.created.map((c) => c.url)).toEqual(['https://a.com/j/1']);
    expect(r.repeatedInBatch).toEqual(['https://a.com/j/1?utm_source=x']);
    expect(r.invalid).toEqual(['nope']);
    expect(r.archived).toMatchObject([{ url: 'https://arch.com/j/9', id: arch }]);
    expect(r.archived[0].archivedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(r.duplicates).toMatchObject([{ url: 'https://exist.com/j/2', status: 'initialized' }]);
    expect(f.calls).toEqual([{ jobId: r.created[0].id, kind: 'read', roundId: undefined }]);
    expect(status(r.created[0].id).status).toBe('initialized');
    const again = f.svc.create(batch, false);
    expect(again.created).toEqual([]);
    expect(again.duplicates).toHaveLength(2);
    expect(f.calls).toHaveLength(1);
  });

  it('dryRun reports a job already on the board as a duplicate, not new', () => {
    const [{ id }] = f.svc.create(['https://a.com/j/1'], false).created;
    const r = f.svc.create(['https://a.com/j/1'], true);
    expect(r.new).toEqual([]);
    expect(r.duplicates).toMatchObject([{ id }]);
  });

  it('dryRun reports new and creates nothing', () => {
    const r = f.svc.create(['https://a.com/j/1', 'https://a.com/j/1/', 'https://b.com/j/2'], true);
    expect(r.new).toEqual(['https://a.com/j/1', 'https://b.com/j/2']);
    expect(r.repeatedInBatch).toEqual(['https://a.com/j/1/']);
    expect(r.created).toEqual([]);
    expect(f.handle.db.select().from(jobs).all()).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it('a concurrent insert that wins the url_key is reported as a duplicate, not created', () => {
    const real = f.handle.db.insert.bind(f.handle.db);
    let raced = false;
    (f.handle.db as { insert: unknown }).insert = (t: never) => {
      if (!raced) {
        raced = true;
        f.handle.sqlite
          .prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('x','a.com/j/1','applied',0,0)")
          .run();
      }
      return real(t);
    };
    const r = f.svc.create(['https://a.com/j/1'], false);
    expect(r.created).toEqual([]);
    expect(r.duplicates).toMatchObject([{ status: 'applied' }]);
    expect(f.calls).toEqual([]);
  });
});

describe('create', () => {
  it('writes one "Link added" event per created job (2-job fixture); a duplicate adds none', () => {
    const a = mk('https://a.com/j/1');
    const b = mk('https://b.com/j/1');
    f.svc.create(['https://a.com/j/1'], false);
    for (const id of [a, b]) expect(allEvents(id)).toMatchObject([{ jobId: id, fromStatus: null, toStatus: 'initialized' }]);
  });
});

describe('setStatus', () => {
  it('I1: three moves write three events in order; same-status writes none', () => {
    const id = mk();
    f.svc.setStatus(id, 'applied', 'user');
    f.svc.setStatus(id, 'screening', 'user');
    f.svc.setStatus(id, 'interviewing', 'user');
    f.svc.setStatus(id, 'interviewing', 'user');
    expect(events(id).map((e) => [e.fromStatus, e.toStatus])).toEqual([
      ['initialized', 'applied'], ['applied', 'screening'], ['screening', 'interviewing'],
    ]);
  });

  it('I1: a failing event insert leaves jobs.status unchanged', () => {
    const id = mk();
    f.handle.sqlite.exec('drop table status_events');
    expect(() => f.svc.setStatus(id, 'applied', 'user')).toThrow();
    expect(status(id).status).toBe('initialized');
  });

  it('I2: user cannot set initialized or ingested; system can set ingested', () => {
    const id = mk();
    f.svc.setStatus(id, 'applied', 'user');
    for (const s of ['initialized', 'ingested'] as const) {
      expect(() => f.svc.setStatus(id, s, 'user')).toThrow(BadRequestException);
    }
    expect(status(id).status).toBe('applied');
    f.svc.setStatus(id, 'ingested', 'system');
    expect(status(id).status).toBe('ingested');
  });

  describe('undo of I applied (user move back to ingested)', () => {
    const applied = (url?: string) => {
      const id = mk(url);
      f.svc.setStatus(id, 'ingested', 'system');
      f.svc.setStatus(id, 'applied', 'user');
      return id;
    };

    it('takes the move back: deletes the applied event and restores the time the job entered the Inbox', () => {
      const id = mk();
      f.clock.t += 5 * 86_400_000;
      f.svc.setStatus(id, 'ingested', 'system');
      const enteredInbox = f.clock.t;
      f.clock.t += 5 * 86_400_000;
      f.svc.setStatus(id, 'applied', 'user');
      f.clock.t += 6_000;
      f.svc.setStatus(id, 'ingested', 'user');
      expect(status(id)).toMatchObject({ status: 'ingested', statusChangedAt: new Date(enteredInbox) });
      expect(allEvents(id).map((e) => [e.fromStatus, e.toStatus])).toEqual([[null, 'initialized'], ['initialized', 'ingested']]);
    });

    it('is accepted up to 60 seconds after the apply and refused after', () => {
      const a = applied();
      f.clock.t += 60_000;
      f.svc.setStatus(a, 'ingested', 'user');
      expect(status(a).status).toBe('ingested');
      const b = applied('https://b.com/j/1');
      f.clock.t += 60_001;
      expect(() => f.svc.setStatus(b, 'ingested', 'user')).toThrow(BadRequestException);
      expect(status(b).status).toBe('applied');
      expect(events(b).at(-1)).toMatchObject({ fromStatus: 'ingested', toStatus: 'applied' });
    });

    it('is refused when no event records the job entering the Inbox', () => {
      const id = applied();
      f.handle.sqlite.prepare("delete from status_events where to_status != 'applied'").run();
      expect(() => f.svc.setStatus(id, 'ingested', 'user')).toThrow(BadRequestException);
      expect(status(id).status).toBe('applied');
    });

    it('is refused for an archived job', () => {
      const id = applied();
      f.svc.patch(id, { archived: true });
      expect(() => f.svc.setStatus(id, 'ingested', 'user')).toThrow(BadRequestException);
      expect(status(id).status).toBe('applied');
      expect(events(id).at(-1)).toMatchObject({ fromStatus: 'ingested', toStatus: 'applied' });
    });

    it('is refused once the job moved on to screening', () => {
      const id = applied();
      f.svc.setStatus(id, 'screening', 'user');
      expect(() => f.svc.setStatus(id, 'ingested', 'user')).toThrow(BadRequestException);
      expect(status(id).status).toBe('screening');
    });

    it('is refused when the job came to applied from elsewhere', () => {
      const id = applied();
      f.svc.setStatus(id, 'screening', 'user');
      f.svc.setStatus(id, 'applied', 'user');
      expect(() => f.svc.setStatus(id, 'ingested', 'user')).toThrow(BadRequestException);
      expect(status(id).status).toBe('applied');
    });

    it('is refused when the job went to applied straight from initialized', () => {
      const id = mk();
      f.svc.setStatus(id, 'applied', 'user');
      expect(() => f.svc.setStatus(id, 'ingested', 'user')).toThrow(BadRequestException);
    });

    it('is refused for a job passed from the Inbox (ingested to done)', () => {
      const id = mk();
      f.svc.setStatus(id, 'ingested', 'system');
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
      expect(() => f.svc.setStatus(id, 'ingested', 'user')).toThrow(BadRequestException);
      expect(status(id).status).toBe('done');
    });

    it('never lets a user move to initialized', () => {
      const id = applied();
      expect(() => f.svc.setStatus(id, 'initialized', 'user')).toThrow(BadRequestException);
      expect(status(id).status).toBe('applied');
    });
  });

  it('I3: done needs an outcome; outcome needs done; leaving done clears it', () => {
    const id = mk();
    expect(() => f.svc.setStatus(id, 'done', 'user')).toThrow(BadRequestException);
    expect(() => f.svc.setStatus(id, 'applied', 'user', { outcome: 'Rejected' })).toThrow(BadRequestException);
    expect(status(id).status).toBe('initialized');
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected', note: 'no thanks' });
    expect(status(id).outcome).toBe('Rejected');
    expect(events(id)[0]).toMatchObject({ outcome: 'Rejected', note: 'no thanks' });
    f.svc.setStatus(id, 'screening', 'user');
    expect(status(id).outcome).toBeNull();
  });

  it('I3: a Done job without an outcome edit request still needs one', () => {
    const id = mk();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    expect(() => f.svc.setStatus(id, 'done', 'user')).toThrow(BadRequestException);
  });

  it('I12: outcome edit on a Done job keeps statusChangedAt and writes no event', () => {
    const id = mk();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    const changed = status(id).statusChangedAt;
    f.clock.t += 5 * 86_400_000;
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Accepted' });
    expect(status(id)).toMatchObject({ outcome: 'Accepted', statusChangedAt: changed });
    expect(events(id)).toHaveLength(1);
  });

  it('archiving twice keeps the first archive time', () => {
    const id = mk();
    f.svc.patch(id, { archived: true });
    const first = status(id).archivedAt;
    f.clock.t += 1000;
    f.svc.patch(id, { archived: true });
    expect(status(id).archivedAt).toEqual(first);
  });

  it('archiving cancels that job\'s pipeline and restoring resumes it (2-job fixture); a notes edit or restoring a live job does neither', () => {
    const a = mk('https://a.com/j/1');
    const b = mk('https://b.com/j/1');
    f.svc.patch(a, { notes: 'n' });
    f.svc.patch(b, { archived: false });
    f.svc.patch(a, { archived: true });
    f.svc.patch(a, { archived: false });
    expect(f.cancelled).toEqual([a]);
    expect(f.resumed).toEqual([a]);
  });

  it('I12: archived:false restore keeps statusChangedAt', () => {
    const id = mk();
    f.svc.setStatus(id, 'applied', 'user');
    const changed = status(id).statusChangedAt;
    f.clock.t += 86_400_000;
    f.svc.patch(id, { archived: true });
    expect(status(id).archivedAt).toEqual(new Date(f.clock.t));
    f.svc.patch(id, { archived: false });
    expect(status(id)).toMatchObject({ archivedAt: null, statusChangedAt: changed });
  });

  it('unknown job is 404; a move stamps the clock', () => {
    expect(() => f.svc.setStatus(999, 'applied', 'user')).toThrow(NotFoundException);
    const id = mk();
    f.clock.t += 1000;
    f.svc.setStatus(id, 'applied', 'user');
    expect(status(id).statusChangedAt).toEqual(new Date(f.clock.t));
  });
});

describe('markIngested (I15)', () => {
  it('moves initialized to ingested by system; no-ops on an applied job', () => {
    const a = mk('https://a.com/j/1');
    const b = mk('https://b.com/j/1');
    f.svc.setStatus(b, 'applied', 'user');
    f.svc.markIngested(a);
    f.svc.markIngested(b);
    expect(status(a).status).toBe('ingested');
    expect(status(b).status).toBe('applied');
    expect(events(b)).toHaveLength(1);
  });
});

const line = (on: boolean, below = 5) => f.handle.db.update(profile).set({ autoDismissOn: on, autoDismissBelow: below }).run();

describe('auto-dismiss on score done', () => {

  it('dismissal writes done/Abandoned with the note in the timeline', () => {
    line(true, 5);
    const id = mk();
    f.scoreDone(id, 3);
    const d = f.svc.detail(id);
    expect(d.status).toBe('done');
    expect(d.outcome).toBe('Abandoned');
    expect(d.timeline.at(-1)?.note).toBe(autoDismissNote(3, 5));
  });

  it('off: nothing dismissed', () => {
    line(false, 5);
    const id = mk();
    f.scoreDone(id, 3);
    expect(status(id).status).toBe('ingested');
  });

  it('applied job re-scored low stays applied', () => {
    line(true, 5);
    const id = mk();
    f.svc.setStatus(id, 'applied', 'user');
    f.scoreDone(id, 1);
    expect(status(id).status).toBe('applied');
    expect(events(id)).toHaveLength(1);
  });

  it('archived job stays', () => {
    line(true, 5);
    const id = mk();
    f.svc.patch(id, { archived: true });
    f.scoreDone(id, 1);
    expect(status(id).status).toBe('ingested');
  });

  it('score equal to the line stays; one under it goes (2-job fixture)', () => {
    line(true, 5);
    const a = mk('https://a.com/j/1');
    const b = mk('https://b.com/j/1');
    f.scoreDone(a, 5);
    f.scoreDone(b, 4.9);
    expect(status(a).status).toBe('ingested');
    expect(status(b).status).toBe('done');
  });

  it('output-less run never dismisses on an older score', () => {
    line(true, 5);
    const id = mk();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score: 2, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: null });
    f.scoreDone(id, null);
    expect(status(id).status).toBe('ingested');
  });
});

describe('sweep: dismissBelowLine', () => {
  const scored = (url: string, score: number) => {
    const id = mk(url);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    return id;
  };

  it('sweep moves every Inbox job below the line', () => {
    line(true, 5);
    const [a, b, c] = [scored('https://a.com/j/1', 2), scored('https://b.com/j/1', 4), scored('https://c.com/j/1', 6)];
    f.svc.markIngested(b);
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 2 });
    expect([status(a), status(b), status(c)].map((j) => [j.status, j.outcome])).toEqual([['done', 'Abandoned'], ['done', 'Abandoned'], ['initialized', null]]);
    expect(f.svc.detail(a).timeline.at(-1)?.note).toBe(autoDismissNote(2, 5));
    expect(f.svc.detail(b).timeline.at(-1)?.note).toBe(autoDismissNote(4, 5));
  });

  it('sweep skips applied and archived', () => {
    line(true, 5);
    const [a, b] = [scored('https://a.com/j/1', 1), scored('https://b.com/j/1', 1)];
    f.svc.setStatus(a, 'applied', 'user');
    f.svc.patch(b, { archived: true });
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 0 });
    expect(status(a).status).toBe('applied');
    expect(status(b).status).toBe('initialized');
  });

  it('sweep skips a job being re-scored', () => {
    line(true, 5);
    const [a, b] = [scored('https://a.com/j/1', 1), scored('https://b.com/j/1', 1)];
    seedRun(f, { jobId: a, kind: 'score', state: 'queued' });
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
    expect(status(a).status).toBe('initialized');
    expect(status(b).status).toBe('done');
  });

  it('off: 400', () => {
    line(false, 5);
    const a = scored('https://a.com/j/1', 1);
    expect(() => f.svc.dismissBelowLine(5)).toThrow(new BadRequestException('Auto-dismiss is off'));
    expect(status(a).status).toBe('initialized');
  });

  it('stale line: 409, nothing moved', () => {
    line(true, 5);
    const a = scored('https://a.com/j/1', 1);
    expect(() => f.svc.dismissBelowLine(6)).toThrow(new ConflictException('the line changed'));
    expect(status(a).status).toBe('initialized');
    expect(events(a)).toHaveLength(0);
  });

  it('a failure mid-sweep moves nothing', () => {
    line(true, 5);
    const [a, b] = [scored('https://a.com/j/1', 1), scored('https://b.com/j/1', 1)];
    const real = f.svc.setStatus.bind(f.svc);
    let n = 0;
    vi.spyOn(f.svc, 'setStatus').mockImplementation((...args) => {
      if (++n === 2) throw new Error('disk full');
      real(...args);
    });
    expect(() => f.svc.dismissBelowLine(5)).toThrow('disk full');
    expect(n).toBe(2);
    expect([status(a).status, status(b).status]).toEqual(['initialized', 'initialized']);
    expect([...events(a), ...events(b)]).toHaveLength(0);
  });
});

describe('list and detail', () => {
  const parse = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: ['ts'], description: 'd', benefits: [], companyClaims: [] };
  const score = { score: 7, rationale: 'good fit', strengths: [], gaps: [], dealbreakersHit: [] };

  it('fills Not listed for missing salary and location', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
    const j = f.svc.list().jobs[0];
    expect(j).toMatchObject({ company: 'Acme', salary: 'Not listed', location: 'Not listed', techs: ['ts'] });
  });

  it('summary: score, why, days, stale, progress', () => {
    const id = mk();
    f.handle.sqlite.prepare("UPDATE profile SET resume_text = 'cv' WHERE id = 1").run(); // a non-empty profile, so scores can be stale
    f.clock.t += 3.5 * 86_400_000;
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score, profileVersion: 0 });
    seedRun(f, { jobId: id, kind: 'research', state: 'running' });
    const j = f.svc.list().jobs[0];
    expect(j).toMatchObject({ score: 7, why: 'good fit', daysInStatus: 3, stale: true, archived: false });
    expect(j.progress).toEqual({ step: 2, label: 'Researching company' });
    expect(f.svc.list()).toMatchObject({ linkedinPaused: false });
  });

  it('error comes from the newest failed run only when nothing newer is active', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'failed', errorKind: 'needs_login', error: 'The page needs a login (a.com).\nReaderError: …' });
    expect(f.svc.list().jobs[0].error).toEqual({ run: 'read', kind: 'needs_login', message: 'The page needs a login (a.com).' });
    seedRun(f, { jobId: id, kind: 'read', state: 'queued' });
    expect(f.svc.list().jobs[0].error).toBeUndefined();
    expect(f.svc.list().jobs[0].progress).toEqual({ step: 1, label: 'Reading the post', waiting: 'Waiting to read the post' });
  });

  it.each([
    ['read', 1, 'Waiting to read the post'], ['research', 2, 'Waiting to research the company'], ['score', 3, 'Waiting to score the fit'],
  ] as const)('a queued %s run says it is waiting; once running it shows its step', (kind, step, waiting) => {
    const id = mk();
    seedRun(f, { jobId: id, kind, state: 'queued' });
    expect(f.svc.list().jobs[0].progress).toMatchObject({ step, waiting });
    f.handle.sqlite.prepare("UPDATE runs SET state = 'running'").run();
    expect(f.svc.list().jobs[0].progress?.waiting).toBeUndefined();
  });

  it('a pause label wins over the plain queued label', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'queued' });
    f.enq.waiting = () => copy.waiting.claudePaused;
    expect(f.svc.list().jobs[0].progress?.waiting).toBe(copy.waiting.claudePaused);
  });

  it('a failed run with no stored error text falls back to the kind\'s message', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'failed', errorKind: 'needs_login' });
    expect(f.svc.list().jobs[0].error).toEqual({ run: 'read', kind: 'needs_login', message: 'The page needs a login.' });
  });

  it('a failed re-run is shown at any status until a later run of its kind replaces it', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', errorKind: 'unknown', error: 'boom\nstack' });
    expect(f.svc.list().jobs[0].error).toEqual({ run: 'score', kind: 'unknown', message: 'boom' });
    f.svc.markIngested(id);
    expect(f.svc.list().jobs[0].error).toEqual({ run: 'score', kind: 'unknown', message: 'boom' });
    expect(f.svc.detail(id).error).toMatchObject({ run: 'score' });
    seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'ai_timeout', error: 'slow' });
    expect(f.svc.list().jobs[0].error).toEqual({ run: 'research', kind: 'ai_timeout', message: 'slow' });
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [] } });
    expect(f.svc.list().jobs[0].error).toEqual({ run: 'score', kind: 'unknown', message: 'boom' });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score });
    expect(f.svc.list().jobs[0].error).toBeUndefined();
  });

  it('a blocked run surfaces the failed step it waits on, so Retry re-runs that step', () => {
    const id = mk();
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'ai_timeout', error: 'slow' });
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', errorKind: 'blocked', error: 'Research failed earlier; re-run it first.' });
    expect(f.svc.list().jobs[0].error).toEqual({ run: 'research', kind: 'ai_timeout', message: 'slow' });
    expect(f.svc.detail(id).error).toMatchObject({ run: 'research' });
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [] } });
    expect(f.svc.list().jobs[0].error).toMatchObject({ run: 'score', kind: 'blocked' });
  });

  it('a failure newer than an active run is shown beside it; an older one is hidden', () => {
    const id = mk();
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'score', state: 'queued' });
    seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'ai_timeout', error: 'slow' });
    expect(f.svc.list().jobs[0]).toMatchObject({ progress: { step: 3 }, error: { run: 'research' } });
  });

  it('a queued re-run hides the older failure of an ingested job', () => {
    const id = mk();
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', errorKind: 'unknown', error: 'boom' });
    seedRun(f, { jobId: id, kind: 'score', state: 'queued' });
    expect(f.svc.list().jobs[0]).toMatchObject({ progress: { step: 3 } });
    expect(f.svc.list().jobs[0].error).toBeUndefined();
  });

  it('I10: rescore twice -> detail shows newest done, runs endpoint returns both', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...score, score: 3 } });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...score, score: 9 } });
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
    expect(f.svc.detail(id).scoreDetail?.score).toBe(9);
    expect(f.svc.runs(id, 'score').map((r) => JSON.parse(r.outputJson ?? 'null').score)).toEqual([3, 9]);
    expect(f.svc.runs(id, 'read')).toHaveLength(1);
    expect(f.svc.detail(id)).toMatchObject({ parse: { companyName: 'Acme' }, research: null, rounds: [], notes: '' });
    expect(f.svc.detail(id)).not.toHaveProperty('runCounts');
    expect(() => f.svc.detail(999)).toThrow(NotFoundException);
    expect(() => f.svc.runs(999, 'read')).toThrow(NotFoundException);
  });

  it('detail timeline lists events oldest first; research is the newest done run', () => {
    const id = mk();
    f.svc.setStatus(id, 'applied', 'user', { note: 'hi' });
    f.svc.setStatus(id, 'screening', 'user');
    expect(f.svc.detail(id).timeline).toMatchObject([
      { fromStatus: null, toStatus: 'initialized', note: null, outcome: null },
      { fromStatus: 'initialized', toStatus: 'applied', note: 'hi', outcome: null },
      { fromStatus: 'applied', toStatus: 'screening' },
    ]);
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [] } });
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [{ key: 'size' }] } });
    expect(f.svc.detail(id).research).toEqual({ facts: [{ key: 'size' }] });
  });

  it('stale only when the score is older than the profile; dealbreakerHit from the score', () => {
    f.handle.sqlite.prepare("UPDATE profile SET resume_text = 'cv' WHERE id = 1").run(); // non-empty, else stale is always false
    const id = mk();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...score, dealbreakersHit: ['Onsite'] }, profileVersion: 1 });
    expect(f.svc.list().jobs[0]).toMatchObject({ stale: false, dealbreakerHit: true });
  });

  it('stale is never set while the profile is empty; a no-output score is unscored, not stale, once a profile exists', () => {
    const [a, b] = [mk(), mk('https://a.com/j/2')];
    seedRun(f, { jobId: a, kind: 'score', state: 'done', output: score, profileVersion: 0 });
    seedRun(f, { jobId: b, kind: 'score', state: 'done', output: null, profileVersion: 0 });
    expect(f.svc.list().jobs.map((j) => [j.stale, j.unscored])).toEqual([[false, false], [false, false]]); // empty profile (default row)
    f.handle.sqlite.prepare("UPDATE profile SET resume_text = 'cv' WHERE id = 1").run();
    expect(f.svc.list().jobs.map((j) => [j.stale, j.unscored])).toEqual([[false, true], [true, false]]); // newest id first: b, then a
    expect(f.svc.detail(b)).toMatchObject({ stale: false, unscored: true });
  });

  it('a score with no recorded profile version is not stale (same rule as the profile count)', () => {
    const id = mk();
    f.handle.sqlite.prepare('UPDATE profile SET version = 4 WHERE id = 1').run();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score });
    expect(f.svc.list().jobs[0].stale).toBe(false);
  });
});

describe('no profile and unscored jobs', () => {
  const score = { score: 7, rationale: 'good fit', strengths: [], gaps: [], dealbreakersHit: [] };

  it('list reports noProfile until a resume, LinkedIn text or a preference exists', () => {
    expect(f.svc.list().noProfile).toBe(true);
    f.handle.db.update(profile).set({ resumeText: 'cv' }).where(eq(profile.id, 1)).run();
    expect(f.svc.list().noProfile).toBe(false);
    f.handle.db.update(profile).set({ resumeText: null, prefsJson: JSON.stringify({ dealbreakers: ['onsite'] }) }).where(eq(profile.id, 1)).run();
    expect(f.svc.list().noProfile).toBe(false);
    f.handle.db.update(profile).set({ prefsJson: '{}' }).where(eq(profile.id, 1)).run();
    expect(f.svc.list().noProfile).toBe(true);
  });

  it('a score run finished with no output leaves the job unscored, with no scored-at', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: null, profileVersion: 1, finishedAt: f.clock.t });
    expect(f.svc.list().jobs[0]).toMatchObject({ score: null, why: null, dealbreakerHit: false });
    expect(f.svc.list().jobs[0].error).toBeUndefined();
    expect(f.svc.detail(id)).toMatchObject({ scoreDetail: null, scoredAt: null, profileVersion: null });
  });

  it('detail carries noProfile like the list does', () => {
    const id = mk();
    expect(f.svc.detail(id).noProfile).toBe(true);
    f.handle.db.update(profile).set({ resumeText: 'cv' }).where(eq(profile.id, 1)).run();
    expect(f.svc.detail(id).noProfile).toBe(false);
  });

  it('a failed score run with a profile: no score, not unscored, noProfile false', () => {
    const id = mk();
    f.handle.db.update(profile).set({ resumeText: 'cv' }).where(eq(profile.id, 1)).run();
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', output: null });
    expect(f.svc.detail(id)).toMatchObject({ score: null, unscored: false, noProfile: false });
  });

  it('a later real score replaces the empty one', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: null, profileVersion: 1 });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score, profileVersion: 2 });
    expect(f.svc.list().jobs[0].score).toBe(7);
  });
});

describe('nextRound', () => {
  const addRound = (jobId: number, n: number, atMs: number | null, outcome: string | null = null) =>
    f.handle.db.insert(rounds).values({ jobId, n, kind: `r${n}`, scheduledAt: atMs === null ? null : new Date(atMs), outcome }).run();
  const DAY = 86_400_000;

  it('is the soonest unsettled future round by date, not the lowest number', () => {
    const id = mk();
    addRound(id, 1, f.clock.t + 10 * DAY);
    addRound(id, 2, f.clock.t + 1 * DAY);
    addRound(id, 3, f.clock.t - 1 * DAY);
    addRound(id, 4, f.clock.t + 2 * DAY, 'Passed');
    expect(f.svc.list().jobs[0].nextRound).toMatchObject({ n: 2, kind: 'r2' });
  });

  it('is absent when every round is past, settled or unscheduled', () => {
    const id = mk();
    addRound(id, 1, f.clock.t - DAY);
    addRound(id, 2, null);
    addRound(id, 3, f.clock.t + DAY, 'Failed');
    expect(f.svc.list().jobs[0].nextRound).toBeUndefined();
  });
});

describe('run from the link', () => {
  const sourceOf = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()?.sourceText;

  it('fromLink clears pasted text so the read goes back to the URL; a plain re-run keeps it', async () => {
    const id = mk();
    await f.svc.setSource(id, { text: 'pasted post' });
    f.calls.length = 0;
    f.svc.run(id, 'read');
    expect(sourceOf(id)).toBe('pasted post');
    f.svc.run(id, 'read', true);
    expect(sourceOf(id)).toBeNull();
    expect(f.calls).toEqual([{ jobId: id, kind: 'read', roundId: undefined }, { jobId: id, kind: 'read', roundId: undefined }]);
  });

  it('fromLink is ignored for other kinds', async () => {
    const id = mk();
    await f.svc.setSource(id, { text: 'pasted post' });
    f.svc.run(id, 'research', true);
    expect(sourceOf(id)).toBe('pasted post');
  });
});

describe('detail notes and profile version', () => {
  const score = { score: 7, rationale: 'good fit', strengths: [], gaps: [], dealbreakersHit: [] };
  it('detail returns the saved notes after patch', () => {
    const id = mk();
    f.svc.patch(id, { notes: 'call Priya' });
    expect(f.svc.detail(id).notes).toBe('call Priya');
  });

  it('profileVersion and scoredAt come from the newest done score run; null without one', () => {
    const id = mk();
    expect(f.svc.detail(id)).toMatchObject({ profileVersion: null, scoredAt: null });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score, profileVersion: 2 });
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', errorKind: 'unknown', error: 'x', profileVersion: 9 });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score, profileVersion: 3, finishedAt: f.clock.t + 5000 });
    const d = f.svc.detail(id);
    expect(d.profileVersion).toBe(3);
    expect(d.scoredAt).toBe(new Date(f.clock.t + 5000).toISOString());
  });
});

describe('setSource', () => {
  it('text replaces source and enqueues read', () => {
    const id = mk();
    f.calls.length = 0;
    f.svc.setSource(id, { text: 'pasted post' });
    expect(status(id).sourceText).toBe('pasted post');
    expect(f.calls).toEqual([{ jobId: id, kind: 'read', roundId: undefined }]);
  });

  it('missing PDF path -> 400 naming the path, nothing queued', async () => {
    const id = mk();
    f.calls.length = 0;
    const p = join(f.home, 'nope.pdf');
    await expect(f.svc.setSource(id, { pdfPath: p })).rejects.toThrow(`Couldn't read a PDF at that path: ${p}`);
    expect(f.calls).toEqual([]);
  });

  it('a non-PDF file is refused the same way', async () => {
    const id = mk();
    const p = join(f.home, 'x.pdf');
    writeFileSync(p, 'not a pdf');
    await expect(f.svc.setSource(id, { pdfPath: p })).rejects.toBeInstanceOf(BadRequestException);
    expect(status(id).sourceText).toBeNull();
  });

  it('a PDF with no extractable text is refused', async () => {
    const id = mk();
    f.calls.length = 0;
    await expect(f.svc.setSource(id, { pdfPath: join(__dirname, '../test/fixtures/blank.pdf') })).rejects.toBeInstanceOf(BadRequestException);
    expect(f.calls).toEqual([]);
  });

  it('unknown job is 404 before reading anything', async () => {
    await expect(f.svc.setSource(999, { text: 'x' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each(['a b.pdf', 'a$HOME.pdf', 'a|b.pdf', 'a[1].pdf', 'a*.pdf', '-lead.pdf', 'new\nline.pdf'])(
    'real PDF named %j -> source_text set, read enqueued',
    async (name) => {
      const id = mk();
      f.calls.length = 0;
      const dir = join(f.home, 'dir with space');
      mkdirSync(dir, { recursive: true });
      copyFileSync(FIXTURE_PDF, join(dir, name));
      await f.svc.setSource(id, { pdfPath: join(dir, name) });
      expect(status(id).sourceText).toContain('Senior Engineer at Acme');
      expect(f.calls).toEqual([{ jobId: id, kind: 'read', roundId: undefined }]);
    },
  );
});
